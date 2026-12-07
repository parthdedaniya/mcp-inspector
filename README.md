# MCP Inspector

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Postman for MCP servers.** Connect to any [Model Context Protocol](https://modelcontextprotocol.io/) server from your browser: list its tools, resources and prompts, call tools with an auto-generated form, and watch the raw JSON-RPC traffic — all in one single HTML file.

## Features

- **Single file** — `index.html` works offline, straight from disk or any static host. Zero dependencies, zero tracking, no data leaves your browser except requests to the server you connect to.
- **Transports** — Streamable HTTP (current MCP spec), legacy SSE, and Auto (tries Streamable HTTP, falls back to SSE on 404/405).
- **Full handshake** — `initialize` (protocol `2025-06-18`, falls back to `2024-11-05`) → `notifications/initialized` → `tools/list`, `resources/list`, `prompts/list`.
- **Tool calls** — schema-driven form (string / number / integer / boolean / enum / array / object, required markers, defaults, descriptions) with a raw-JSON toggle, rendered text results, `structuredContent` pretty view, and copy.
- **Resources & prompts** — read resources, get prompts with an argument form.
- **JSON-RPC log** — timestamped transcript of every request/response, collapsible JSON, per-entry copy, copy-all, download as `.json`.
- **Demo server built in** — works instantly with no server at all (tools: `echo`, `add`, `current_time`, `uuid`, `greet`).
- **Mobile-first** — single column, big tap targets, no horizontal overflow.
- **Recent servers** — saved in `localStorage`.

## Quick start

**Just open it:** double-click `index.html` (or serve it: `npx serve .`), then tap **Try demo server**.

**Connect to a real server:**

1. Paste the server URL (e.g. `https://your-server.example/mcp`).
2. Pick a transport (Auto is fine) and tap **Connect**.
3. Browse Tools / Resources / Prompts, call a tool, watch the Log tab.

## The CORS problem (read this before reporting a bug)

Browsers block cross-origin requests unless the server sends CORS headers, and most MCP servers don't. If connecting fails with:

> *This server blocked the browser request (CORS) — use the built-in proxy (see README) or a CORS-enabled server.*

…it means the server is fine — the browser is the one refusing. Three fixes:

1. **Use the proxy** (easiest, below).
2. **Enable CORS on the server** (e.g. `Access-Control-Allow-Origin: *`).
3. **Run the server on the same origin** as the app.

## Proxy (for CORS-blocked servers)

A tiny Node/Express forwarder in `server/`:

```bash
cd server
npm install
npm start          # listens on http://localhost:3000
```

Then connect the app to:

```
http://localhost:3000/mcp?url=https://your-mcp-server.example/mcp
```

The proxy forwards `POST` (Streamable HTTP) and `GET` (SSE stream), passes `Mcp-Session-Id` through both ways, and streams responses back unchanged.

### Deploy the proxy free

**Render** (easiest):

1. Push this repo to GitHub.
2. [dashboard.render.com](https://dashboard.render.com) → New → Web Service → pick the repo.
3. Root Directory: `server`, Build Command: `npm install`, Start Command: `npm start`. Free tier is fine.
4. Use the Render URL as the proxy: `https://<your-app>.onrender.com/mcp?url=<mcp-server-url>`.

**Fly.io**:

```bash
cd server
fly launch --no-deploy   # accept defaults, then:
fly deploy
```

Then use `https://<your-app>.fly.dev/mcp?url=<mcp-server-url>`.

> Security: the proxy forwards to any URL it is given. Do not expose it publicly without authentication. For personal use, run it on localhost or set `ALLOWED_HOSTS` (comma-separated hostnames) to restrict targets.

## Protocol notes

- JSON-RPC 2.0 over HTTP. Streamable HTTP responses may be a single JSON body or a `text/event-stream` (SSE) stream — both are parsed.
- `Mcp-Session-Id` from the server is captured and sent on later requests.
- HTTP `202` (accepted, no body) is treated as a successful notification.
- Timeouts: 30s per request (AbortController).
- The demo server goes through the exact same client code path as real transports.

## Project layout

```
mcp-inspector/
├── index.html          # the app — single file, built by build.sh
├── src/
│   ├── template.html   # HTML + CSS skeleton
│   ├── mcp-client.js   # transports + MCP client + demo server (no DOM)
│   └── app.js          # UI (browser only)
├── build.sh            # inlines src/*.js into index.html
├── server/
│   ├── proxy.js        # CORS proxy (Node/Express)
│   └── package.json
├── hidden_tests/       # e2e tests against a real MCP SDK server (not part of the app)
├── README.md
├── LICENSE
└── .gitignore
```

Rebuild after editing `src/`:

```bash
./build.sh
```

## Tests

`hidden_tests/` boots a real MCP server from the official TypeScript SDK (`@modelcontextprotocol/sdk`) and runs the app's own client against it over Streamable HTTP: initialize, `tools/list`, `tools/call` (with arguments), `resources/list`, error handling (calling a nonexistent tool surfaces a clean `isError` result), and the in-process demo transport end-to-end. It also covers the legacy SSE transport and plain-language CORS error handling.

```bash
cd hidden_tests
npm install
npm test          # 20 e2e checks vs the real SDK server
npm run test:ui   # 11 UI checks: loads built index.html in jsdom, clicks through demo connect -> tool call -> log -> resource -> prompt
npm run test:proxy  # 3 checks: client -> server/proxy.js -> SDK server (needs `cd ../server && npm install` first)
```

## License

MIT — see [LICENSE](LICENSE).
