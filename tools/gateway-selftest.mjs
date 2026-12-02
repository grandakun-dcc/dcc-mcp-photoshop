#!/usr/bin/env node
// Read-only checks through the real shared gateway. Does not create/open/edit documents.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const url = new URL(process.argv[2] || 'http://127.0.0.1:9765/mcp');
if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) {
  throw new Error('Self-test accepts a local HTTP gateway only');
}
const client = new Client({ name: 'photoshop-gateway-selftest', version: '1.0.0' });
const output = { ok: false, gateway: url.href };
const unwrap = (result) => {
  if (result.isError) throw new Error(JSON.stringify(result));
  const text = result.content?.find((item) => item.type === 'text')?.text;
  const payload = JSON.parse(text || '{}');
  if (payload.success === false || payload.output?.isError) throw new Error(JSON.stringify(payload));
  return payload;
};
try {
  await client.connect(new StreamableHTTPClientTransport(url));
  const visible = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of ['search', 'describe', 'call']) {
    if (!visible.includes(name)) throw new Error(`Gateway missing ${name}`);
  }
  output.gatewayTools = visible.length;
  const slugs = {};
  for (const name of ['ps_do', 'ps_get_state', 'ps_skill']) {
    const deadline = Date.now() + 15000;
    do {
      const found = unwrap(await client.callTool({ name: 'search', arguments: {
        query: name, dcc_type: 'photoshop', mode: 'exact', limit: 50,
      } }));
      const matches = found.hits?.filter((hit) => hit.backend_tool === name) || [];
      if (matches.length > 1) throw new Error(`Multiple Photoshop backends found; keep one selected backend for this check`);
      if (matches.length === 1) { slugs[name] = matches[0].tool_slug; break; }
      await new Promise((done) => setTimeout(done, 200));
    } while (Date.now() < deadline);
    if (!slugs[name]) throw new Error(`Gateway could not discover ${name}`);
  }
  const definition = unwrap(await client.callTool({ name: 'describe', arguments: { tool_slug: slugs.ps_do } }));
  if (!definition.input_schema?.properties?.operation) throw new Error('Gateway lost tool parameters');
  const invoke = async (name, args) => unwrap(await client.callTool({ name: 'call',
    arguments: { tool_slug: slugs[name], arguments: args } }, undefined, { timeout: 45000 }));
  const ping = await invoke('ps_do', { operation: 'ping', args: {} });
  if (!JSON.stringify(ping.output).includes('Successfully connected')) throw new Error('Photoshop did not confirm ping');
  const version = await invoke('ps_do', { operation: 'get_version', args: {} });
  output.version = version.output.content.find((item) => item.type === 'text')?.text;
  const state = await invoke('ps_get_state', {});
  output.state = JSON.parse(state.output.content.find((item) => item.type === 'text').text);
  const skill = await invoke('ps_skill', {});
  if (!JSON.stringify(skill.output).includes('Photoshop')) throw new Error('Skill reference did not arrive');
  output.skillReadable = true;
  if (output.state.hasDocument) {
    const preview = await client.callTool({ name: 'call', arguments: {
      tool_slug: slugs.ps_do, arguments: { operation: 'get_preview', args: {
        document_id: output.state.document.id, max_dimension_px: 512,
      } },
    } }, undefined, { timeout: 45000 });
    unwrap(preview);
    const image = preview.content.find((item) => item.type === 'image');
    const bytes = image?.data ? Buffer.from(image.data, 'base64') : Buffer.alloc(0);
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.length < 100) throw new Error('Native JPEG preview did not arrive');
    output.preview = { mimeType: image.mimeType, bytes: bytes.length };
  } else output.preview = 'skipped: no open document';
  output.ok = true;
} catch (error) {
  output.error = error.message;
} finally { await client.close(); }
console.log(JSON.stringify(output, null, 2));
process.exitCode = output.ok ? 0 : 1;
