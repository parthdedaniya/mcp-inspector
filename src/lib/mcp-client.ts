/* ============================================================================
 * MCP Inspector — lib/mcp-client.ts
 * ----------------------------------------------------------------------------
 * Framework-agnostic Model Context Protocol client (JSON-RPC 2.0).
 * No React, no DOM assumptions beyond fetch / WebSocket / WebCrypto, so the
 * same module runs in the browser and in Node tests.
 *
 * Transports (all behind one interface):
 *   StreamableHttpTransport — current MCP spec (POST, JSON or SSE replies)
 *   SseTransport            — legacy SSE transport (GET stream + POST endpoint)
 *   StdioTransport          — local stdio servers via the proxy's /stdio
 *                             WebSocket bridge (self-hosted proxy only)
 *   DemoTransport           — in-process demo server (same code path as real)
 *
 * Client capabilities declared at initialize: sampling, elicitation, roots.
 * Server-initiated requests (sampling/createMessage, elicitation/create,
 * roots/list) are routed to the app's onServerRequest handler, whose result
 * is sent back over whichever transport carried the request.
 * ========================================================================== */

export const APP_NAME = 'MCP Inspector'
export const APP_VERSION = '2.0.0'
export const PROTOCOL_VERSIONS = ['2025-06-18', '2024-11-05'] as const
export const DEFAULT_PROXY_URL = 'https://mcp-inspector-proxy.onrender.com'

/* ------------------------------------------------------------------ */
/* Wire types                                                          */
/* ------------------------------------------------------------------ */

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

export interface JsonRpcErrorObject {
  code: number
  message: string
  data?: unknown
}

export interface JsonRpcMessage {
  jsonrpc: '2.0'
  id?: string | number
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: JsonRpcErrorObject
}

export interface ToolAnnotations {
  title?: string
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

export interface McpTool {
  name: string
  title?: string
  description?: string
  inputSchema?: JsonSchema
  outputSchema?: JsonSchema
  annotations?: ToolAnnotations
}

export interface McpResource {
  uri: string
  name?: string
  title?: string
  description?: string
  mimeType?: string
}

export interface McpResourceTemplate {
  uriTemplate: string
  name?: string
  title?: string
  description?: string
  mimeType?: string
}

export interface McpPromptArgument {
  name: string
  description?: string
  required?: boolean
}

export interface McpPrompt {
  name: string
  title?: string
  description?: string
  arguments?: McpPromptArgument[]
}

/** A JSON Schema node, as far as this app cares. Extra keys pass through. */
export interface JsonSchema {
  type?: string | string[]
  description?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  additionalProperties?: boolean | JsonSchema
  enum?: unknown[]
  default?: unknown
  examples?: unknown[]
  format?: string
  $ref?: string
  $defs?: Record<string, JsonSchema>
  definitions?: Record<string, JsonSchema>
  allOf?: JsonSchema[]
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  __circular?: boolean
  [key: string]: unknown
}

export interface ServerInfo {
  name: string
  version?: string
  title?: string
}

export interface InitializeResult {
  protocolVersion: string
  capabilities: Record<string, unknown>
  serverInfo: ServerInfo
  instructions?: string
}

export interface ConnectInfo {
  serverInfo: ServerInfo
  protocolVersion: string
  capabilities: Record<string, unknown>
  instructions?: string
  sessionId: string | null
  tools: McpTool[]
  resources: McpResource[]
  resourceTemplates: McpResourceTemplate[]
  prompts: McpPrompt[]
}

export type LogDirection = 'out' | 'in'
export interface LogEntry {
  ts: string
  dir: LogDirection
  method: string
  payload: unknown
}

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export type McpErrorCode =
  | 'NETWORK' // fetch failed — usually CORS in a browser, or proxy asleep
  | 'HTTP'
  | 'RPC'
  | 'TIMEOUT'
  | 'PROTOCOL'
  | 'AUTH_REDIRECT' // an OAuth sign-in redirect is starting
  | 'AUTH_CANCELLED' // user closed the OAuth sign-in window (extension)
  | 'STDIO_DISABLED' // proxy has ALLOW_STDIO off
  | 'STDIO_SPAWN' // proxy could not spawn the command

export class McpError extends Error {
  code: McpErrorCode
  detail?: unknown
  status?: number
  wwwAuthenticate?: string | null
  timeoutMs?: number

  constructor(message: string, code: McpErrorCode = 'PROTOCOL', detail?: unknown) {
    super(message)
    this.name = 'McpError'
    this.code = code
    if (detail !== undefined) this.detail = detail
  }
}

function isMcpError(e: unknown): e is McpError {
  return e instanceof McpError
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function nowIso(): string {
  return new Date().toISOString()
}

export function uuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

/**
 * A fetch() implementation bound to the global object. Bare `fetch` is a
 * brand-checked method of Window in browsers: calling it as
 * `transport.fetchFn(url)` (this = the transport) throws "Illegal
 * invocation" before any request is made. Binding once fixes every
 * call site (all transports + McpOAuth). This was the v1.2.3 bug.
 */
function defaultFetch(): typeof fetch {
  if (typeof fetch !== 'undefined') return fetch.bind(globalThis)
  throw new McpError('No fetch() available in this environment', 'PROTOCOL')
}

/* ------------------------------------------------------------------ */
/* Base64url + PKCE helpers (OAuth, RFC 7636)                          */
/* ------------------------------------------------------------------ */

function base64urlEncode(bytes: Uint8Array): string {
  let b64: string
  const NodeBuffer = (globalThis as { Buffer?: { from(b: Uint8Array): { toString(enc: string): string } } }).Buffer
  if (NodeBuffer) {
    b64 = NodeBuffer.from(bytes).toString('base64')
  } else {
    let bin = ''
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
    b64 = btoa(bin)
  }
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomTokenString(length: number): string {
  const bytes = new Uint8Array(Math.ceil((length * 3) / 4))
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return base64urlEncode(bytes).slice(0, length)
}

export async function pkceChallenge(verifier: string): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new McpError('PKCE needs a secure context (crypto.subtle is unavailable)', 'PROTOCOL')
  }
  const data = new TextEncoder().encode(verifier)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return base64urlEncode(new Uint8Array(hash))
}

export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomTokenString(64)
  return { verifier, challenge: await pkceChallenge(verifier) }
}

/* ------------------------------------------------------------------ */
/* Proxy + OAuth discovery URL helpers                                 */
/* ------------------------------------------------------------------ */

/** Route a target URL through the proxy: <proxy>/mcp?url=<encoded target>. */
export function buildProxyUrl(proxyBase: string, targetUrl: string): string {
  return `${String(proxyBase || '').replace(/\/+$/, '')}/mcp?url=${encodeURIComponent(targetUrl)}`
}

/** RFC 9728: <origin>/.well-known/oauth-protected-resource<path> */
export function protectedResourceMetadataUrl(resourceUrl: string): string {
  const u = new URL(resourceUrl)
  return `${u.origin}/.well-known/oauth-protected-resource${u.pathname.replace(/\/$/, '')}`
}

/** RFC 8414: <origin>/.well-known/oauth-authorization-server<path> */
export function authServerMetadataUrl(issuerUrl: string): string {
  const u = new URL(issuerUrl)
  return `${u.origin}/.well-known/oauth-authorization-server${u.pathname.replace(/\/$/, '')}`
}

export interface AuthServerMetadata {
  issuer?: string
  authorization_endpoint: string
  token_endpoint: string
  registration_endpoint?: string
  [key: string]: unknown
}

