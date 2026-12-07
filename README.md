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
- **Call history** — every tool call (tool, args, duration, success/error) in a History tab; tap to load its args, Re-run to execute again. Last-used args are restored when you reopen a tool.
- **Saved calls & collections** — save any call with a name + collection, export/import as JSON.
- **Bookmarks & share links** — named server bookmarks, and copy a link (`?server=…&proxy=…`) that opens prefilled. Safe auto-reconnect on load: demo server, or a server with a stored non-expired token only — never an OAuth redirect from a link.
- **Response tools** — syntax-highlighted JSON, summary-first with the full response as a collapsible JSON tree (click a value to copy it, copy its path), per-block copy, Copy as cURL (token redacted), download result, in-result search, word-wrap toggle, size + timing in the header.
- **Smart forms** — prefill from schema `examples`/`default`, date/datetime inputs, enum dropdowns, and inline validation that blocks a call before it is sent.
- **Log filters & persistence** — filter by text/direction, expand any entry to highlighted JSON, last 100 entries restored on reload (credentials scrubbed).
- **Lists cache & refresh** — tools/resources/prompts cached per server for instant offline browsing (with a cache badge), Refresh lists button, and a Ping button. Server `list_changed` notifications offer a refresh.
- **Data export/import** — one JSON file with bookmarks, recents, saved calls, history and cached lists; imports validate and never include tokens.

## Quick start

**Just open it:** double-click `index.html` (or serve it: `npx serve .`), then tap **Try demo server**.

**Connect to a real server:**

1. Paste the server URL (e.g. `https://your-server.example/mcp`).
2. Pick a transport (Auto is fine) and tap **Connect**.
3. Browse Tools / Resources / Prompts, call a tool, watch the Log tab.

## The CORS problem (read this before reporting a bug)

Browsers block cross-origin requests unless the server sends CORS headers, and most MCP servers don't. If connecting fails with:

> *This server blocked the browser request — check the Proxy URL below.*

…it means the server is fine — the browser is the one refusing. Three fixes:

1. **Use the proxy** (easiest, below).
2. **Enable CORS on the server** (e.g. `Access-Control-Allow-Origin: *`).
3. **Run the server on the same origin** as the app.

That message appears when no Proxy URL is set. With a proxy set, a failure to reach the proxy says so instead — see "Proxy" below.

## Proxy (for CORS-blocked servers)

A tiny Node/Express forwarder in `server/`:

```bash
cd server
npm install
npm start          # listens on http://localhost:3000
```

Then paste the proxy URL into the app's **Proxy URL** field:

```
http://localhost:3000
```

Every request then goes to `<proxy>/mcp?url=<server-url>` — MCP calls, OAuth discovery, client registration and the token exchange alike. The proxy forwards requests generically (any method, raw body, bytes as-is: JSON and form-encoded), passes `Content-Type`, `Accept`, `Mcp-Session-Id` and `Authorization` upstream, passes `Content-Type`, `Mcp-Session-Id` and `WWW-Authenticate` back, preserves status codes (incl. 202 and 401), and streams responses back unchanged.

Free hosts sleep when idle: the first request after a quiet spell can take ~a minute while the proxy wakes up. The app accounts for that — with a Proxy URL set it waits up to 90s per request (30s without one) and retries once if the proxy doesn't answer the first time. If you still see *"Could not reach the proxy…"*, wait a few seconds and tap Connect again.

### Deploy the proxy free

**Render** (easiest):

1. Push this repo to GitHub.
2. [dashboard.render.com](https://dashboard.render.com) → New → Web Service → pick the repo.
3. Root Directory: `server`, Build Command: `npm install`, Start Command: `npm start`. Free tier is fine.
4. Paste the Render URL into the app's **Proxy URL** field: `https://<your-app>.onrender.com` (the app appends `/mcp?url=<server-url>` itself).

**Fly.io**:

```bash
cd server
fly launch --no-deploy   # accept defaults, then:
fly deploy
```

Then use `https://<your-app>.fly.dev` as the **Proxy URL**.

> Security: the proxy forwards to any URL it is given. Do not expose it publicly without authentication. For personal use, run it on localhost or set `ALLOWED_HOSTS` (comma-separated hostnames) to restrict targets. For an OAuth-protected server, `ALLOWED_HOSTS` must include BOTH the MCP host AND the authorization-server host (e.g. `stg-mcp.zstrike.io,stg-api.zstrike.io`).

## Connecting to servers that need sign-in (OAuth)

Some MCP servers answer `401 Unauthorized` with a `WWW-Authenticate: Bearer` challenge — they need a login before they talk MCP. The app handles that two ways:

**Automatic sign-in (recommended).** Set the **Proxy URL** (above) if the server also blocks browser requests, then tap Connect. On a 401 the app:

1. Reads the server's `/.well-known/oauth-protected-resource` document to find its authorization server.
2. Reads the authorization server's `/.well-known/oauth-authorization-server` metadata.
3. Registers itself as a public client (dynamic client registration, no secret).
4. Sends you to the server's login page (authorization code + PKCE S256).
5. On return, exchanges the code for tokens, stores them in `localStorage` (per server), and connects automatically.

If the access token later expires, a 401 triggers one refresh-token retry automatically; if the refresh fails, the app signs you in again. **Sign out** (in the Connection panel) clears the stored tokens for that server.

**Paste a token.** If you already have a Bearer token, paste it in **Access token** and tap Connect — the app sends `Authorization: Bearer <token>` on every call and never starts the redirect flow.

If a server needs sign-in but publishes no authorization server, the app says so plainly: *"This server needs a Bearer token — paste one in Access token, or tap Connect to sign in."*

## Protocol notes

- JSON-RPC 2.0 over HTTP. Streamable HTTP responses may be a single JSON body or a `text/event-stream` (SSE) stream — both are parsed.
- `Mcp-Session-Id` from the server is captured and sent on later requests.
- HTTP `202` (accepted, no body) is treated as a successful notification.
- Timeouts: 30s per request (90s when a Proxy URL is set — free proxies can take ~a minute to wake), with one automatic retry on a transient network failure (AbortController).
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
