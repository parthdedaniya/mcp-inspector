# Chrome Web Store listing — MCP Inspector

## Name
MCP Inspector

## Short description (≤132 chars)
Postman for MCP servers: connect directly (incl. localhost), browse tools, resources and prompts, inspect JSON-RPC traffic.

## Category
Developer Tools

## Detailed description

**Postman for MCP servers — in Chrome's side panel.**

Building a Model Context Protocol (MCP) server? MCP Inspector connects to it
directly from your browser — no proxy, no CORS errors, and localhost servers
just work. Click the toolbar icon, paste your server URL (for example
`http://localhost:3000/mcp`), and start inspecting.

**Connect**
- Streamable HTTP transport with protocol negotiation (2025-06-18, 2024-11-05
  fallback) and automatic fallback to the legacy SSE transport.
- Full MCP OAuth: protected-resource discovery, dynamic client registration,
  authorization-code + PKCE sign-in in Chrome's auth window, token refresh.
  Or paste a bearer token manually.
- Multiple simultaneous server sessions in tabs; bookmarks and recent
  servers; per-server custom headers; named environments with `{{var}}`
  substitution.
- Built-in demo server that runs entirely offline — try every feature
  without a server of your own.

**Tools, resources, prompts**
- Schema-generated call forms: nested objects, arrays of objects, enums,
  `$ref`/`allOf`/`anyOf` resolution, inline validation — plus a free-form
  editor and raw JSON mode.
- Annotation badges (read-only, destructive, idempotent, open-world) with a
  confirmation before destructive calls.
- Structured output validated against the tool's `outputSchema`.
- Read resources and resource templates; render prompts from argument forms.

**Inspect**
- Every JSON-RPC message in a filterable log (credentials scrubbed).
- Summary-first results with a collapsible JSON tree, search-in-result,
  copy-as-cURL / JS fetch / Python httpx snippets.
- Call history, saved calls/collections with test assertions and a
  run-all pass/fail report, per-tool latency stats, raw JSON-RPC console,
  command palette (Ctrl/Cmd+K), sampling/elicitation/roots dialogs,
  server capability inspector.
- Side panel for quick checks, full-page view for deep work. Dark/light
  themes.

**Privacy**
No accounts, no analytics, no tracking. Tokens, history and settings live
only in your browser's local storage. The extension talks only to the MCP
servers you enter — and Chrome asks your permission for each server origin
before the first connection.

Open source (MIT): https://github.com/parthdedaniya/mcp-inspector
Web version: https://parthdedaniya.github.io/mcp-inspector/

## Permission justifications

**Optional host permissions (`http://*/*`, `https://*/*`)**
The extension's single purpose is connecting to MCP servers whose URLs the
user types in — remote servers and local development servers
(`http://localhost:…`) alike. The origins cannot be known in advance, so
host access is declared optional and requested at runtime, only for the
specific origin the user entered, only when they click Connect. No blanket
host permission is requested at install, and no page content is read.

**`sidePanel`**
The main UI is Chrome's side panel, opened by clicking the toolbar icon, so
the inspector sits next to the page or docs the developer is working with.

**`identity`**
Used for MCP OAuth sign-in: `chrome.identity.launchWebAuthFlow` runs the
authorization server's login page in Chrome's auth window and returns the
authorization code to the extension. No Google account data is accessed.

**`storage`**
Persists the user's own data locally: server bookmarks, call history, saved
calls, environments, custom headers, roots, theme, and OAuth tokens for
servers they signed in to. Nothing leaves the browser except requests to
the MCP servers the user connects to.

## Privacy policy URL
https://parthdedaniya.github.io/mcp-inspector/privacy.html
(source: `store/privacy.html`, to be committed at the repo root)

## Assets
- Icon: `store/icon-128.png`
- Screenshots (1280×800): `store/screenshot-sidepanel-1280x800.png`,
  `store/screenshot-fullpage-1280x800.png`
- Package: `mcp-inspector-extension-v<version>.zip` (project root,
  from `npm run build:extension`)
