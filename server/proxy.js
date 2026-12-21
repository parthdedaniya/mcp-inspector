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
 * stdio bridge (opt-in, OFF by default):
 *   WS /stdio — bridges a local stdio MCP server to the browser. The app
 *   connects, sends {type:'start', command, args, env}, and the proxy
 *   spawns the command and relays newline-delimited JSON-RPC both ways.
 *   This is remote code execution by design, so it only works when the
 *   proxy is started with ALLOW_STDIO=1 — i.e. self-hosted on your own
 *   machine. The public deployment never sets it, and the bridge then
 *   answers STDIO_DISABLED without spawning anything. Optionally set
 *   ALLOWED_COMMANDS (comma-separated basenames, e.g. "npx,uvx,node")
 *   to restrict which commands may be spawned.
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
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS || '')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);
const ALLOW_STDIO = process.env.ALLOW_STDIO === '1';
const ALLOWED_COMMANDS = (process.env.ALLOWED_COMMANDS || '')
  .split(',')
  .map((c) => c.trim())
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
    stdio: ALLOW_STDIO
      ? 'enabled (WS /stdio) — self-hosted mode'
      : 'disabled — start with ALLOW_STDIO=1 on your own machine to bridge local stdio servers',
    note: 'Point the Inspector app at this proxy URL (Proxy URL field) with your server URL; the app appends /mcp?url=<server>. Also carries OAuth: discovery, registration and token exchange.',
  });
});

/* ------------------------------------------------------------------ */
/* stdio bridge — WS /stdio, gated behind ALLOW_STDIO=1                */
/*                                                                     */
/* Protocol:                                                           */
/*   client -> {type:'start', command, args:[], env:{}}                */
/*   proxy  -> {type:'started', pid} | {type:'error', code, message}   */
/*   then raw JSON-RPC messages both ways (one per WS message; the     */
/*   proxy frames them as newline-delimited JSON on stdin/stdout).     */
/*   proxy  -> {type:'stderr', data} for the child's stderr,           */
/*             {type:'exit', code} when the child exits.              */
/* ------------------------------------------------------------------ */

function attachStdioBridge(server) {
  const wss = new WebSocketServer({ server, path: '/stdio' });
  wss.on('connection', (ws) => {
    const send = (obj) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
    };

    if (!ALLOW_STDIO) {
      send({
        type: 'error',
        code: 'STDIO_DISABLED',
        message:
          'stdio is disabled on this proxy. Self-host the proxy locally with ALLOW_STDIO=1 to run local stdio servers.',
      });
      ws.close();
      return;
    }

    let child = null;
    let stdoutBuf = '';

    const killChild = () => {
      if (child && !child.killed) {
        try { child.kill(); } catch { /* already gone */ }
      }
      child = null;
    };

    ws.on('message', (data) => {
      const text = data.toString();
      if (!child) {
        // First message must be the start control message.
        let start;
        try {
          start = JSON.parse(text);
        } catch {
          send({ type: 'error', code: 'BAD_START', message: 'First message must be {type:"start",command,args,env}' });
          ws.close();
          return;
        }
        if (!start || start.type !== 'start' || !start.command) {
          send({ type: 'error', code: 'BAD_START', message: 'First message must be {type:"start",command,args,env}' });
          ws.close();
          return;
        }
        const command = String(start.command);
        const args = Array.isArray(start.args) ? start.args.map(String) : [];
        const env = start.env && typeof start.env === 'object' ? start.env : {};
        if (ALLOWED_COMMANDS.length && !ALLOWED_COMMANDS.includes(path.basename(command))) {
          send({
            type: 'error',
            code: 'COMMAND_NOT_ALLOWED',
            message: `Command not in ALLOWED_COMMANDS: ${command}`,
          });
          ws.close();
          return;
        }
        try {
          child = spawn(command, args, {
            env: { ...process.env, ...env },
            shell: false,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
        } catch (e) {
          send({ type: 'error', code: 'SPAWN_FAILED', message: e.message });
          ws.close();
          return;
        }
        child.on('error', (e) => {
          send({ type: 'error', code: 'SPAWN_FAILED', message: `Could not start "${command}": ${e.message}` });
          ws.close();
        });
        child.on('exit', (code) => {
          send({ type: 'exit', code });
          ws.close();
        });
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          stdoutBuf += chunk;
          let idx;
          while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
            const line = stdoutBuf.slice(0, idx).trim();
            stdoutBuf = stdoutBuf.slice(idx + 1);
            if (line && ws.readyState === ws.OPEN) ws.send(line);
          }
        });
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => send({ type: 'stderr', data: chunk }));
        send({ type: 'started', pid: child.pid });
        return;
      }
      // Subsequent messages are JSON-RPC for the child's stdin.
      if (child.stdin.writable) child.stdin.write(text + '\n');
    });

    ws.on('close', killChild);
    ws.on('error', killChild);
  });
  return wss;
}

const server = http.createServer(app);
attachStdioBridge(server);
server.listen(PORT, () => {
  console.log(`mcp-inspector-proxy listening on http://localhost:${PORT}`);
  console.log('Example: POST /mcp?url=https://your-mcp-server.example/mcp');
  console.log(
    ALLOW_STDIO
      ? 'stdio bridge ENABLED at WS /stdio (ALLOW_STDIO=1) — only expose this proxy to people you trust with shell access.'
      : 'stdio bridge disabled (set ALLOW_STDIO=1 when self-hosting to enable).'
  );
});
