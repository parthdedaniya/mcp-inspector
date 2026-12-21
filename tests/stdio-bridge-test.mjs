// Verifies the /stdio bridge: disabled gate + enabled spawn + JSON-RPC round trip.
import { spawn } from 'node:child_process';
import WebSocket from '../server/node_modules/ws/wrapper.mjs';

const results = [];
const check = (name, ok, extra = '') => { results.push([name, ok]); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function startProxy(env, port) {
  const proc = spawn('node', ['server/proxy.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve) => proc.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); }));
  return proc;
}

function wsClient(port) {
  const ws = new WebSocket(`ws://localhost:${port}/stdio`);
  const queue = [];
  const waiters = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    if (waiters.length) waiters.shift()(msg); else queue.push(msg);
  });
  const next = () => queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r));
  return { ws, next, open: new Promise((r) => ws.on('open', r)) };
}

// 1. Disabled gate (default): must refuse without spawning.
{
  const proxy = await startProxy({}, 3211);
  const { ws, next, open } = wsClient(3211);
  await open;
  const msg = await next();
  check('stdio disabled by default', msg.type === 'error' && msg.code === 'STDIO_DISABLED', JSON.stringify(msg));
  ws.close(); proxy.kill();
}

// 2. Enabled: spawn tiny server, initialize + tools/call round trip.
{
  const proxy = await startProxy({ ALLOW_STDIO: '1' }, 3212);
  const { ws, next, open } = wsClient(3212);
  await open;
  ws.send(JSON.stringify({ type: 'start', command: 'node', args: ['tests/tiny-stdio-server.cjs'], env: {} }));
  let msg = await next();
  // stderr line may arrive before/after started; collect until started.
  const seen = [msg];
  while (msg.type !== 'started' && msg.type !== 'error') { msg = await next(); seen.push(msg); }
  check('stdio spawn started', msg.type === 'started' && typeof msg.pid === 'number', JSON.stringify(seen));
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }));
  msg = await next();
  while (msg.type === 'stderr') msg = await next();
  check('initialize round trip', msg.id === 1 && msg.result?.serverInfo?.name === 'Tiny Stdio Server');
  ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ping_tool', arguments: {} } }));
  msg = await next();
  check('tools/call round trip', msg.id === 2 && msg.result?.content?.[0]?.text === 'pong');
  ws.close(); await wait(300); proxy.kill();
}

// 3. HTTP proxy still works (help endpoint + stdio status).
{
  const proxy = await startProxy({}, 3213);
  const res = await fetch('http://localhost:3213/');
  const body = await res.json();
  check('HTTP help endpoint intact', body.name === 'mcp-inspector-proxy' && /disabled/.test(body.stdio));
  proxy.kill();
}

const failed = results.filter(([, ok]) => !ok).length;
console.log(failed ? `\n${failed} FAILURES` : '\nALL PASS');
process.exit(failed ? 1 : 0);
