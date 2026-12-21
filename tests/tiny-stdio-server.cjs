// Minimal stdio MCP server for bridge tests: newline-delimited JSON-RPC.
'use strict';
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
console.error('tiny-stdio-server ready');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return; // notification
  let result;
  if (req.method === 'initialize') {
    result = {
      protocolVersion: req.params?.protocolVersion || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'Tiny Stdio Server', version: '1.0.0' },
    };
  } else if (req.method === 'tools/list') {
    result = { tools: [{ name: 'ping_tool', description: 'Returns pong.', inputSchema: { type: 'object', properties: {} } }] };
  } else if (req.method === 'resources/list') result = { resources: [] };
  else if (req.method === 'resources/templates/list') result = { resourceTemplates: [] };
  else if (req.method === 'prompts/list') result = { prompts: [] };
  else if (req.method === 'tools/call') result = { content: [{ type: 'text', text: 'pong' }] };
  else if (req.method === 'ping') result = {};
  else {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found' } }) + '\n');
    return;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\n');
});
