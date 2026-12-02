import { afterEach, describe, expect, it, vi } from 'vitest';
// The gateway entry is distributed as an uncompiled Node tool.
// @ts-expect-error JavaScript entry has no TypeScript declaration.
import { createBackend, parseOptions, resolveTool } from '../tools/dcc-gateway.mjs';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const sample = { name: 'ps_do', description: 'Photoshop operation',
  inputSchema: { type: 'object', properties: { operation: { type: 'string' } } } };
const backends: { close: () => Promise<void> }[] = [];
afterEach(async () => { await Promise.all(backends.splice(0).map((b) => b.close())); });

async function setup(callTool = vi.fn().mockResolvedValue({ content: [] })) {
  const backend = await createBackend({ listTools: async () => ({ tools: [sample] }), callTool });
  backends.push(backend);
  const post = (route: string, body: unknown, headers = {}) => fetch(`http://127.0.0.1:${backend.port}${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { backend, post };
}

describe('DCC gateway adapter', () => {
  it('rejects unsafe or conflicting startup options and unknown tool names', () => {
    expect(() => parseOptions(['--gateway-port', '0'])).toThrow();
    expect(() => parseOptions(['--gateway-port', '9765', '--port', '9765'])).toThrow();
    expect(() => resolveTool([sample], 'other.instance.ps_do')).toThrow();
  });

  it('provides search and full schema without calling Photoshop', async () => {
    const callTool = vi.fn();
    const { post } = await setup(callTool);
    const search = await (await post('/v1/search', {})).json();
    expect(search.hits[0].action).toBe('ps_do');
    const describe = await (await post('/v1/describe', { tool_slug: 'ps_do' })).json();
    expect(describe.input_schema).toEqual(sample.inputSchema);
    expect(callTool).not.toHaveBeenCalled();
  });

  it('preserves images, errors and request correlation without resubmitting', async () => {
    const result = { isError: true, content: [{ type: 'image', mimeType: 'image/png', data: 'YWJj' }] };
    const callTool = vi.fn().mockResolvedValue(result);
    const { post } = await setup(callTool);
    const response = await (await post('/v1/call', { tool_slug: 'ps_do', arguments: { operation: 'ping' } },
      { 'x-request-id': 'request-1' })).json();
    expect(response).toEqual({ output: result, success: false, request_id: 'request-1' });
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it('also forwards standard MCP calls through the registered backend endpoint', async () => {
    const result = { content: [{ type: 'image', mimeType: 'image/png', data: 'YWJj' }] };
    const { backend } = await setup(vi.fn().mockResolvedValue(result));
    const client = new Client({ name: 'gateway-test', version: '1' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${backend.port}/mcp`)));
      expect((await client.listTools()).tools[0].inputSchema).toEqual(sample.inputSchema);
      expect(await client.callTool({ name: 'ps_do', arguments: { operation: 'ping' } })).toEqual(result);
    } finally { await client.close(); }
  });

  it('serializes Photoshop calls and rejects foreign browser origins', async () => {
    let release: () => void = () => {};
    const wait = new Promise<void>((done) => { release = done; });
    const callTool = vi.fn().mockImplementationOnce(async () => { await wait; return { content: [] }; })
      .mockResolvedValue({ content: [] });
    const { post } = await setup(callTool);
    const first = post('/v1/call', { tool_slug: 'ps_do' });
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledTimes(1));
    const second = post('/v1/call', { tool_slug: 'ps_do' });
    await new Promise((done) => setTimeout(done, 50));
    expect(callTool).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);
    expect(callTool).toHaveBeenCalledTimes(2);
    expect((await post('/v1/search', {}, { Origin: 'https://unrelated.example' })).status).toBe(403);
  });

  it('registers and removes only its own entry in the shared registry', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ps-registry-'));
    const existing = [{ instance_id: 'existing-dcc', dcc_type: 'maya' }];
    await writeFile(join(directory, 'services.json'), JSON.stringify(existing));
    const python = process.env.DCC_MCP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const child = spawn(python, ['tools/dcc-registry.py', '--registry-dir', directory,
      '--instance-id', 'test-photoshop', '--port', '12345', '--pid', String(process.pid)],
    { stdio: ['pipe', 'pipe', 'pipe'] });
    try {
      await new Promise<void>((done, reject) => { child.once('error', reject);
        child.once('exit', (code) => reject(new Error(`Registry exited ${code}`)));
        child.stdout.once('data', () => done()); });
      expect(JSON.parse(await readFile(join(directory, 'services.json'), 'utf8'))).toHaveLength(2);
      const stopped = new Promise<void>((done) => child.once('exit', () => done()));
      child.stdin.end(); await stopped;
      expect(JSON.parse(await readFile(join(directory, 'services.json'), 'utf8'))).toEqual(existing);
    } finally { child.kill(); await rm(directory, { recursive: true, force: true }); }
  });
});
