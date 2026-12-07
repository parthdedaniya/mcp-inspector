/**
 * MCP Inspector — CORS proxy (optional, for real MCP servers).
 * ---------------------------------------------------------------------------
 * Why: browsers block cross-origin requests unless the MCP server sends
 * CORS headers. Most MCP servers don't. This tiny proxy sits between the
 * app and the server so the browser only talks to the proxy (same origin
 * when served together, or an allowed origin here).
 *
 * Usage:
 *   cd server && npm install && npm start        # listens on :3000
 *   # then in the app connect to:
 *   http://localhost:3000/mcp?url=https://your-mcp-server.example/mcp
 *
 * Endpoints (target passed as ?url= or X-Target-Url header):
 *   POST /mcp   — forwards a JSON-RPC POST (Streamable HTTP transport).
 *                 Passes Mcp-Session-Id both ways; streams JSON or SSE
 *                 responses back unchanged (incl. HTTP 202, no body).
 *   GET  /mcp   — proxies an SSE GET stream (legacy SSE transport).
 *   GET  /      — this help text as JSON.
 *
 * Deploy free: Render (render.com) or Fly.io — see README.md.
 *
 * Security: this is a dev tool. It will forward requests to ANY url it is
 * given, so do NOT expose it publicly without authentication. For personal
 * use, run it on localhost or behind your own auth. Set ALLOWED_HOSTS
 * (comma-separated, e.g. "my-server.example,localhost") to restrict targets.
 */
'use strict';

const express = require('express');
const { Readable } = require('node:stream');

const PORT = process.env.PORT || 3000;
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS || '')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

const app = express();
app.use(express.json({ limit: '5mb' }));

// CORS: the Inspector page may be opened from a file or any origin.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Mcp-Session-Id, X-Target-Url');
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

function pickTarget(req) {
  const raw = req.query.url || req.headers['x-target-url'];
  if (!raw) return { error: 'missing target: pass ?url=<mcp-server-url>' };
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { error: 'invalid target url: ' + raw };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { error: 'target must be http(s): ' + raw };
  }
  if (ALLOWED_HOSTS.length && !ALLOWED_HOSTS.includes(u.hostname.toLowerCase())) {
    return { error: 'target host not allowed: ' + u.hostname };
  }
  return { url: u.toString() };
}

function proxyHeaders(req) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  const sid = req.headers['mcp-session-id'];
  if (sid) headers['Mcp-Session-Id'] = sid;
  return headers;
}

function pipeUpstream(upstream, res) {
  const sid = upstream.headers.get('mcp-session-id');
  if (sid) res.setHeader('Mcp-Session-Id', sid);
  const ct = upstream.headers.get('content-type');
  if (ct) res.setHeader('Content-Type', ct);
  res.status(upstream.status);
  if (upstream.body) {
    Readable.fromWeb(upstream.body).pipe(res);
  } else {
    res.end();
  }
}

// Streamable HTTP: POST a JSON-RPC message, stream the reply back.
app.post('/mcp', async (req, res) => {
  const t = pickTarget(req);
  if (t.error) return res.status(400).json({ error: t.error });
  try {
    const upstream = await fetch(t.url, {
      method: 'POST',
      headers: proxyHeaders(req),
      body: JSON.stringify(req.body ?? {}),
    });
    pipeUpstream(upstream, res);
  } catch (e) {
    res.status(502).json({ error: 'upstream fetch failed: ' + e.message });
  }
});

// Legacy SSE transport: GET the event stream, pipe it to the browser.
app.get('/mcp', async (req, res) => {
  const t = pickTarget(req);
  if (t.error) return res.status(400).json({ error: t.error });
  const controller = new AbortController();
  req.on('close', () => controller.abort());
  try {
    const upstream = await fetch(t.url, {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    pipeUpstream(upstream, res);
  } catch (e) {
    if (!res.headersSent) res.status(502).json({ error: 'upstream fetch failed: ' + e.message });
    else res.end();
  }
});

app.get('/', (req, res) => {
  res.json({
    name: 'mcp-inspector-proxy',
    usage: 'POST /mcp?url=<mcp-server-url>  |  GET /mcp?url=<mcp-server-url>',
    note: 'Point the Inspector app at this proxy URL with your server in ?url=',
  });
});

app.listen(PORT, () => {
  console.log(`mcp-inspector-proxy listening on http://localhost:${PORT}`);
  console.log('Example: POST /mcp?url=https://your-mcp-server.example/mcp');
});
