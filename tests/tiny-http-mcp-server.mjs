/* Tiny Streamable-HTTP MCP server for extension tests.
 * Deliberately sends NO CORS headers: a web page cannot call it,
 * the Chrome extension can (host permission instead of CORS).
 * Run: node tests/tiny-http-mcp-server.mjs [port] */
import { createServer } from 'node:http'

const PORT = Number(process.argv[2] || 8931)

const TOOLS = [
  {
    name: 'add',
    title: 'Add two numbers',
    description: 'Adds two numbers and returns the sum.',
    inputSchema: {
      type: 'object',
      properties: {
        a: { type: 'number', description: 'First number.' },
        b: { type: 'number', description: 'Second number.' },
      },
      required: ['a', 'b'],
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'echo',
    description: 'Echoes your message back.',
    inputSchema: {
      type: 'object',
      properties: { message: { type: 'string', description: 'Message to echo.' } },
      required: ['message'],
    },
    annotations: { readOnlyHint: true },
  },
]

function result(id, value) {
  return { jsonrpc: '2.0', id, result: value }
}

function handle(msg) {
  switch (msg.method) {
    case 'initialize':
      return result(msg.id, {
        protocolVersion: msg.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'Tiny Local MCP', version: '1.0.0' },
      })
    case 'ping':
      return result(msg.id, {})
    case 'tools/list':
      return result(msg.id, { tools: TOOLS })
    case 'resources/list':
      return result(msg.id, { resources: [] })
    case 'resources/templates/list':
      return result(msg.id, { resourceTemplates: [] })
    case 'prompts/list':
      return result(msg.id, { prompts: [] })
    case 'tools/call': {
      const { name, arguments: args = {} } = msg.params || {}
      if (name === 'add') {
        const sum = Number(args.a) + Number(args.b)
        return result(msg.id, {
          content: [{ type: 'text', text: `${args.a} + ${args.b} = ${sum}` }],
          structuredContent: { sum },
          isError: false,
        })
      }
      if (name === 'echo') {
        return result(msg.id, {
          content: [{ type: 'text', text: String(args.message ?? '') }],
          isError: false,
        })
      }
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32602, message: `Unknown tool: ${name}` },
      }
    }
    default:
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      }
  }
}

const server = createServer((req, res) => {
  // NOTE: no Access-Control-* headers anywhere — that is the point.
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'text/plain' })
    res.end('Method Not Allowed')
    return
  }
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    let msg
    try {
      msg = JSON.parse(body)
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }))
      return
    }
    console.log(`[tiny-mcp] ${msg.method}`)
    if (msg.id === undefined) {
      // Notification — accepted, no body.
      res.writeHead(202)
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'tiny-session-1' })
    res.end(JSON.stringify(handle(msg)))
  })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[tiny-mcp] listening on http://localhost:${PORT}/mcp (no CORS headers)`)
})