export function buildAuthorizeUrl(
  asMeta: AuthServerMetadata,
  opts: { clientId: string; redirectUri: string; challenge: string; resource: string; state: string },
): string {
  const u = new URL(asMeta.authorization_endpoint)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', opts.clientId)
  u.searchParams.set('redirect_uri', opts.redirectUri)
  u.searchParams.set('code_challenge', opts.challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  u.searchParams.set('resource', opts.resource)
  u.searchParams.set('state', opts.state)
  return u.toString()
}

/* ------------------------------------------------------------------ */
/* Transport interface                                                 */
/* ------------------------------------------------------------------ */

export type HeadersFn = () => Record<string, string>

/**
 * Handles a server-initiated request (sampling/createMessage,
 * elicitation/create, roots/list, ping…). Resolve with the JSON-RPC
 * result; throw { code, message } (or McpError) to answer with an error.
 */
export type ServerRequestHandler = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>

export interface Transport {
  /** Send one JSON-RPC message; resolves with the response, or null for notifications. */
  send(request: JsonRpcMessage, signal?: AbortSignal | null): Promise<JsonRpcMessage | null>
  getSessionId(): string | null
  close(): void
  onNotification?: ((msg: JsonRpcMessage) => void) | null
  onServerRequest?: ServerRequestHandler | null
  /** Optional: server stderr lines (stdio transport). */
  onStderr?: ((line: string) => void) | null
}

export interface TransportOptions {
  fetchFn?: typeof fetch
  headers?: Record<string, string> | HeadersFn
  onNotification?: (msg: JsonRpcMessage) => void
  onServerRequest?: ServerRequestHandler
}

function extraHeadersOf(opts: TransportOptions): Record<string, string> {
  const h = opts.headers
  return typeof h === 'function' ? h() : h || {}
}

/* ------------------------------------------------------------------ */
/* SSE parsing — incremental, works on streamed text chunks            */
/* ------------------------------------------------------------------ */

export interface SseEvent {
  event: string | null
  data: string
  id: string | null
}

export class SseParser {
  private buf = ''
  private current: { event: string | null; data: string[]; id: string | null } = {
    event: null,
    data: [],
    id: null,
  }

  push(chunk: string): SseEvent[] {
    this.buf += chunk
    const out: SseEvent[] = []
    let idx: number
    while ((idx = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, idx).replace(/\r$/, '')
      this.buf = this.buf.slice(idx + 1)
      if (line === '') {
        if (this.current.data.length > 0) {
          out.push({
            event: this.current.event,
            data: this.current.data.join('\n'),
            id: this.current.id,
          })
        }
        this.current = { event: null, data: [], id: null }
      } else if (line.startsWith('event:')) {
        this.current.event = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        let v = line.slice(5)
        if (v.charAt(0) === ' ') v = v.slice(1)
        this.current.data.push(v)
      } else if (line.startsWith('id:')) {
        this.current.id = line.slice(3).trim()
      }
      // ":", "retry:" and unknown fields are ignored.
    }
    return out
  }
}

async function readSseStream(
  response: Response,
  onEvent: (ev: SseEvent) => void,
): Promise<void> {
  if (!response.body) return
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const parser = new SseParser()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    for (const ev of parser.push(decoder.decode(value, { stream: true }))) onEvent(ev)
  }
}

/* ------------------------------------------------------------------ */
/* Streamable HTTP transport (current MCP spec)                        */
/* ------------------------------------------------------------------ */

export class StreamableHttpTransport implements Transport {
  onNotification: ((msg: JsonRpcMessage) => void) | null
  onServerRequest: ServerRequestHandler | null
  private sessionId: string | null = null
  private readonly fetchFn: typeof fetch
  private readonly url: string
  private readonly opts: TransportOptions

  constructor(url: string, opts: TransportOptions = {}) {
    this.url = url
    this.opts = opts
    this.fetchFn = opts.fetchFn || defaultFetch()
    this.onNotification = opts.onNotification || null
    this.onServerRequest = opts.onServerRequest || null
  }

  getSessionId(): string | null {
    return this.sessionId
  }

  close(): void {}

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId
    Object.assign(headers, extraHeadersOf(this.opts))
    return headers
  }

  /** POST a JSON-RPC response to a server-initiated request. Fire-and-forget. */
  private sendResponse(response: JsonRpcMessage): void {
    this.fetchFn(this.url, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(response),
    }).catch(() => {
      /* the server will time the request out on its side */
    })
  }

  private dispatchServerMessage(msg: JsonRpcMessage): void {
    if (msg.method !== undefined && msg.id !== undefined) {
      // Server-initiated request (sampling / elicitation / roots / ping).
      void answerServerRequest(msg, this.onServerRequest).then((response) => {
        if (response) this.sendResponse(response)
      })
    } else if (msg.method !== undefined) {
      try {
        this.onNotification?.(msg)
      } catch {
        /* ignore listener errors */
      }
    }
  }

  async send(request: JsonRpcMessage, signal?: AbortSignal | null): Promise<JsonRpcMessage | null> {
    let res: Response
    try {
      res = await this.fetchFn(this.url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(request),
        signal: signal ?? undefined,
      })
    } catch (e) {
      throw wrapFetchError(e)
    }

    const sid = res.headers?.get?.('mcp-session-id')
    if (sid) this.sessionId = sid

    if (res.status === 202) return null // accepted, no body (notification)

    if (!res.ok) {
      // Capture status + WWW-Authenticate: a 401 Bearer challenge starts OAuth.
      const wwwAuth = res.headers?.get?.('www-authenticate') ?? null
      const msg = `HTTP ${res.status} ${res.statusText || ''}`.trim()
      let detail = ''
      try {
        detail = (await res.text()).slice(0, 500)
      } catch {
        /* body unreadable — status alone will have to do */
      }
      const err = new McpError(msg, 'HTTP', detail || undefined)
      err.status = res.status
      err.wwwAuthenticate = wwwAuth
      throw err
    }

    const ctype = (res.headers?.get?.('content-type') || '').toLowerCase()
    if (ctype.includes('text/event-stream')) {
      // SSE stream of JSON-RPC messages. Notifications and server requests
      // can ride along next to the reply; dispatch those, return the reply
      // matching this request id (or the last reply if none matches).
      //
      // A server request (sampling/elicitation) blocks the tool call: the
      // stream stays open while the user answers in a dialog, and our
      // answer goes back as a separate POST. So we must keep reading
      // until the matching reply arrives — which readSseStream does.
      const replies: JsonRpcMessage[] = []
      try {
        await readSseStream(res, (ev) => {
          if (!ev.data) return
          let msg: JsonRpcMessage
          try {
            msg = JSON.parse(ev.data) as JsonRpcMessage
          } catch {
            return
          }
          if (msg.method !== undefined) this.dispatchServerMessage(msg)
          else replies.push(msg)
        })
      } catch (e) {
        throw wrapFetchError(e)
      }
      if (replies.length === 0) return null
      return replies.find((r) => r.id !== undefined && r.id === request.id) ?? replies[replies.length - 1]
    }

    try {
      return (await res.json()) as JsonRpcMessage
    } catch (e) {
      throw wrapFetchError(e)
    }
  }
}

function wrapFetchError(e: unknown): McpError {
  if (isMcpError(e)) return e
  if (e instanceof Error && e.name === 'AbortError') return new McpError('Request timed out', 'TIMEOUT')
  return new McpError(
    `Network request failed: ${e instanceof Error ? e.message : String(e)}`,
    'NETWORK',
  )
}

/**
 * Run the app's server-request handler and shape its outcome as a JSON-RPC
 * response. No handler (or an unknown method) answers -32601, per spec.
 */
