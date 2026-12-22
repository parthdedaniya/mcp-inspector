# MCP Inspector — Privacy Policy

Last updated: 22 December 2026

MCP Inspector (the Chrome extension and the web app at
https://parthdedaniya.github.io/mcp-inspector/) is a developer tool for
inspecting Model Context Protocol (MCP) servers. It is open source under
the MIT license: https://github.com/parthdedaniya/mcp-inspector

## What we collect

Nothing. There are no accounts, no analytics, no tracking, no advertising,
and no server operated by us that receives your data.

## What is stored, and where

Everything the app remembers is stored locally in your browser
(`localStorage`, keys prefixed `mcp-inspector-`):

- server bookmarks and recent server URLs
- call history and saved calls/collections
- environments, custom header values, and roots you configure
- OAuth access/refresh tokens for MCP servers you sign in to
- theme preference and cached tool/resource/prompt lists

This data never leaves your browser except as described below. Clearing
the extension's site data (or uninstalling it) deletes it.

## Network requests

The extension makes network requests only to:

1. **MCP servers you enter** — to connect, list tools/resources/prompts,
   and make the calls you initiate. Chrome asks your permission for each
   server origin before the first connection; access is requested only
   for that specific origin.
2. **Those servers' authorization servers** — only if a server requires
   OAuth sign-in, for discovery, client registration, and token exchange.

No other hosts are contacted. There is no telemetry endpoint.

## Permissions

- **Optional host permissions** — requested at runtime for the specific
  MCP server origin you connect to (including `localhost` development
  servers). No blanket access at install; no web page content is read.
- **Side panel** — shows the inspector UI next to your current tab.
- **Identity** — runs OAuth sign-in via `chrome.identity.launchWebAuthFlow`.
  No Google account data is accessed.
- **Storage** — persists the local data listed above.

## Sharing

We do not sell, share, or transfer any data, because we never receive any.

## Contact

Questions: open an issue at
https://github.com/parthdedaniya/mcp-inspector/issues
