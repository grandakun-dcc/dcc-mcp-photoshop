#!/usr/bin/env node
// Shared-gateway adapter for the unchanged Photoshop stdio backend.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, GetPromptRequestSchema,
  ListPromptsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REQUEST_TIMEOUT = 600_000;

export function parseOptions(args) {
  const options = {};
  const flags = new Map([['--dcc-server', 'binary'], ['--gateway-port', 'gatewayPort'],
    ['--port', 'port'], ['--registry-dir', 'registryDir'], ['--python', 'python']]);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--help') { options.help = true; continue; }
    const key = flags.get(args[i]);
    if (!key || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Unknown option or missing value: ${args[i]}`);
    options[key] = args[++i];
  }
  for (const [key, fallback, minimum] of [['gatewayPort', 9765, 1], ['port', 0, 0]]) {
    const value = options[key] === undefined ? fallback : Number(options[key]);
    if (!Number.isInteger(value) || value < minimum || value > 65535) throw new Error(`Invalid ${key}: ${options[key]}`);
    options[key] = value;
  }
  if (options.port === options.gatewayPort) throw new Error('Backend and gateway ports must differ');
  return options;
}

export function findDccServer(options = {}, probe = spawnSync) {
  const explicit = options.binary || process.env.DCC_MCP_SERVER;
  const candidates = explicit ? [explicit] : [
    join(homedir(), '.dcc-mcp', 'venv', process.platform === 'win32' ? 'Scripts' : 'bin',
      process.platform === 'win32' ? 'dcc-mcp-server.exe' : 'dcc-mcp-server'), 'dcc-mcp-server',
  ];
  for (const binary of candidates) {
    const result = probe(binary, ['gateway', '--help'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (result.status === 0 && result.stdout?.includes('--registry-dir') && result.stdout.includes('--remote-port')) return binary;
  }
  throw new Error('DCC runtime not found. Install dcc-mcp-server==0.20.53 or a compatible release; ' +
    'pass --dcc-server <absolute-path> or set DCC_MCP_SERVER.');
}

async function jsonRequest(url, body) {
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`${new URL(url).pathname}: HTTP ${response.status}`);
  return response.json();
}

async function ensureGateway(options) {
  const base = `http://127.0.0.1:${options.gatewayPort}`;
  try {
    const health = await jsonRequest(base + '/health');
    if (health.status === 'ok' || health.status === 'healthy' || health.ok === true) return { base };
    throw new Error('Existing listener did not report DCC gateway health');
  } catch (error) {
    if (!error.cause && !error.message.includes('fetch failed')) throw error;
  }
  const binary = findDccServer(options);
  const args = ['gateway', '--host', '127.0.0.1', '--port', String(options.gatewayPort),
    '--remote-port', '0', '--gateway-idle-timeout-secs', '30'];
  if (options.registryDir) args.push('--registry-dir', resolve(options.registryDir));
  const child = spawn(binary, args, { detached: true, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, RUST_LOG: process.env.RUST_LOG ?? 'warn' } });
  child.unref();
  let launchError;
  child.once('error', (error) => { launchError = error; });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (launchError) throw launchError;
    try { await jsonRequest(base + '/health'); return { base, pid: child.pid }; } catch { /* bounded startup poll */ }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error('DCC gateway did not become healthy within 6 seconds');
}

export function toolEntry(tool) {
  return { slug: tool.name, action: tool.name, dcc: 'photoshop', loaded: true,
    summary: (tool.description ?? '').split('\n')[0],
    has_schema: true, annotations: tool.annotations };
}

export function resolveTool(tools, slug) {
  const tool = tools.find((item) => item.name === slug || `photoshop.${item.name}` === slug);
  if (!tool) throw new Error(`Unknown Photoshop tool: ${slug}`);
  return tool;
}