export async function answerServerRequest(
  msg: JsonRpcMessage,
  handler: ServerRequestHandler | null | undefined,
): Promise<JsonRpcMessage | null> {
  if (msg.id === undefined || !msg.method) return null
  if (!handler) {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${msg.method}` },
    }
  }
  try {
    const result = await handler(msg.method, msg.params || {})
    return { jsonrpc: '2.0', id: msg.id, result }
  } catch (e) {
    const err = e as { code?: number; message?: string }
    return {
      jsonrpc: '2.0',
      id: msg.id,
      error: {
        code: typeof err?.code === 'number' ? err.code : -32603,
        message: err?.message || 'Internal error',
      },
    }
  }
}

/* ------------------------------------------------------------------ */
/* Legacy SSE transport                                                */
/* ------------------------------------------------------------------ */

export class SseTransport implements Transport {
  onNotification: ((msg: JsonRpcMessage) => void) | null
  onServerRequest: ServerRequestHandler | null
  private endpoint: string | null = null
  private endpointPromise: Promise<void> | null = null
  private pending = new Map<string | number, { resolve: (m: JsonRpcMessage) => void; reject: (e: Error) => void }>()
  private closed = false
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private readonly fetchFn: typeof fetch
  private readonly url: string
  private readonly opts: TransportOptions

  constructor(url: string, opts: TransportOptions = {}) {
    this.url = url
    this.opts = opts
    this.fetchFn = opts.fetchFn || defaultFetch()
    this.onNotification = opts.onNotification || null
    this.onServerRequest = opts.onServerRequest || null
  }

  getSessionId(): string | null {
    return null
  }

  close(): void {
    this.closed = true
    try {
      void this.reader?.cancel()
    } catch {
      /* ignore */
    }
    for (const p of this.pending.values()) p.reject(new McpError('Transport closed', 'PROTOCOL'))
    this.pending.clear()
  }

  private authError(res: Response, msg: string): McpError {
    const err = new McpError(msg, 'HTTP')
    err.status = res.status
    err.wwwAuthenticate = res.headers?.get?.('www-authenticate') ?? null
    return err
  }

  private postHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...extraHeadersOf(this.opts),
    }
  }

  private ensureStream(): Promise<void> {
    if (this.endpointPromise) return this.endpointPromise
    this.endpointPromise = (async () => {
      let res: Response
      try {
        res = await this.fetchFn(this.url, {
          method: 'GET',
          headers: { Accept: 'text/event-stream', ...extraHeadersOf(this.opts) },
        })
      } catch (e) {
        throw wrapFetchError(e)
      }
      if (!res.ok) throw this.authError(res, `HTTP ${res.status} ${res.statusText || ''}`.trim())
      if (!res.body) throw new McpError('SSE stream has no body', 'PROTOCOL')

      const parser = new SseParser()
      const reader = res.body.getReader()
      this.reader = reader
      const decoder = new TextDecoder()
      const pump = async (): Promise<void> => {
        try {
          for (;;) {
            if (this.closed) return
            const { done, value } = await reader.read()
            if (done) return
            for (const ev of parser.push(decoder.decode(value, { stream: true }))) {
              this.handleEvent(ev)
            }
          }
        } catch (e) {
          if (this.closed) return
          for (const p of this.pending.values()) {
            p.reject(new McpError(`SSE stream ended: ${e instanceof Error ? e.message : e}`, 'NETWORK'))
          }
          this.pending.clear()
        }
      }
      void pump()

      // Wait for the endpoint event.
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new McpError('No endpoint event received from SSE stream', 'PROTOCOL')),
          30000,
        )
        const check = setInterval(() => {
          if (this.endpoint) {
            clearInterval(check)
            clearTimeout(timer)
            resolve()
          }
        }, 25)
      })
    })()
    return this.endpointPromise
  }

  private handleEvent(ev: SseEvent): void {
    if (ev.event === 'endpoint' && ev.data) {
      try {
        this.endpoint = new URL(ev.data.trim(), this.url).toString()
      } catch {
        this.endpoint = ev.data.trim()
      }
      return
    }
    if (!ev.data) return
    let msg: JsonRpcMessage
    try {
      msg = JSON.parse(ev.data) as JsonRpcMessage
    } catch {
      return
    }
    if (msg.id !== undefined && msg.method === undefined && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!
      this.pending.delete(msg.id)
      p.resolve(msg)
    } else if (msg.method !== undefined && msg.id !== undefined) {
      void answerServerRequest(msg, this.onServerRequest).then((response) => {
        if (response && this.endpoint) {
          this.fetchFn(this.endpoint, {
            method: 'POST',
            headers: this.postHeaders(),
            body: JSON.stringify(response),
          }).catch(() => {})
        }
      })
    } else if (msg.method !== undefined) {
      try {
        this.onNotification?.(msg)
      } catch {
        /* ignore */
      }
    }
  }

  async send(request: JsonRpcMessage): Promise<JsonRpcMessage | null> {
    await this.ensureStream()
    if (!this.endpoint) throw new McpError('No endpoint from SSE stream', 'PROTOCOL')
    if (request.id === undefined) {
      await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: this.postHeaders(),
        body: JSON.stringify(request),
      })
      return null
    }
    const reply = new Promise<JsonRpcMessage>((resolve, reject) => {
      this.pending.set(request.id!, { resolve, reject })
    })
    try {
      const res = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: this.postHeaders(),
        body: JSON.stringify(request),
      })
      if (!res.ok) throw this.authError(res, `HTTP ${res.status} ${res.statusText || ''}`.trim())
    } catch (e) {
      this.pending.delete(request.id)
      throw wrapFetchError(e)
    }
    return reply
  }
}

/* ------------------------------------------------------------------ */
/* Stdio transport (via the proxy's /stdio WebSocket bridge)           */
/*                                                                     */
/* The browser cannot spawn processes, so a stdio MCP server runs      */
/* next to a self-hosted copy of the proxy: the proxy spawns the       */
/* command and bridges newline-delimited JSON-RPC over a WebSocket.    */
/* The public proxy has this disabled (ALLOW_STDIO unset) and answers  */
/* STDIO_DISABLED — spawning arbitrary commands for anonymous          */
/* internet users would be remote code execution as a service.         */
/* ------------------------------------------------------------------ */

export interface StdioConfig {
  command: string
  args: string[]
  env: Record<string, string>
}

type StdioControlMessage =
  | { type: 'started'; pid?: number }
  | { type: 'error'; code: string; message: string }
  | { type: 'stderr'; data: string }
  | { type: 'exit'; code: number | null }

export class StdioTransport implements Transport {
  onNotification: ((msg: JsonRpcMessage) => void) | null = null
  onServerRequest: ServerRequestHandler | null = null
  onStderr: ((line: string) => void) | null = null
  private ws: WebSocket | null = null
  private startPromise: Promise<void> | null = null
  private pending = new Map<string | number, { resolve: (m: JsonRpcMessage) => void; reject: (e: Error) => void }>()
  private closed = false

  private readonly proxyBase: string
  private readonly config: StdioConfig

  constructor(proxyBase: string, config: StdioConfig) {
    this.proxyBase = proxyBase
    this.config = config
  }

  getSessionId(): string | null {
    return null
  }

  close(): void {
    this.closed = true
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
    for (const p of this.pending.values()) p.reject(new McpError('Transport closed', 'PROTOCOL'))
    this.pending.clear()
  }

  private wsUrl(): string {
    const base = this.proxyBase.replace(/\/+$/, '')
    return `${base.replace(/^http/, 'ws')}/stdio`
  }

  private ensureStarted(): Promise<void> {
    if (this.startPromise) return this.startPromise
    this.startPromise = new Promise<void>((resolve, reject) => {
      let settled = false
      const fail = (e: McpError) => {
        if (!settled) {
          settled = true
          reject(e)
        }
      }
      let ws: WebSocket
      try {
        ws = new WebSocket(this.wsUrl())
      } catch (e) {
        fail(new McpError(`Could not open WebSocket to proxy: ${e instanceof Error ? e.message : e}`, 'NETWORK'))
        return
      }
      this.ws = ws
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'start', ...this.config }))
      }
      ws.onerror = () => {
        fail(new McpError('Could not reach the proxy WebSocket — is the proxy running?', 'NETWORK'))
      }
      ws.onclose = () => {
        fail(new McpError('Proxy closed the stdio connection', 'NETWORK'))
        if (!this.closed) {
          for (const p of this.pending.values()) {
            p.reject(new McpError('Stdio server connection closed', 'NETWORK'))
          }
          this.pending.clear()
        }
      }
      ws.onmessage = (event: MessageEvent) => {
        let msg: JsonRpcMessage & Partial<StdioControlMessage>
        try {
          msg = JSON.parse(String(event.data))
        } catch {
          return
        }
        // Control messages from the bridge carry `type`, JSON-RPC carries `jsonrpc`.
        if (msg.jsonrpc !== '2.0') {
          const ctl = msg as StdioControlMessage
          if (ctl.type === 'started') {
            if (!settled) {
              settled = true
              resolve()
            }
          } else if (ctl.type === 'error') {
            fail(
              new McpError(
                ctl.message,
                ctl.code === 'STDIO_DISABLED' ? 'STDIO_DISABLED' : 'STDIO_SPAWN',
              ),
            )
          } else if (ctl.type === 'stderr') {
            try {
              this.onStderr?.(ctl.data)
            } catch {
              /* ignore */
            }
          } else if (ctl.type === 'exit') {
            for (const p of this.pending.values()) {
              p.reject(new McpError(`Stdio server exited (code ${ctl.code ?? '?'})`, 'NETWORK'))
            }
            this.pending.clear()
          }
          return
        }
        this.handleRpc(msg as JsonRpcMessage)
      }
    })
    return this.startPromise
  }

  private handleRpc(msg: JsonRpcMessage): void {
    if (msg.id !== undefined && msg.method === undefined && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!
      this.pending.delete(msg.id)
      p.resolve(msg)
    } else if (msg.method !== undefined && msg.id !== undefined) {
      void answerServerRequest(msg, this.onServerRequest).then((response) => {
        if (response) this.ws?.send(JSON.stringify(response))
      })
    } else if (msg.method !== undefined) {
      try {
        this.onNotification?.(msg)
      } catch {
        /* ignore */
      }
    }
  }

  async send(request: JsonRpcMessage): Promise<JsonRpcMessage | null> {
    await this.ensureStarted()
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new McpError('Stdio connection is not open', 'NETWORK')
    }
    if (request.id === undefined) {
      this.ws.send(JSON.stringify(request))
      return null
    }
    const reply = new Promise<JsonRpcMessage>((resolve, reject) => {
      this.pending.set(request.id!, { resolve, reject })
    })
    this.ws.send(JSON.stringify(request))
    return reply
  }
}

/* ------------------------------------------------------------------ */
/* Demo server — runs in-process, behind the same transport interface  */
/*                                                                     */
/* Extended in v2 to exercise the newer client features offline:       */
/* tool annotations, outputSchema + structuredContent, resource        */
/* templates, nested/array/free-form schemas, and tools that call      */
/* back into the client (sampling, elicitation, roots).                */
/* ------------------------------------------------------------------ */

const DEMO_TOOLS: McpTool[] = [
  {
    name: 'echo',
    description: 'Echoes your message back.',
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: { message: { type: 'string', description: 'The message to echo back.' } },
      required: ['message'],
    },
  },
  {
    name: 'add',
    title: 'Add two numbers',
    description: 'Adds two numbers and returns the sum as structured content.',
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        a: { type: 'number', description: 'First number.' },
        b: { type: 'number', description: 'Second number.' },
      },
      required: ['a', 'b'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        a: { type: 'number' },
        b: { type: 'number' },
        sum: { type: 'number' },
      },
      required: ['a', 'b', 'sum'],
    },
  },
  {
    name: 'current_time',
    description: 'Returns the current date and time.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'uuid',
    description: 'Generates a random UUID (v4).',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'greet',
    description: 'Greets someone, in a style of your choosing.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Who to greet.' },
        style: {
          type: 'string',
          enum: ['formal', 'casual', 'excited'],
          description: 'Tone of the greeting.',
          default: 'casual',
        },
        shout: { type: 'boolean', description: 'SHOUT THE GREETING.', default: false },
      },
      required: ['name'],
    },
  },
  {
    name: 'create_issue',
    description: 'Creates an issue — nested reporter object, array of assignees, due date.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Issue title.' },
        reporter: {
          type: 'object',
          description: 'Who reported it.',
          properties: {
            name: { type: 'string', description: 'Reporter name.' },
            email: { type: 'string', description: 'Reporter email.' },
          },
          required: ['name'],
        },
        assignees: {
          type: 'array',
          description: 'People assigned to the issue.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              role: { type: 'string', enum: ['owner', 'reviewer', 'watcher'], default: 'reviewer' },
            },
            required: ['name'],
          },
        },
        dueDate: { type: 'string', format: 'date', description: 'Due date.' },
      },
      required: ['title', 'reporter'],
    },
  },
  {
    name: 'list_repositories',
    description:
      "Lists repositories. Filter by 'type', \"visibility\" or `affiliation`. (Free-form schema: the server declares no fixed parameters.)",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: { type: 'object', additionalProperties: true },
  },
  {
    name: 'save_note',
    description: 'Saves a note in the demo server memory. Returns its id.',
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        body: { type: 'string' },
      },
      required: ['title', 'body'],
    },
  },
  {
    name: 'delete_note',
    description: 'Permanently deletes a saved note by id.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Note id from save_note.' } },
      required: ['id'],
    },
  },
  {
    name: 'summarize_with_sampling',
    description:
      'Asks YOUR client to summarize text via sampling/createMessage — you write the model response in a dialog.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Text to summarize.' } },
      required: ['text'],
    },
  },
  {
    name: 'book_table',
    description:
      'Books a table, asking for details via elicitation/create — the server requests a form from your client.',
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_roots',
    description: 'Asks your client for its configured roots (roots/list).',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {} },
  },
]

const DEMO_RESOURCES: McpResource[] = [
  { uri: 'demo://hello', name: 'Hello file', description: 'A short hello from the demo server.', mimeType: 'text/plain' },
  { uri: 'demo://config', name: 'Server config', description: 'Demo server configuration as JSON.', mimeType: 'application/json' },
]

const DEMO_RESOURCE_TEMPLATES: McpResourceTemplate[] = [
  {
    uriTemplate: 'demo://notes/{id}',
    name: 'Note by id',
    description: 'Read a saved note (save one with the save_note tool first).',
    mimeType: 'text/plain',
  },
  {
    uriTemplate: 'demo://greeting/{name}',
    name: 'Greeting',
    description: 'A greeting addressed to {name}.',
    mimeType: 'text/plain',
  },
]

const DEMO_PROMPTS: McpPrompt[] = [
  {
    name: 'review-code',
    description: 'Ask for a code review of a snippet.',
    arguments: [
      { name: 'language', description: 'Programming language.', required: false },
      { name: 'focus', description: 'What to focus on.', required: false },
    ],
  },
  {
    name: 'summarize',
    description: 'Summarize a piece of text.',
    arguments: [
      { name: 'text', description: 'Text to summarize.', required: true },
      { name: 'maxSentences', description: 'Maximum sentences in the summary.', required: false },
    ],
  },
]

interface DemoContext {
  /** Call back into the client (sampling / elicitation / roots). */
  requestFromClient: (method: string, params: Record<string, unknown>) => Promise<unknown>
}

function demoTextResult(text: string, extra?: Record<string, unknown>): Record<string, unknown> {
  return { content: [{ type: 'text', text }], ...extra }
}

function rpcThrow(code: number, message: string): never {
  throw { code, message }
}

const demoNotes = new Map<string, { title: string; body: string }>([
  ['welcome', { title: 'Welcome', body: 'This note lives in the demo server. Delete it with delete_note, or read it via the demo://notes/{id} template.' }],
])

async function handleDemoRequest(req: JsonRpcMessage, ctx: DemoContext): Promise<unknown> {
  const method = req.method || ''
  const p = (req.params || {}) as Record<string, any>

  if (method === 'initialize') {
    return {
      protocolVersion: p.protocolVersion || '2025-06-18',
      capabilities: { tools: { listChanged: true }, resources: {}, prompts: {} },
      serverInfo: { name: 'Demo MCP Server', version: '2.0.0' },
      instructions:
        'Built-in demo server. Try add (structured output), create_issue (nested form), ' +
        'summarize_with_sampling and book_table (server calls back into your client), ' +
        'and the demo://notes/{id} resource template.',
    } satisfies InitializeResult
  }
  if (method.startsWith('notifications/')) return null
  if (method === 'tools/list') return { tools: DEMO_TOOLS }
  if (method === 'resources/list') return { resources: DEMO_RESOURCES }
  if (method === 'resources/templates/list') return { resourceTemplates: DEMO_RESOURCE_TEMPLATES }
  if (method === 'prompts/list') return { prompts: DEMO_PROMPTS }
  if (method === 'ping') return {}

  if (method === 'tools/call') {
    const name = p.name as string
    const args = (p.arguments || {}) as Record<string, any>
    switch (name) {
      case 'echo': {
        if (typeof args.message !== 'string') rpcThrow(-32602, 'Invalid params: "message" (string) is required.')
        return demoTextResult(`Echo: ${args.message}`)
      }
      case 'add': {
        if (typeof args.a !== 'number' || typeof args.b !== 'number') {
          rpcThrow(-32602, 'Invalid params: "a" and "b" (numbers) are required.')
        }
        const sum = args.a + args.b
        return demoTextResult(`${args.a} + ${args.b} = ${sum}`, {
          structuredContent: { a: args.a, b: args.b, sum },
        })
      }
      case 'current_time':
        return demoTextResult(`Current time: ${new Date().toISOString()}`)
      case 'uuid':
        return demoTextResult(`Generated UUID: ${uuid()}`)
      case 'greet': {
        if (typeof args.name !== 'string') rpcThrow(-32602, 'Invalid params: "name" (string) is required.')
        const style = args.style || 'casual'
        let text =
          style === 'formal'
            ? `Good day, ${args.name}. It is a pleasure to make your acquaintance.`
            : style === 'excited'
              ? `Hey ${args.name}!!! Great to see you!!!`
              : `Hey ${args.name}, how is it going?`
        if (args.shout) text = text.toUpperCase()
        return demoTextResult(text)
      }
      case 'create_issue': {
        const assignees = Array.isArray(args.assignees) ? args.assignees : []
        return demoTextResult(
          `Issue created: "${args.title}" reported by ${args.reporter?.name ?? '?'}` +
            (assignees.length
              ? `, assigned to ${assignees.map((a: any) => `${a.name} (${a.role || 'reviewer'})`).join(', ')}`
              : '') +
            (args.dueDate ? `, due ${args.dueDate}` : '') +
            '.',
          { structuredContent: { title: args.title, reporter: args.reporter, assignees, dueDate: args.dueDate ?? null } },
        )
      }
      case 'list_repositories': {
        const filters = Object.keys(args).length
          ? `Filters received: ${JSON.stringify(args)}`
          : 'No filters — listing all repositories.'
        return demoTextResult(`${filters}\n\n- parthdedaniya/mcp-inspector\n- modelcontextprotocol/typescript-sdk\n- modelcontextprotocol/servers`)
      }
      case 'save_note': {
        const id = `note-${demoNotes.size + 1}`
        demoNotes.set(id, { title: String(args.title), body: String(args.body) })
        return demoTextResult(`Saved note "${args.title}" with id ${id}. Read it via demo://notes/${id}.`)
      }
      case 'delete_note': {
        const existed = demoNotes.delete(String(args.id))
        return demoTextResult(existed ? `Deleted note ${args.id}.` : `No note with id ${args.id}.`)
      }
      case 'summarize_with_sampling': {
        const sampled = (await ctx.requestFromClient('sampling/createMessage', {
          messages: [
            {
              role: 'user',
              content: { type: 'text', text: `Summarize this in one sentence:\n\n${args.text}` },
            },
          ],
          systemPrompt: 'You are a concise summarizer.',
          modelPreferences: { hints: [{ name: 'claude-3-5-sonnet' }], intelligencePriority: 0.8, speedPriority: 0.5 },
          maxTokens: 200,
        })) as { content?: { type: string; text?: string }; model?: string; stopReason?: string }
        const summary = sampled?.content?.text || '(empty response)'
        return demoTextResult(
          `Summary (via sampling, model: ${sampled?.model || 'unknown'}, stop: ${sampled?.stopReason || 'endTurn'}):\n${summary}`,
        )
      }
      case 'book_table': {
        const elicited = (await ctx.requestFromClient('elicitation/create', {
          message: 'Please provide your booking details.',
          requestedSchema: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Name for the reservation.' },
              partySize: { type: 'integer', description: 'How many people?' },
              date: { type: 'string', format: 'date', description: 'Booking date.' },
              outdoor: { type: 'boolean', description: 'Outdoor seating?', default: false },
            },
            required: ['name', 'partySize', 'date'],
          },
        })) as { action?: string; content?: Record<string, unknown> }
        if (elicited?.action !== 'accept') {
          return demoTextResult(`Booking ${elicited?.action === 'decline' ? 'declined' : 'cancelled'} — no table reserved.`)
        }
        const c = elicited.content || {}
        return demoTextResult(
          `Table booked for ${c.name}: party of ${c.partySize} on ${c.date}${c.outdoor ? ' (outdoor)' : ''}.`,
        )
      }
      case 'list_roots': {
        const res = (await ctx.requestFromClient('roots/list', {})) as {
          roots?: { uri: string; name?: string }[]
        }
        const roots = res?.roots || []
        return demoTextResult(
          roots.length
            ? `Client roots:\n${roots.map((r) => `- ${r.uri}${r.name ? ` (${r.name})` : ''}`).join('\n')}`
            : 'The client reported no roots. Add some in Settings → Roots.',
        )
      }
      default:
        rpcThrow(-32602, `Unknown tool: ${name}`)
    }
  }

  if (method === 'resources/read') {
    const uri = String(p.uri || '')
    if (uri === 'demo://hello') {
      return { contents: [{ uri, mimeType: 'text/plain', text: 'Hello from the demo MCP server!\n\nThis resource was read over the MCP protocol.' }] }
    }
    if (uri === 'demo://config') {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ server: 'demo', version: '2.0.0', features: ['tools', 'resources', 'prompts', 'sampling', 'elicitation'] }, null, 2),
          },
        ],
      }
    }
    const noteMatch = uri.match(/^demo:\/\/notes\/(.+)$/)
    if (noteMatch) {
      const note = demoNotes.get(decodeURIComponent(noteMatch[1]))
      if (!note) rpcThrow(-32602, `Unknown note: ${noteMatch[1]}`)
      return { contents: [{ uri, mimeType: 'text/plain', text: `${note!.title}\n\n${note!.body}` }] }
    }
    const greetMatch = uri.match(/^demo:\/\/greeting\/(.+)$/)
    if (greetMatch) {
      return { contents: [{ uri, mimeType: 'text/plain', text: `Hello, ${decodeURIComponent(greetMatch[1])}!` }] }
    }
    rpcThrow(-32602, `Unknown resource: ${uri}`)
  }

  if (method === 'prompts/get') {
    const a = (p.arguments || {}) as Record<string, string>
    if (p.name === 'review-code') {
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Please review this ${a.language || 'your language'} code, focusing on ${a.focus || 'general quality'}. Point out bugs, suggest improvements, and explain your reasoning.`,
            },
          },
        ],
      }
    }
    if (p.name === 'summarize') {
      return {
        messages: [
          {
            role: 'user',
            content: { type: 'text', text: `Summarize the following text in at most ${a.maxSentences || 3} sentences:\n\n${a.text || ''}` },
          },
        ],
      }
    }
    rpcThrow(-32602, `Unknown prompt: ${p.name}`)
  }

  rpcThrow(-32601, `Method not found: ${method}`)
}

export class DemoTransport implements Transport {
  onNotification: ((msg: JsonRpcMessage) => void) | null = null
  onServerRequest: ServerRequestHandler | null = null
  private readonly delayMs: number

  constructor(opts: { delayMs?: number } = {}) {
    this.delayMs = opts.delayMs ?? 40
  }

  getSessionId(): string {
    return 'demo-session-1'
  }

  close(): void {}

  async send(request: JsonRpcMessage): Promise<JsonRpcMessage | null> {
    await new Promise((r) => setTimeout(r, this.delayMs))
    const ctx: DemoContext = {
      requestFromClient: async (method, params) => {
        // Route through the same answerServerRequest path real transports
        // use, so the app's handler sees an identical shape.
        const response = await answerServerRequest(
          { jsonrpc: '2.0', id: `demo-${uuid()}`, method, params },
          this.onServerRequest,
        )
        if (!response) throw { code: -32603, message: 'No response from client' }
        if (response.error) throw response.error
        return response.result
      },
    }
    if (request.id === undefined) {
      try {
        await handleDemoRequest(request, ctx)
      } catch {
        /* notifications: ignore */
      }
      return null
    }
    try {
      const result = await handleDemoRequest(request, ctx)
      return { jsonrpc: '2.0', id: request.id, result }
    } catch (e) {
      const err = e as { code?: number; message?: string }
      return {
        jsonrpc: '2.0',
        id: request.id,
        error: { code: err?.code ?? -32603, message: err?.message || 'Internal error' },
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* OAuth 2.0 for MCP servers (RFC 9728 + RFC 8414 + RFC 7591 + PKCE) */
/* ------------------------------------------------------------------ */

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function memStore(): StorageLike {
  const data = new Map<string, string>()
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
    removeItem: (k) => void data.delete(k),
  }
}

function storeGet(store: StorageLike, key: string): string | null {
  try {
    return store.getItem(key)
  } catch {
    return null
  }
}
function storeSet(store: StorageLike, key: string, value: string): void {
  try {
    store.setItem(key, value)
  } catch {
    /* ignore */
  }
}
function storeRemove(store: StorageLike, key: string): void {
  try {
    store.removeItem(key)
  } catch {
    /* ignore */
  }
}
function storeJson<T>(store: StorageLike, key: string, fallback: T): T {
  try {
    return JSON.parse(storeGet(store, key) || 'null') ?? fallback
  } catch {
    return fallback
  }
}

export interface StoredToken {
  access_token: string
  refresh_token: string | null
  token_type: string
  expires_at: number | null
  client_id: string | null
  token_endpoint: string | null
}

interface PendingFlow {
  state: string
  verifier: string
  serverUrl: string
  proxyUrl: string
  clientId: string
  tokenEndpoint: string
  redirectUri: string
}

export interface McpOAuthOptions {
  fetchFn?: typeof fetch
  storage?: StorageLike
  sessionStorage?: StorageLike
  redirectUri?: string
  onRedirect?: (url: string) => void
  /**
   * Extension only: run the authorize page in Chrome's auth window
   * (chrome.identity.launchWebAuthFlow) and resolve with the final
   * redirect URL. When set, sign-in completes inline — no page
   * redirect — and startSignIn resolves with completed: true.
   * Rejecting means the user cancelled.
   */
  launchAuthFlow?: (authorizeUrl: string) => Promise<string>
  /**
   * Extension only: ensure host permission for a URL's origin before
   * fetching it directly (discovery / registration / token endpoints
   * may live on a different origin than the MCP server). Resolving
   * false aborts the fetch with a clear error.
   */
  ensureOriginPermission?: (url: string) => Promise<boolean>
}

/**
 * Full authorization-code flow with PKCE for an MCP server that answers
 * 401 + WWW-Authenticate: Bearer. Tokens are stored per server URL;
 * registered client_ids per authorization server; the pending flow
 * (state, verifier) lives in sessionStorage across the redirect.
 */
export class McpOAuth {
  private readonly tokensKey = 'mcp-inspector-oauth-tokens'
  private readonly clientsKey = 'mcp-inspector-oauth-clients'
  private readonly pendingKey = 'mcp-inspector-oauth-pending'
  private readonly storage: StorageLike
  private readonly sessionStore: StorageLike
  private readonly redirectUri: string
  private readonly onRedirect: ((url: string) => void) | null
  private readonly launchAuthFlow: ((authorizeUrl: string) => Promise<string>) | null
  private readonly ensureOriginPermission: ((url: string) => Promise<boolean>) | null
  private readonly fetchFn: typeof fetch | null

  constructor(opts: McpOAuthOptions = {}) {
    // fetchFn resolves lazily so constructing never throws without fetch.
    this.fetchFn = opts.fetchFn || null
    this.storage = opts.storage || memStore()
    this.sessionStore = opts.sessionStorage || memStore()
    this.redirectUri = opts.redirectUri || ''
    this.onRedirect = opts.onRedirect || null
    this.launchAuthFlow = opts.launchAuthFlow || null
    this.ensureOriginPermission = opts.ensureOriginPermission || null
  }

  private getFetch(): typeof fetch {
    return this.fetchFn || defaultFetch()
  }

  private async fetchUrl(url: string, proxyUrl: string, init?: RequestInit): Promise<Response> {
    if (!proxyUrl && this.ensureOriginPermission) {
      const granted = await this.ensureOriginPermission(url)
      if (!granted) {
        let origin = url
        try {
          origin = new URL(url).origin
        } catch {
          /* keep raw url */
        }
        throw new McpError(
          `Permission to connect to ${origin} was declined, so sign-in cannot continue. ` +
            'Tap Connect and allow access to that site, or paste an access token instead.',
          'PROTOCOL',
        )
      }
    }
    return this.getFetch()(proxyUrl ? buildProxyUrl(proxyUrl, url) : url, init)
  }

  private async fetchJson<T>(url: string, proxyUrl: string): Promise<T> {
    const res = await this.fetchUrl(url, proxyUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) {
      const err = new McpError(`HTTP ${res.status} fetching ${url}`, 'HTTP')
      err.status = res.status
      throw err
    }
    return (await res.json()) as T
  }

  private async postForm(
    url: string,
    proxyUrl: string,
    params: Record<string, string>,
  ): Promise<Record<string, any>> {
    const body = new URLSearchParams(params)
    const res = await this.fetchUrl(url, proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const err = new McpError(`HTTP ${res.status} ${text.slice(0, 200)}`.trim(), 'HTTP')
      err.status = res.status
      throw err
    }
    return (await res.json()) as Record<string, any>
  }

  discover(serverUrl: string, proxyUrl: string): Promise<{ authorization_servers?: string[] }> {
    return this.fetchJson(protectedResourceMetadataUrl(serverUrl), proxyUrl)
  }

  getAuthServerMetadata(issuerUrl: string, proxyUrl: string): Promise<AuthServerMetadata> {
    return this.fetchJson(authServerMetadataUrl(issuerUrl), proxyUrl)
  }

  /** Dynamic client registration (RFC 7591, public client). Cached per
   *  issuer + redirect URI (web and extension register separately). */
  async registerClient(asMeta: AuthServerMetadata, proxyUrl: string): Promise<string> {
    const issuer = asMeta.issuer || asMeta.authorization_endpoint
    const clients = storeJson<Record<string, { client_id: string; redirect_uri?: string }>>(
      this.storage,
      this.clientsKey,
      {},
    )
    if (clients[issuer]?.client_id && clients[issuer].redirect_uri === this.redirectUri) {
      return clients[issuer].client_id
    }
    const res = await this.fetchUrl(asMeta.registration_endpoint!, proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_name: APP_NAME,
        redirect_uris: [this.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    })
    if (!res.ok) {
      const err = new McpError(`Client registration failed: HTTP ${res.status}`, 'HTTP')
      err.status = res.status
      throw err
    }
    const data = (await res.json()) as { client_id?: string }
    if (!data.client_id) throw new McpError('Registration gave no client_id', 'PROTOCOL')
    clients[issuer] = { client_id: data.client_id, redirect_uri: this.redirectUri }
    storeSet(this.storage, this.clientsKey, JSON.stringify(clients))
    return data.client_id
  }

  /**
   * discover → metadata → register → PKCE → login page.
   * Web: redirects the page (completed: false; handleCallback finishes
   * the flow after the authorization server redirects back).
   * Extension: launchAuthFlow runs the login in Chrome's auth window
   * and the code is exchanged inline (completed: true, token stored).
   */
  async startSignIn(
    serverUrl: string,
    proxyUrl: string,
  ): Promise<{ authorizeUrl: string; completed: boolean }> {
    const prm = await this.discover(serverUrl, proxyUrl)
    const asUrl = prm?.authorization_servers?.[0]
    if (!asUrl) throw new McpError('Server needs sign-in but named no authorization server', 'PROTOCOL')
    const asMeta = await this.getAuthServerMetadata(asUrl, proxyUrl)
    if (!asMeta.authorization_endpoint || !asMeta.token_endpoint || !asMeta.registration_endpoint) {
      throw new McpError('Authorization server metadata is incomplete', 'PROTOCOL')
    }
    const clientId = await this.registerClient(asMeta, proxyUrl)
    const pkce = await createPkcePair()
    const state = randomTokenString(32)
    const authorizeUrl = buildAuthorizeUrl(asMeta, {
      clientId,
      redirectUri: this.redirectUri,
      challenge: pkce.challenge,
      resource: serverUrl,
      state,
    })
    const pending: PendingFlow = {
      state,
      verifier: pkce.verifier,
      serverUrl,
      proxyUrl: proxyUrl || '',
      clientId,
      tokenEndpoint: asMeta.token_endpoint,
      redirectUri: this.redirectUri,
    }
    storeSet(this.sessionStore, this.pendingKey, JSON.stringify(pending))
    if (this.launchAuthFlow) {
      let responseUrl: string
      try {
        responseUrl = await this.launchAuthFlow(authorizeUrl)
      } catch {
        storeRemove(this.sessionStore, this.pendingKey)
        throw new McpError('Sign-in was cancelled.', 'AUTH_CANCELLED')
      }
      const params = new URL(responseUrl).searchParams
      const code = params.get('code')
      if (!code || params.get('state') !== state) {
        storeRemove(this.sessionStore, this.pendingKey)
        const oauthError = params.get('error_description') || params.get('error')
        throw new McpError(
          oauthError ? `Sign-in failed: ${oauthError}` : 'Sign-in returned no authorization code.',
          'PROTOCOL',
        )
      }
      await this.exchangeCode(pending, code)
      storeRemove(this.sessionStore, this.pendingKey)
      return { authorizeUrl, completed: true }
    }
    this.onRedirect?.(authorizeUrl)
    return { authorizeUrl, completed: false }
  }

  /** Exchange an authorization code for tokens and store them. */
  private async exchangeCode(pending: PendingFlow, code: string): Promise<string> {
    const tok = await this.postForm(pending.tokenEndpoint, pending.proxyUrl, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
      client_id: pending.clientId,
    })
    if (!tok.access_token) throw new McpError('Token exchange gave no access_token', 'PROTOCOL')
    this.saveToken(pending.serverUrl, tok, {
      clientId: pending.clientId,
      tokenEndpoint: pending.tokenEndpoint,
    })
    return tok.access_token as string
  }

  /**
   * After the authorization server redirects back with ?code&state,
   * exchange the code, store tokens, strip the query params, and return
   * where to reconnect. Null when this is not our callback.
   */
  async handleCallback(
    search: string,
  ): Promise<{ serverUrl: string; proxyUrl: string; accessToken: string } | null> {
    let params: URLSearchParams
    try {
      params = new URLSearchParams(search || '')
    } catch {
      return null
    }
    const code = params.get('code')
    const state = params.get('state')
    if (!code || !state) return null
    const pending = storeJson<PendingFlow | null>(this.sessionStore, this.pendingKey, null)
    if (!pending || pending.state !== state) return null
    const accessToken = await this.exchangeCode(pending, code)
    storeRemove(this.sessionStore, this.pendingKey)
    if (typeof history !== 'undefined' && history.replaceState) {
      try {
        history.replaceState(null, '', pending.redirectUri)
      } catch {
        /* ignore */
      }
    }
    return { serverUrl: pending.serverUrl, proxyUrl: pending.proxyUrl, accessToken }
  }

  async refreshAccessToken(serverUrl: string, proxyUrl: string): Promise<string> {
    const stored = this.getStoredToken(serverUrl)
    if (!stored?.refresh_token) throw new McpError('No refresh token stored for this server', 'PROTOCOL')
    if (!stored.token_endpoint || !stored.client_id) {
      throw new McpError('Stored token has no endpoint to refresh against', 'PROTOCOL')
    }
    const tok = await this.postForm(stored.token_endpoint, proxyUrl || '', {
      grant_type: 'refresh_token',
      refresh_token: stored.refresh_token,
      client_id: stored.client_id,
    })
    if (!tok.access_token) throw new McpError('Refresh gave no access_token', 'PROTOCOL')
    this.saveToken(serverUrl, tok, {
      clientId: stored.client_id,
      tokenEndpoint: stored.token_endpoint,
      keepRefreshToken: stored.refresh_token,
    })
    return tok.access_token
  }

  private saveToken(
    serverUrl: string,
    tok: Record<string, any>,
    extra: { clientId?: string; tokenEndpoint?: string; keepRefreshToken?: string },
  ): void {
    const tokens = storeJson<Record<string, StoredToken>>(this.storage, this.tokensKey, {})
    tokens[serverUrl] = {
      access_token: tok.access_token,
      refresh_token: tok.refresh_token || extra.keepRefreshToken || null,
      token_type: tok.token_type || 'Bearer',
      expires_at: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
      client_id: extra.clientId || null,
      token_endpoint: extra.tokenEndpoint || null,
    }
    storeSet(this.storage, this.tokensKey, JSON.stringify(tokens))
  }

  getStoredToken(serverUrl: string): StoredToken | null {
    return storeJson<Record<string, StoredToken>>(this.storage, this.tokensKey, {})[serverUrl] || null
  }

  getAccessToken(serverUrl: string): string | null {
    return this.getStoredToken(serverUrl)?.access_token || null
  }

  isTokenExpired(serverUrl: string): boolean {
    const t = this.getStoredToken(serverUrl)
    if (!t?.expires_at) return false
    return Date.now() >= t.expires_at - 30000 // 30s clock skew
  }

  clearTokens(serverUrl: string): void {
    const tokens = storeJson<Record<string, StoredToken>>(this.storage, this.tokensKey, {})
    delete tokens[serverUrl]
    storeSet(this.storage, this.tokensKey, JSON.stringify(tokens))
  }

  signOut(serverUrl: string): void {
    this.clearTokens(serverUrl)
    storeRemove(this.sessionStore, this.pendingKey)
  }
}

/* ------------------------------------------------------------------ */
/* McpClient                                                           */
/* ------------------------------------------------------------------ */

export interface AuthHandler {
  /**
   * Called on a 401. Return 'retry' (token refreshed), 'signin' (OAuth
   * redirect starting), or 'fail' (surface the original 401).
   */
  handleUnauthorized: (err: McpError) => Promise<'retry' | 'signin' | 'fail'>
}

export interface McpClientOptions {
  timeoutMs?: number
  onLog?: (entry: LogEntry) => void
  authHandler?: AuthHandler | null
  /** Called once before a transient NETWORK/TIMEOUT retry. */
  onRetry?: (err: McpError) => void
  onNotification?: (msg: JsonRpcMessage) => void
  onServerRequest?: ServerRequestHandler
  /** Roots returned for roots/list. Read fresh on every request. */
  getRoots?: () => { uri: string; name?: string }[]
}

/** Client capabilities declared in initialize — kept in one place so the
 *  capability inspector can show exactly what was sent. */
export const CLIENT_CAPABILITIES = {
  sampling: {},
  elicitation: {},
  roots: { listChanged: false },
} as const

export class McpClient {
  connected = false
  serverInfo: ServerInfo | null = null
  protocolVersion: string | null = null
  capabilities: Record<string, unknown> | null = null
  instructions: string | undefined
  sessionId: string | null = null
  tools: McpTool[] = []
  resources: McpResource[] = []
  resourceTemplates: McpResourceTemplate[] = []
  prompts: McpPrompt[] = []

  private transport: Transport | null = null
  private nextId = 1
  private authRedirectStarted = false
  private readonly timeoutMs: number
  private readonly opts: McpClientOptions

  constructor(opts: McpClientOptions = {}) {
    this.opts = opts
    this.timeoutMs = opts.timeoutMs || 30000
  }

  private log(dir: LogDirection, method: string, payload: unknown): void {
    try {
      this.opts.onLog?.({ ts: nowIso(), dir, method, payload })
    } catch {
      /* ignore listener errors */
    }
  }

  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout>
    const timeoutP = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = new McpError(`Request timed out after ${ms}ms`, 'TIMEOUT')
        err.timeoutMs = ms
        reject(err)
      }, ms)
    })
    return Promise.race([promise, timeoutP]).then(
      (v) => {
        clearTimeout(timer)
        return v
      },
      (e) => {
        clearTimeout(timer)
        throw e
      },
    )
  }

  /**
   * Low-level JSON-RPC request. Returns the `result` (null for a 202).
   * One transient retry on NETWORK/TIMEOUT (a sleeping free-hosted proxy
   * takes ~a minute to wake); a 401 goes to the authHandler instead.
   */
  async request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    opts: { timeoutMs?: number; retryDelayMs?: number } = {},
  ): Promise<T> {
    if (!this.transport) throw new McpError('Not connected', 'PROTOCOL')
    const id = this.nextId++
    const req: JsonRpcMessage = { jsonrpc: '2.0', id, method }
    if (params !== undefined) req.params = params
    this.log('out', method, req)

    let retriedTransient = false
    const attempt = async (): Promise<T> => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
      const sendP = this.transport!.send(req, controller?.signal ?? null)
      // Sampling/elicitation can legitimately wait on the user, but the
      // transport-level timeout still applies to the whole exchange;
      // callers pass a longer timeoutMs for tool calls.
      const timed = this.withTimeout(sendP, opts.timeoutMs ?? this.timeoutMs)
      if (controller) {
        timed.then(
          () => {},
          () => {
            try {
              controller.abort()
            } catch {
              /* ignore */
            }
          },
        )
      }
      try {
        const resp = await timed
        if (resp === null || resp === undefined) return null as T
        this.log('in', method, resp)
        if (resp.error) {
          throw new McpError(
            `Server error (${resp.error.code}): ${resp.error.message}`,
            'RPC',
            resp.error,
          )
        }
        return (resp.result !== undefined ? resp.result : resp) as T
      } catch (e) {
        if (
          !this.authRedirectStarted &&
          !retriedTransient &&
          isMcpError(e) &&
          (e.code === 'NETWORK' || e.code === 'TIMEOUT')
        ) {
          retriedTransient = true
          try {
            this.opts.onRetry?.(e)
          } catch {
            /* ignore */
          }
          await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 2000))
          return attempt()
        }
        throw e
      }
    }

    try {
      return await attempt()
    } catch (e) {
      if (!this.opts.authHandler || !(isMcpError(e) && e.code === 'HTTP' && e.status === 401)) {
        throw e
      }
      if (this.authRedirectStarted) {
        throw new McpError('Signing you in via the server’s login…', 'AUTH_REDIRECT')
      }
      const action = await this.opts.authHandler.handleUnauthorized(e)
      if (action === 'retry') return attempt()
      if (action === 'signin') {
        this.authRedirectStarted = true
        throw new McpError('Signing you in via the server’s login…', 'AUTH_REDIRECT')
      }
      throw e
    }
  }

  /** Fire-and-forget notification (no id, no response expected). */
  async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    if (!this.transport) return
    const req: JsonRpcMessage = { jsonrpc: '2.0', method }
    if (params !== undefined) req.params = params
    this.log('out', method, req)
    try {
      await this.transport.send(req)
    } catch {
      /* notifications never fail the flow */
    }
  }

  /** Server-initiated requests: roots + ping answered here, the rest
   *  (sampling, elicitation) go to the app's handler. */
  private handleServerRequest: ServerRequestHandler = async (method, params) => {
    this.log('in', method, { jsonrpc: '2.0', method, params })
    let result: unknown
    if (method === 'roots/list') {
      result = { roots: this.opts.getRoots?.() ?? [] }
    } else if (method === 'ping') {
      result = {}
    } else if (this.opts.onServerRequest) {
      result = await this.opts.onServerRequest(method, params)
    } else {
      throw { code: -32601, message: `Method not found: ${method}` }
    }
    this.log('out', method, { jsonrpc: '2.0', result })
    return result
  }

  async connect(transport: Transport): Promise<ConnectInfo> {
    this.transport = transport
    this.connected = false
    this.authRedirectStarted = false
    if (this.opts.onNotification) transport.onNotification = this.opts.onNotification
    transport.onServerRequest = this.handleServerRequest

    let initResult: InitializeResult | null = null
    let usedVersion: string = PROTOCOL_VERSIONS[0]
    let lastErr: unknown = null
    for (const ver of PROTOCOL_VERSIONS) {
      try {
        initResult = await this.request<InitializeResult>('initialize', {
          protocolVersion: ver,
          capabilities: CLIENT_CAPABILITIES,
          clientInfo: { name: APP_NAME, version: APP_VERSION },
        })
        usedVersion = ver
        break
      } catch (e) {
        lastErr = e
        if (isMcpError(e) && e.code === 'AUTH_REDIRECT') throw e
        // Try the next protocol version on any other initialize failure.
      }
    }
    if (!initResult) throw lastErr ?? new McpError('Initialize failed', 'PROTOCOL')

    this.protocolVersion = initResult.protocolVersion || usedVersion
    this.capabilities = initResult.capabilities || {}
    this.serverInfo = initResult.serverInfo || { name: 'Unknown server' }
    this.instructions = initResult.instructions
    this.sessionId = transport.getSessionId()

    await this.notify('notifications/initialized')

    // Capability discovery: each list is best-effort — a server that does
    // not implement one returns "Method not found"; treat as empty.
    const listOrEmpty = async <T,>(method: string, key: string): Promise<T[]> => {
      try {
        const res = await this.request<Record<string, T[]>>(method, {})
        return res?.[key] || []
      } catch {
        return []
      }
    }
    const [tools, resources, resourceTemplates, prompts] = await Promise.all([
      listOrEmpty<McpTool>('tools/list', 'tools'),
      listOrEmpty<McpResource>('resources/list', 'resources'),
      listOrEmpty<McpResourceTemplate>('resources/templates/list', 'resourceTemplates'),
      listOrEmpty<McpPrompt>('prompts/list', 'prompts'),
    ])
    this.tools = tools
    this.resources = resources
    this.resourceTemplates = resourceTemplates
    this.prompts = prompts
    this.connected = true
    return {
      serverInfo: this.serverInfo,
      protocolVersion: this.protocolVersion,
      capabilities: this.capabilities,
      instructions: this.instructions,
      sessionId: this.sessionId,
      tools,
      resources,
      resourceTemplates,
      prompts,
    }
  }

  /** Re-fetch the four capability lists from the connected server. */
  async refreshLists(): Promise<Pick<ConnectInfo, 'tools' | 'resources' | 'resourceTemplates' | 'prompts'>> {
    const listOrEmpty = async <T,>(method: string, key: string): Promise<T[]> => {
      try {
        const res = await this.request<Record<string, T[]>>(method, {})
        return res?.[key] || []
      } catch {
        return []
      }
    }
    const [tools, resources, resourceTemplates, prompts] = await Promise.all([
      listOrEmpty<McpTool>('tools/list', 'tools'),
      listOrEmpty<McpResource>('resources/list', 'resources'),
      listOrEmpty<McpResourceTemplate>('resources/templates/list', 'resourceTemplates'),
      listOrEmpty<McpPrompt>('prompts/list', 'prompts'),
    ])
    this.tools = tools
    this.resources = resources
    this.resourceTemplates = resourceTemplates
    this.prompts = prompts
    return { tools, resources, resourceTemplates, prompts }
  }

  disconnect(): void {
    try {
      this.transport?.close()
    } catch {
      /* ignore */
    }
    this.transport = null
    this.connected = false
    this.authRedirectStarted = false
    this.serverInfo = null
    this.tools = []
    this.resources = []
    this.resourceTemplates = []
    this.prompts = []
  }

  callTool(name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
    // Tool calls may wait on sampling/elicitation dialogs — give them
    // five minutes before the transport timeout bites.
    return this.request('tools/call', { name, arguments: args || {} }, { timeoutMs: 300000 })
  }

  readResource(uri: string): Promise<Record<string, any>> {
    return this.request('resources/read', { uri })
  }

  getPrompt(name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
    return this.request('prompts/get', { name, arguments: args || {} })
  }

  ping(): Promise<unknown> {
    return this.request('ping')
  }
}

/**
 * Friendly one-line explanation for a transport failure. Every message
 * names the exact problem and the exact fix in the app. `viaProxy`: the
 * failed request went through the Proxy URL, so NETWORK means the proxy
 * could not be reached — the server was never contacted.
 */
export function explainError(e: unknown, viaProxy: boolean): string {
  if (!e) return 'Unknown error'
  if (!isMcpError(e)) return e instanceof Error ? e.message : String(e)
  switch (e.code) {
    case 'AUTH_REDIRECT':
      return 'Signing you in via the server’s login…'
    case 'NETWORK':
      return viaProxy
        ? 'Could not reach the proxy — it may be waking up (free hosting sleeps when idle). Wait a few seconds and tap Connect again.'
        : 'This server blocked the browser request — check the Proxy URL below.'
    case 'TIMEOUT': {
      const secs = e.timeoutMs ? Math.round(e.timeoutMs / 1000) : 30
      return `Request timed out after ${secs}s — the server may be slow or unreachable.`
    }
    case 'HTTP':
      if (e.status === 401) {
        return 'This server needs a Bearer token — paste one in Access token, or tap Connect to sign in.'
      }
      return `Server returned an HTTP error: ${e.message}${e.detail ? ` — ${e.detail}` : ''}`
    case 'STDIO_DISABLED':
      return 'This proxy has stdio disabled. Self-host the proxy locally with ALLOW_STDIO=1 to run local stdio servers (see the stdio panel).'
    case 'STDIO_SPAWN':
      return `The proxy could not start that command: ${e.message}`
    case 'RPC':
      return e.message
    default:
      return e.message || String(e)
  }
}
