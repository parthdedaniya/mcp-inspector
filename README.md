# MCP Inspector

**Postman for MCP servers.** Connect to any [Model Context Protocol](https://modelcontextprotocol.io)
server — remote (Streamable HTTP / SSE, with OAuth) or local (stdio) — browse its
tools, resources and prompts, call tools from a form generated from their JSON
Schema, and inspect every JSON-RPC message on the wire.

Live: https://parthdedaniya.github.io/mcp-inspector/

![MCP Inspector connected to the demo server](screenshots/desktop-connected.png)

## Features

**Connect**
- Streamable HTTP transport with protocol negotiation (2025-06-18, 2024-11-05
  fallback), `Mcp-Session-Id` handling, SSE response parsing, and automatic
  fallback to the legacy SSE transport.
- **stdio transport** for local servers (e.g.
  `npx -y @modelcontextprotocol/server-filesystem /tmp`) via the companion
  proxy's WebSocket bridge — opt-in and self-hosted only (see Security).
- Full MCP OAuth: RFC 9728 protected-resource discovery, RFC 8414
  authorization-server metadata, dynamic client registration (RFC 7591),
  authorization-code + PKCE (S256), token refresh, sign-in/sign-out, manual
  bearer token override.
- Multiple simultaneous server sessions in tabs, each preserving its own
  lists, selection and log; server bookmarks, recent servers, shareable
  `?server=&proxy=` links (prefill only), safe auto-reconnect.
- Per-server custom headers (masked, never logged, placeholders in exports)
  and named **environments** with `{{var}}` substitution in URL, headers and
  tool arguments.
- Built-in demo server that runs entirely offline and exercises annotations,
  structured output, resource templates, prompts, sampling, elicitation and
  roots.

**Tools**
- Schema-generated call form: `$ref`/`$defs` resolution, `allOf` merge,
  `anyOf`/`oneOf` unwrap, nested objects, arrays of objects with an
  Add/Remove item editor, enum dropdowns, date inputs, prefill from
  `examples[0]`/`default`, dotted-path inline validation — plus a free-form
  key/value row editor for `additionalProperties` tools (empty sends `{}`),
  Paste-as-JSON, description-mined suggestion chips, and a raw JSON mode.
- Annotation badges (`readOnlyHint`, `destructiveHint`, `idempotentHint`,
  `openWorldHint`) with a confirmation dialog before destructive calls.
- Structured output validated against the tool's `outputSchema`, with a
  valid/invalid indicator and error list.
- Summary-first results, collapsible JSON tree (500-node cap, leaf copy,
  copy-path), syntax highlighting, word-wrap, search-in-result, per-block
  copy, Copy JSON, copy-as-cURL / JS fetch / Python httpx snippets (token
  placeholders only), download, Ctrl/Cmd+Enter to call, timing + size.
- Per-tool latency stats (last / average / p95 + sparkline) from history.

**Resources & prompts**
- Read resources (text/image/blob), resource templates with URI-variable
  inputs, prompt argument forms with rendered message previews.

**Client capabilities**
- Declares sampling, elicitation and roots. `sampling/createMessage` opens a
  dialog to review the prompt and write/approve the assistant response;
  `elicitation/create` renders the requested schema as a form with
  accept/decline/cancel; `roots/list` answers from the settings editor.
- Server capability inspector: protocol version, serverInfo, capabilities
  tree, instructions, and the client capabilities sent.

**History, saved calls, log**
- Call history (last 50) with load-args / re-run / delete; saved
  calls/collections with export/import; **test assertions** per saved call
  (text contains, JSON path equals, not-error, max duration) with a
  Run-all pass/fail report.
- Raw JSON-RPC console (method suggestions, params editor) through the same
  session and log.
- JSON-RPC log with text/direction filters, last 100 entries persisted,
  credential-looking values scrubbed to `[redacted]`.
- Export/import all app data (tokens are never exported or imported).
- Command palette (Ctrl/Cmd+K) for tools/resources/prompts and actions;
  dark/light themes; fully responsive (workbench on desktop, inline
  expanding detail on mobile); `prefers-reduced-motion` respected.

## Stack

- **React 19 + TypeScript + Vite**
- **Tailwind CSS v4 + shadcn/ui** (Radix primitives) — Button, Input, Select,
  Tabs, Dialog, AlertDialog, Accordion, Collapsible, ScrollArea, Badge, Card,
  Tooltip, DropdownMenu, Switch, Checkbox, Skeleton, Sonner toasts, Command
  palette. Themed via CSS variables to the "Signal" palette (phosphor green
  `#3dffa0` on green-tinted near-black).
- **lucide-react** icons. No state library — React hooks only.

## Architecture

```
src/
  lib/
    mcp-client.ts     Framework-agnostic MCP client: Streamable HTTP, legacy
                      SSE, stdio (WebSocket) and demo transports, OAuth
                      2.1 + PKCE + dynamic registration, JSON-RPC logging.
    schema.ts         JSON Schema resolution, structured-output validation,
                      URI templates, JSON-path reads.
    storage.ts        localStorage model (mcp-inspector-* keys), environments,
                      {{var}} substitution, export/import, credential scrubbing.
    format.ts         Result summaries, cURL/JS/Python snippet generators,
                      latency stats.
  hooks/
    use-theme.tsx     Theme context (dark/light, persisted).
    use-local-storage.ts  useState synced to localStorage (+ cross-tab).
    use-media-query.ts    Breakpoint hook (workbench vs mobile layout).
  features/
    session/          AppProvider: sessions reducer (multi-server tabs),
                      connect/call orchestration, OAuth handling, custom
                      hooks useMcpSession / useCallHistory / useServerBookmarks.
    connect/ tools/ resources/ prompts/ console/ history/ saved/ log/
    settings/         Environments/headers/roots, sampling & elicitation
                      dialogs, capability inspector, command palette.
  components/
    ui/               shadcn/ui components.
    schema-form.tsx   JSON-Schema → form renderer (imperative collect()).
    json-view.tsx     JSON tree + syntax highlighter (React spans, no innerHTML).
    signal.tsx        Heartbeat line, status lamp, annotation badges.
server/
  proxy.js            Express CORS + OAuth proxy; opt-in /stdio WebSocket bridge.
```

### Hooks used, and why

- `useReducer` — multi-session state (sessions keyed by id) with explicit
  actions (add/close/activate/patch/append-log).
- `useContext` — theme and the app/session store (`useApp`, `useMcpSession`,
  `useCallHistory`, `useServerBookmarks`).
- `useState` / `useEffect` — forms, panels, boot sequence (OAuth callback,
  shared-link prefill, safe auto-reconnect, guarded to run once).
- `useRef` — live MCP client instances per session, form collect handles,
  search-navigation DOM refs.
- `useMemo` / `useCallback` — filtered lists, latency stats, stable handlers
  passed into memoized children.
- `useTransition` — list search filtering without blocking typing.
- `useId` — accessible form field ids in the schema renderer.
- Custom hooks — `useTheme`, `useLocalStorageState`, `useMediaQuery`.

## Local development

```bash
npm install
npm run dev        # http://localhost:5173/mcp-inspector/app.html
npm run build      # type-check + production build into dist/
npm run preview    # serve the production build
```

The Vite `base` is `/mcp-inspector/` for the GitHub Pages project site.

## Deployment

The app is a static site on GitHub Pages (project site under
`/mcp-inspector/`, served from the repo root). The Vite entry is `app.html`;
`npm run build` emits `dist/index.html` + `dist/assets/`, which are committed
at the repo root (`index.html`, `assets/`) next to the React source so Pages
serves the built app while the source stays browsable in the same repo.

Servers without CORS headers need the proxy (`server/`): deploy it anywhere
Node runs (the public instance is on Render) and point the app's Proxy URL at
it. `ALLOWED_HOSTS` (comma-separated) restricts which hosts the proxy will
forward to — include both the MCP host and its authorization-server host for
OAuth servers.

### stdio servers (self-hosted only)

Browsers cannot spawn processes, so stdio servers are bridged through the
proxy over WebSocket. That is remote code execution by design, so the bridge
is **off by default** and must never be enabled on a public deployment:

```bash
cd server && npm install
ALLOW_STDIO=1 npm start          # http://localhost:3000
```

Then set the app's Proxy URL to `http://localhost:3000`, pick the stdio
transport, and enter e.g. command `npx`, args
`-y @modelcontextprotocol/server-filesystem /tmp`. Optionally restrict
spawnable commands with `ALLOWED_COMMANDS=npx,uvx,node`.

## Security & privacy

- Tokens, history, bookmarks and settings live only in your browser's
  `localStorage` (`mcp-inspector-*` keys). Nothing is sent anywhere except to
  the MCP server (and proxy) you connect to.
- The JSON-RPC log scrubs credential-looking values to `[redacted]`; custom
  header values are masked in the UI and replaced with placeholders in
  cURL/snippet exports; exports never contain tokens.
- The public proxy has stdio disabled and an `ALLOWED_HOSTS` allowlist; it
  cannot spawn commands for anonymous users.

## License

MIT
