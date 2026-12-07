/**
 * MCP Inspector — CORS + OAuth proxy (optional, for real MCP servers).
 * ---------------------------------------------------------------------------
 * Why: browsers block cross-origin requests unless the MCP server sends
 * CORS headers. Most MCP servers don't. This tiny proxy sits between the
 * app and the server so the browser only talks to the proxy (same origin
 * when served together, or an allowed origin here).
 *
 * It forwards requests GENERICALLY — any method, any body, bytes as-is —
 * so it carries both MCP JSON-RPC calls AND the OAuth dance a protected
 * server needs: protected-resource discovery, dynamic client registration
 * (JSON) and the token exchange (form-encoded). It also forwards the
 * Authorization header upstream and the WWW-Authenticate challenge back,
 * so the app can do the full MCP OAuth flow (RFC 9728 + RFC 8414 +
 * RFC 7591 + PKCE) through the proxy.
 *
 * Usage:
 *   cd server && npm install && npm start        # listens on :3000
 *   # then in the app set Proxy URL to:
 *   http://localhost:3000
 *
 * Endpoints (target passed as ?url= or X-Target-Url header):
 *   POST /mcp   — forwards a POST to the target, raw body unchanged
 *                 (JSON-RPC for Streamable HTTP, JSON for dynamic client
 *                 registration, form-encoded for the token exchange).
 *                 Passes Content-Type, Accept, Mcp-Session-Id and
 *                 Authorization upstream; passes Content-Type,
 *                 Mcp-Session-Id and WWW-Authenticate back; preserves the
 *                 status code (incl. 202, 401) and streams the body back.
 *   GET  /mcp   — forwards a GET to the target (legacy SSE stream, or a
 *                 JSON metadata document such as an OAuth discovery URL).
 *   GET  /      — this help text as JSON.
 *
 * Deploy free: Render (render.com) or Fly.io — see README.md.
 *
 * Security: this is a dev tool. It will forward requests to ANY url it is
 * given, so do NOT expose it publicly without authentication. For personal
 * use, run it on localhost or behind your own auth. Set ALLOWED_HOSTS
 * (comma-separated, e.g. "my-server.example,auth.example") to restrict
 * targets. For an OAuth-protected server, ALLOWED_HOSTS must include BOTH
 * the MCP host AND the authorization-server host.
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
// Raw body, any content type, bytes as-is: JSON-RPC (application/json),
// dynamic client registration (application/json) and the token exchange
// (application/x-www-form-urlencoded) all go through untouched. Never
// parse and re-stringify — that would change bytes and content types.
app.use(express.raw({ type: '*/*', limit: '5mb' }));

// CORS: the Inspector page may be opened from a file or any origin.
// Authorization must be an allowed header: the browser preflights the
// app -> proxy request with it whenever the app sends a Bearer token.
// WWW-Authenticate is exposed so the app can read the 401 challenge.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Accept, Mcp-Session-Id, Authorization, X-Target-Url'
  );
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Mcp-Session-Id, Content-Type, WWW-Authenticate'
  );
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

// Headers forwarded upstream, verbatim where present. Content-Type and
// Accept come from the incoming request (JSON for MCP/registration,
// form-encoded for token exchange); Authorization carries the Bearer
// token; Mcp-Session-Id carries the MCP session.
function proxyHeaders(req, acceptDefault) {
  const headers = {};
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  headers.Accept = req.headers.accept || acceptDefault;
  if (req.headers['mcp-session-id']) headers['Mcp-Session-Id'] = req.headers['mcp-session-id'];
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  return headers;
}

function pipeUpstream(upstream, res) {
  const sid = upstream.headers.get('mcp-session-id');
  if (sid) res.setHeader('Mcp-Session-Id', sid);
  const ct = upstream.headers.get('content-type');
  if (ct) res.setHeader('Content-Type', ct);
  // A 401 challenge must reach the app so it can start OAuth sign-in.
  const wwwAuth = upstream.headers.get('www-authenticate');
  if (wwwAuth) res.setHeader('WWW-Authenticate', wwwAuth);
  res.status(upstream.status);
  if (upstream.body) {
    Readable.fromWeb(upstream.body).pipe(res);
  } else {
    res.end();
  }
}

// Generic POST forward: JSON-RPC, client registration, token exchange.
// The raw body is forwarded as-is; an empty body sends no body at all.
app.post('/mcp', async (req, res) => {
  const t = pickTarget(req);
  if (t.error) return res.status(400).json({ error: t.error });
  try {
    const upstream = await fetch(t.url, {
      method: 'POST',
      headers: proxyHeaders(req, 'application/json, text/event-stream'),
      body: req.body && req.body.length ? req.body : undefined,
    });
    pipeUpstream(upstream, res);
  } catch (e) {
    res.status(502).json({ error: 'upstream fetch failed: ' + e.message });
  }
});

// Generic GET forward: legacy SSE stream, or a JSON document (e.g. an
// OAuth protected-resource / authorization-server metadata URL).
app.get('/mcp', async (req, res) => {
  const t = pickTarget(req);
  if (t.error) return res.status(400).json({ error: t.error });
  const controller = new AbortController();
  req.on('close', () => controller.abort());
  try {
    const upstream = await fetch(t.url, {
      method: 'GET',
      headers: proxyHeaders(req, 'text/event-stream'),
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
    usage: 'POST /mcp?url=<target-url>  |  GET /mcp?url=<target-url>',
    note: 'Point the Inspector app at this proxy URL (Proxy URL field) with your server URL; the app appends /mcp?url=<server>. Also carries OAuth: discovery, registration and token exchange.',
  });
});

app.listen(PORT, () => {
  console.log(`mcp-inspector-proxy listening on http://localhost:${PORT}`);
  console.log('Example: POST /mcp?url=https://your-mcp-server.example/mcp');
});