export async function createBackend(client, { port = 0 } = {}) {
  const tools = (await client.listTools()).tools;
  let queue = Promise.resolve();
  let pending = 0;
  const invoke = (name, args = {}) => {
    resolveTool(tools, name);
    if (pending >= 16) throw new Error('Photoshop request queue is full');
    pending++;
    const operation = queue.then(() => client.callTool({ name, arguments: args }, undefined, { timeout: REQUEST_TIMEOUT }));
    queue = operation.catch(() => {}).finally(() => { pending--; });
    return operation;
  };
  const transports = new Set();
  const server = createServer(async (request, response) => {
    const reply = (status, payload) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(payload));
    };
    const origin = request.headers.origin;
    const ownHost = request.headers.host;
    if (!ownHost || !/^127\.0\.0\.1:\d+$/.test(ownHost) || (origin && origin !== `http://${ownHost}`)) {
      reply(403, { error: 'Loopback clients only' }); return;
    }
    try {
      const url = new URL(request.url, `http://${ownHost}`);
      if (url.pathname === '/mcp') {
        if (request.method !== 'POST') { reply(405, { error: 'POST required' }); return; }
        const mcp = new Server({ name: 'dcc-mcp-photoshop', version: '1.0.0' }, { capabilities: { tools: {}, prompts: {} } });
        mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
        mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => invoke(params.name, params.arguments));
        mcp.setRequestHandler(ListPromptsRequestSchema, async () => client.listPrompts());
        mcp.setRequestHandler(GetPromptRequestSchema, async ({ params }) => client.getPrompt(params));
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        transports.add(transport);
        response.once('close', () => { transports.delete(transport); void mcp.close(); });
        await mcp.connect(transport);
        await transport.handleRequest(request, response);
        return;
      }
      if (request.method === 'GET') {
        if (['/health', '/v1/healthz', '/v1/readyz'].includes(url.pathname)) {
          reply(200, { ok: true, status: 'ok', backend: 'photoshop', host_verified: false }); return;
        }
        if (url.pathname === '/v1/prompts') { reply(200, await client.listPrompts()); return; }
        if (url.pathname.startsWith('/v1/prompts/')) {
          reply(200, await client.getPrompt({ name: decodeURIComponent(url.pathname.slice(12)),
            arguments: JSON.parse(url.searchParams.get('args') ?? '{}') })); return;
        }
        if (url.pathname === '/v1/resources') { reply(200, { resources: [] }); return; }
      }
      if (request.method !== 'POST' || !['/v1/search', '/v1/describe', '/v1/call'].includes(url.pathname)) {
        reply(404, { error: 'Unknown endpoint' }); return;
      }
      let raw = '';
      for await (const chunk of request) {
        raw += chunk;
        if (Buffer.byteLength(raw) > 2 * 1024 * 1024) { reply(413, { error: 'Request too large' }); return; }
      }
      const body = JSON.parse(raw || '{}');
      if (url.pathname === '/v1/search') {
        const query = String(body.query ?? '').toLowerCase();
        const hits = tools.filter((t) => (t.name + ' ' + (t.description ?? '')).toLowerCase().includes(query)).map(toolEntry);
        reply(200, { total: hits.length, hits: hits.slice(0, Math.max(0, Math.min(body.limit ?? 100, 5000))) }); return;
      }
      const tool = resolveTool(tools, body.tool_slug);
      if (url.pathname === '/v1/describe') {
        reply(200, { entry: toolEntry(tool), description: tool.description,
          input_schema: tool.inputSchema, annotations: tool.annotations }); return;
      }
      const output = await invoke(tool.name, body.arguments);
      reply(200, { output, success: !output.isError,
        request_id: request.headers['x-request-id'] ?? request.headers['x-dcc-mcp-request-id'] ?? body.request_id });
    } catch (error) {
      if (!response.headersSent) reply(400, { success: false, error: { message: error.message },
        request_id: request.headers['x-request-id'] });
      else response.end();
    }
  });
  await new Promise((done, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', done); });
  return {
    port: server.address().port,
    close: async () => {
      await Promise.all([...transports].map((transport) => transport.close()));
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

export async function startGateway(options = {}) {
  const entry = join(ROOT, 'dist', 'index.js');
  if (!existsSync(entry)) throw new Error('dist/index.js is missing; run npm run build');
  options = { gatewayPort: 9765, ...options };
  const gateway = await ensureGateway(options);
  const client = new Client({ name: 'dcc-photoshop-adapter', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [entry],
    env: { ...process.env, PS_MCP_FACADE: process.env.PS_MCP_FACADE ?? '1',
      PS_MCP_UXP: process.env.PS_MCP_UXP ?? '1', LOG_LEVEL: process.env.LOG_LEVEL ?? '3' } });
  let backend, registry, closing = false;
  const instanceId = randomUUID();
  const close = async () => {
    if (closing) return;
    closing = true;
    if (registry?.pid && registry.exitCode === null) {
      await new Promise((done) => { registry.once('exit', done); registry.stdin.end(); });
    }
    if (backend) await backend.close();
    await client.close();
  };
  try {
    await client.connect(transport);
    backend = await createBackend(client, options);
    const defaultPython = join(homedir(), '.dcc-mcp', 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const python = options.python || process.env.DCC_MCP_PYTHON ||
      (existsSync(defaultPython) ? defaultPython : process.platform === 'win32' ? 'python' : 'python3');
    registry = spawn(python, [join(ROOT, 'tools', 'dcc-registry.py'),
      '--registry-dir', options.registryDir || process.env.DCC_MCP_REGISTRY_DIR || join(homedir(), '.dcc-mcp', 'registry-live'),
      '--instance-id', instanceId, '--port', String(backend.port), '--pid', String(process.pid)],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    await new Promise((done, reject) => {
      const onExit = (code) => reject(new Error(`Registry helper exited: ${code}`));
      registry.once('error', reject);
      registry.once('exit', onExit);
      registry.stdout.once('data', () => { registry.removeListener('exit', onExit); done(); });
    });
    registry.once('exit', (code) => { if (!closing) { console.error(`Registry helper exited: ${code}`); void close(); } });
    client.onclose = () => { if (!closing) { console.error('Photoshop backend exited; adapter stopped'); void close(); } };
    return { url: gateway.base + '/mcp', instanceId, port: backend.port,
      gatewayPid: gateway.pid, backendPid: transport.pid, close };
  } catch (error) { await close(); throw error; }
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: node tools/dcc-gateway.mjs [--dcc-server PATH] [--python PATH] [--gateway-port 9765] [--port 0] [--registry-dir PATH]');
    return;
  }
  const adapter = await startGateway(options);
  console.log(JSON.stringify({ gateway: adapter.url, instanceId: adapter.instanceId,
    backendPort: adapter.port, gatewayPid: adapter.gatewayPid, backendPid: adapter.backendPid }));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void adapter.close(); });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
