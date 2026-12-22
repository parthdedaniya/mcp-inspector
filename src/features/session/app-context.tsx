/* ============================================================================
 * AppProvider — the application's state and actions.
 *
 * - Sessions: useReducer store (one tab per server) + a ref map of live
 *   McpClient instances. Switching tabs preserves each session.
 * - Persisted collections (history, saved calls, bookmarks, recents,
 *   environments, custom headers, roots) via useLocalStorageState with
 *   v1-compatible keys.
 * - Server-initiated requests (sampling / elicitation) queue into
 *   dialogs; the promise returned to the transport resolves when the
 *   user answers.
 * ========================================================================== */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { toast } from 'sonner'
import {
  DEFAULT_PROXY_URL,
  DemoTransport,
  McpClient,
  McpError,
  McpOAuth,
  SseTransport,
  StdioTransport,
  StreamableHttpTransport,
  buildProxyUrl,
  explainError,
  type ConnectInfo,
  type LogEntry,
  type Transport,
} from '@/lib/mcp-client'
import {
  KEYS,
  MAX_HISTORY,
  MAX_RECENTS,
  exportDataObject,
  importDataObject,
  loadBookmarks,
  loadHistory,
  loadJson,
  loadLastServer,
  loadListsCache,
  loadPersistedLog,
  loadRecents,
  loadSavedCalls,
  loadStored,
  persistLog,
  saveJson,
  saveListsCache,
  saveStored,
  scrubForStorage,
  substituteVars,
  substituteVarsDeep,
  type Assertion,
  type Bookmark,
  type Environment,
  type HeaderRow,
  type HistoryEntry,
  type RecentServer,
  type RootEntry,
  type SavedCall,
} from '@/lib/storage'
import { hostOf, toolResultSummary, type CallExportContext } from '@/lib/format'
import {
  WEB_APP_URL,
  ensureHostPermission,
  extensionRedirectUri,
  hasHostPermission,
  isExtension,
  launchAuthFlow,
} from '@/extension/runtime'
import { useLocalStorageState } from '@/hooks/use-local-storage'
import {
  activeSession,
  blankSession,
  sessionsReducer,
  type ConnectForm,
  type SessionState,
  type SessionsState,
  type TransportKind,
  type WorkspaceTab,
} from './session-state'

/* ------------------------------------------------------------------ */
/* Pending server requests (sampling / elicitation dialogs)            */
/* ------------------------------------------------------------------ */

export interface PendingServerRequest {
  id: string
  sessionId: string
  method: 'sampling/createMessage' | 'elicitation/create'
  params: Record<string, unknown>
  resolve: (result: unknown) => void
  reject: (err: { code: number; message: string }) => void
}

export interface LastCall extends CallExportContext {
  durationMs: number
  proxyUrl: string
}

interface AppContextValue {
  sessions: SessionState[]
  activeId: string
  active: SessionState
  addSession: (form?: Partial<ConnectForm>) => string
  closeSession: (id: string) => void
  activateSession: (id: string) => void
  patchSession: (id: string, patch: Partial<SessionState>) => void
  patchForm: (id: string, patch: Partial<ConnectForm>) => void
  setActiveTab: (tab: WorkspaceTab) => void

  connect: (id: string, overrides?: Partial<ConnectForm>) => Promise<void>
  disconnect: (id: string) => void
  refreshLists: (id: string) => Promise<void>
  ping: (id: string) => Promise<void>
  callTool: (
    id: string,
    tool: string,
    args: Record<string, unknown>,
  ) => Promise<{ result: Record<string, any>; durationMs: number }>
  readResource: (id: string, uri: string) => Promise<Record<string, any>>
  getPrompt: (id: string, name: string, args: Record<string, unknown>) => Promise<Record<string, any>>
  rawRequest: (id: string, method: string, params: Record<string, unknown>) => Promise<unknown>
  clientFor: (id: string) => McpClient | null
  lastCallFor: (id: string) => LastCall | null
  clearLog: (id: string) => void

  oauth: McpOAuth
  signOut: (id: string) => void
  refreshToken: (id: string) => Promise<void>
  bookmarkCurrent: (id: string, name: string) => void
  shareLinkFor: (id: string) => string

  history: HistoryEntry[]
  clearHistory: () => void
  deleteHistoryEntry: (entryId: string) => void
  loadLastArgs: (serverUrl: string, tool: string) => Record<string, unknown> | null

  savedCalls: SavedCall[]
  saveCall: (entry: Omit<SavedCall, 'id' | 'ts'>) => void
  deleteSavedCall: (entryId: string) => void
  updateSavedCallAssertions: (entryId: string, assertions: Assertion[]) => void
  importSavedCalls: (list: unknown) => number

  bookmarks: Bookmark[]
  deleteBookmark: (entryId: string) => void
  recents: RecentServer[]

  environments: Environment[]
  activeEnvironment: Environment | null
  setActiveEnvironmentId: (id: string) => void
  saveEnvironment: (env: Environment) => void
  deleteEnvironment: (id: string) => void
  envVars: Record<string, string>

  customHeaders: Record<string, HeaderRow[]>
  setCustomHeaders: (serverUrl: string, rows: HeaderRow[]) => void

  roots: RootEntry[]
  setRoots: (roots: RootEntry[]) => void

  exportAll: () => ReturnType<typeof exportDataObject>
  importAll: (data: unknown) => ReturnType<typeof importDataObject>

  pendingRequest: PendingServerRequest | null
  answerPendingRequest: (result: unknown) => void
  rejectPendingRequest: (message: string) => void

  paletteOpen: boolean
  setPaletteOpen: (open: boolean) => void
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
  capabilitiesSessionId: string | null
  setCapabilitiesSessionId: (id: string | null) => void
  destructiveSkip: Set<string>
  skipDestructiveConfirm: (key: string) => void
  toolLoadRequest: ToolLoadRequest | null
  requestToolLoad: (req: Omit<ToolLoadRequest, 'nonce'>) => void
}

export interface ToolLoadRequest {
  sessionId: string
  tool: string
  args: Record<string, unknown>
  rerun: boolean
  nonce: number
}

const AppContext = createContext<AppContextValue | null>(null)

function initialSessionsState(): SessionsState {
  const session = blankSession({
    // Extension connects directly (host permission, no CORS) — no proxy.
    proxyUrl: isExtension ? '' : loadStored(KEYS.proxyUrl) || DEFAULT_PROXY_URL,
    token: loadStored(KEYS.accessToken),
  })
  session.log = loadPersistedLog()
  return { sessions: [session], activeId: session.id }
}

/** Split a shell-ish args string, honouring single/double quotes. */
export function parseArgsString(input: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(input)) !== null) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

/** Parse KEY=value lines into an env record. */
export function parseEnvLines(input: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of input.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq > 0) env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim()
  }
  return env
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(sessionsReducer, undefined, initialSessionsState)
  const clientsRef = useRef(new Map<string, McpClient>())
  const lastCallsRef = useRef(new Map<string, LastCall>())
  const sessionsRef = useRef(state)
  sessionsRef.current = state

  const [history, setHistory] = useLocalStorageState<HistoryEntry[]>(KEYS.history, [])
  const [savedCalls, setSavedCalls] = useLocalStorageState<SavedCall[]>(KEYS.savedCalls, [])
  const [bookmarks, setBookmarks] = useLocalStorageState<Bookmark[]>(KEYS.bookmarks, [])
  const [recents, setRecents] = useLocalStorageState<RecentServer[]>(KEYS.recents, [])
  const [environments, setEnvironments] = useLocalStorageState<Environment[]>(KEYS.environments, [])
  const [activeEnvId, setActiveEnvId] = useLocalStorageState<string>(KEYS.activeEnvironment, '')
  const [customHeaders, setCustomHeadersState] =
    useLocalStorageState<Record<string, HeaderRow[]>>(KEYS.customHeaders, {})
  const [roots, setRootsState] = useLocalStorageState<RootEntry[]>(KEYS.roots, [])

  const [pendingQueue, setPendingQueue] = useState<PendingServerRequest[]>([])
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [capabilitiesSessionId, setCapabilitiesSessionId] = useState<string | null>(null)
  const [destructiveSkip, setDestructiveSkip] = useState<Set<string>>(new Set())
  const [toolLoadRequest, setToolLoadRequest] = useState<ToolLoadRequest | null>(null)

  const rootsRef = useRef(roots)
  rootsRef.current = roots
  const customHeadersRef = useRef(customHeaders)
  customHeadersRef.current = customHeaders

  const activeEnvironment = useMemo(
    () => environments.find((e) => e.id === activeEnvId) ?? null,
    [environments, activeEnvId],
  )
  const envVars = useMemo(() => activeEnvironment?.vars ?? {}, [activeEnvironment])
  const envVarsRef = useRef(envVars)
  envVarsRef.current = envVars

  const oauth = useMemo(
    () =>
      isExtension
        ? new McpOAuth({
            storage: localStorage,
            sessionStorage: sessionStorage,
            // https://<extension-id>.chromiumapp.org/ — registered as-is
            // via dynamic client registration.
            redirectUri: extensionRedirectUri(),
            launchAuthFlow,
            ensureOriginPermission: ensureHostPermission,
          })
        : new McpOAuth({
            storage: localStorage,
            sessionStorage: sessionStorage,
            redirectUri: window.location.origin + window.location.pathname,
            onRedirect: (url) => {
              window.location.href = url
            },
          }),
    [],
  )

  const sessionById = useCallback(
    (id: string) => sessionsRef.current.sessions.find((s) => s.id === id) ?? null,
    [],
  )

  const patchSession = useCallback((id: string, patch: Partial<SessionState>) => {
    dispatch({ type: 'patch', id, patch })
  }, [])

  const patchForm = useCallback((id: string, patch: Partial<ConnectForm>) => {
    dispatch({ type: 'patch-form', id, patch })
  }, [])

  /* ---------------- server-initiated requests ---------------- */

  const enqueueServerRequest = useCallback(
    (sessionId: string, method: string, params: Record<string, unknown>): Promise<unknown> => {
      if (method !== 'sampling/createMessage' && method !== 'elicitation/create') {
        return Promise.reject({ code: -32601, message: `Method not found: ${method}` })
      }
      return new Promise((resolve, reject) => {
        setPendingQueue((q) => [
          ...q,
          {
            id: `req-${Date.now()}-${Math.random()}`,
            sessionId,
            method,
            params,
            resolve,
            reject,
          },
        ])
      })
    },
    [],
  )

  const answerPendingRequest = useCallback((result: unknown) => {
    setPendingQueue((q) => {
      q[0]?.resolve(result)
      return q.slice(1)
    })
  }, [])

  const rejectPendingRequest = useCallback((message: string) => {
    setPendingQueue((q) => {
      q[0]?.reject({ code: -32000, message })
      return q.slice(1)
    })
  }, [])

  /* ---------------- history / last-args ---------------- */

  const addHistory = useCallback(
    (entry: Omit<HistoryEntry, 'id' | 'ts'>) => {
      const full: HistoryEntry = {
        ...entry,
        id: `h${Date.now()}${Math.floor(Math.random() * 1000)}`,
        ts: new Date().toISOString(),
      }
      setHistory((prev) => [scrubForStorage(full), ...prev].slice(0, MAX_HISTORY))
    },
    [setHistory],
  )

  const loadLastArgs = useCallback((serverUrl: string, tool: string) => {
    const all = loadJson<Record<string, Record<string, unknown>>>(KEYS.lastArgs, {})
    return all[`${serverUrl}|${tool}`] || null
  }, [])

  const saveLastArgs = useCallback((serverUrl: string, tool: string, args: Record<string, unknown>) => {
    const all = loadJson<Record<string, unknown>>(KEYS.lastArgs, {})
    all[`${serverUrl}|${tool}`] = scrubForStorage(args)
    saveJson(KEYS.lastArgs, all)
  }, [])

  /* ---------------- connect / disconnect ---------------- */

  const handleNotification = useCallback(
    (sessionId: string) => (msg: { method?: string }) => {
      const labels: Record<string, string> = {
        'notifications/tools/list_changed': 'tool',
        'notifications/resources/list_changed': 'resource',
        'notifications/prompts/list_changed': 'prompt',
      }
      const label = msg.method ? labels[msg.method] : undefined
      if (!label) return
      patchSession(sessionId, { listsChanged: true })
      toast(`Server ${label} list changed`, {
        action: { label: 'Refresh', onClick: () => void refreshListsRef.current(sessionId) },
        duration: 8000,
      })
    },
    [patchSession],
  )

  const refreshLists = useCallback(
    async (id: string) => {
      const client = clientsRef.current.get(id)
      const session = sessionById(id)
      if (!client?.connected || !session) {
        toast('Not connected — tap Connect first.')
        return
      }
      toast('Refreshing lists…')
      try {
        const lists = await client.refreshLists()
        const info: ConnectInfo = {
          serverInfo: client.serverInfo || { name: 'Unknown server' },
          protocolVersion: client.protocolVersion || '',
          capabilities: client.capabilities || {},
          instructions: client.instructions,
          sessionId: client.sessionId,
          ...lists,
        }
        patchSession(id, { info, listsChanged: false })
        if (session.serverUrl) saveListsCache(session.serverUrl, lists)
        toast('Lists refreshed')
      } catch (e) {
        toast(`Refresh failed: ${e instanceof Error ? e.message : e}`)
      }
    },
    [patchSession, sessionById],
  )
  const refreshListsRef = useRef(refreshLists)
  refreshListsRef.current = refreshLists

  const makeClient = useCallback(
    (
      sessionId: string,
      opts: {
        timeoutMs: number
        authHandler: { handleUnauthorized: (e: McpError) => Promise<'retry' | 'signin' | 'fail'> } | null
        onRetry: () => void
        onStderr?: (line: string) => void
      },
    ) => {
      const client = new McpClient({
        timeoutMs: opts.timeoutMs,
        authHandler: opts.authHandler,
        onRetry: opts.onRetry,
        onNotification: handleNotification(sessionId),
        onServerRequest: (method, params) => enqueueServerRequest(sessionId, method, params),
        getRoots: () => rootsRef.current,
        onLog: (entry: LogEntry) => {
          dispatch({ type: 'append-log', id: sessionId, entry })
          const session = sessionById(sessionId)
          persistLog([...(session?.log ?? []), entry])
        },
      })
      return client
    },
    [enqueueServerRequest, handleNotification, sessionById],
  )

  const connect = useCallback(
    async (id: string, overrides?: Partial<ConnectForm>) => {
      const session = sessionById(id)
      if (!session || session.status === 'connecting') return
      const form: ConnectForm = { ...session.form, ...overrides }
      if (overrides) patchForm(id, overrides)
      const kind = form.transport
      const vars = envVarsRef.current

      let url = substituteVars(form.url.trim(), vars)
      if (kind !== 'demo' && kind !== 'stdio') {
        if (!url) {
          toast('Enter a server URL, or try the demo server.')
          return
        }
        if (!/^https?:\/\//i.test(url)) url = `https://${url}`
        try {
          new URL(url)
        } catch {
          toast('That URL does not look valid.')
          return
        }
      }
      if (isExtension && kind === 'stdio') {
        patchSession(id, {
          connectError:
            'stdio is not available in the Chrome extension — browsers cannot spawn ' +
            'processes. Use the web version with a self-hosted proxy for stdio servers, ' +
            'or connect to this server over HTTP instead.',
        })
        return
      }
      if (kind === 'stdio' && !form.stdioCommand.trim()) {
        toast('Enter a command to run, e.g. npx.')
        return
      }
      if (isExtension && kind !== 'demo') {
        // Direct connection needs host permission for this origin.
        // Reached synchronously from the Connect click, so Chrome can
        // show the permission prompt.
        patchSession(id, {
          status: 'connecting',
          statusLabel: 'Waiting for site permission…',
          connectError: null,
        })
        const granted = await ensureHostPermission(url)
        if (!granted) {
          patchSession(id, {
            status: 'disconnected',
            statusLabel: 'Disconnected',
            connectError:
              `Permission to connect to ${new URL(url).origin} was declined, so the ` +
              'extension cannot reach this server. Tap Connect and choose Allow — ' +
              'access is requested only for the server you entered.',
          })
          return
        }
      }

      const proxyUrl = isExtension || kind === 'demo' ? '' : form.proxyUrl.trim()
      const manualToken = kind === 'demo' || kind === 'stdio' ? '' : form.token.trim()
      if (kind !== 'demo') {
        saveStored(KEYS.proxyUrl, proxyUrl)
        if (kind !== 'stdio') saveStored(KEYS.accessToken, manualToken)
      }

      const serverUrl =
        kind === 'demo' ? 'demo' : kind === 'stdio' ? `stdio:${form.stdioCommand.trim()}` : url
      const effectiveUrl =
        kind === 'demo' || kind === 'stdio' || !proxyUrl ? url : buildProxyUrl(proxyUrl, url)

      // Headers re-read on every request: manual token wins over a stored
      // OAuth token; custom headers get {{var}} substitution. Header
      // values are never written to the log.
      const headersFn = () => {
        const headers: Record<string, string> = {}
        for (const row of customHeadersRef.current[url] || []) {
          if (row.key.trim()) headers[row.key.trim()] = substituteVars(row.value, envVarsRef.current)
        }
        const token = manualToken || oauth.getAccessToken(url)
        if (token) headers.Authorization = `Bearer ${token}`
        return headers
      }

      const startSignIn = async (): Promise<'retry' | 'signin' | 'fail'> => {
        toast('Signing you in via the server’s login…')
        try {
          const { completed } = await oauth.startSignIn(url, proxyUrl)
          // Extension: sign-in finished inline, token stored — retry
          // the request. Web: page is redirecting to the login.
          return completed ? 'retry' : 'signin'
        } catch (e) {
          if (e instanceof McpError && e.code === 'AUTH_CANCELLED') {
            toast('Sign-in cancelled')
          } else if (e instanceof Error && e.message) {
            toast(e.message)
          }
          return 'fail'
        }
      }
      const authHandler =
        kind === 'demo' || kind === 'stdio'
          ? null
          : {
              handleUnauthorized: async (): Promise<'retry' | 'signin' | 'fail'> => {
                if (manualToken) return 'fail' // pasted token is the fallback; never redirect
                const stored = oauth.getStoredToken(url)
                if (stored?.refresh_token) {
                  try {
                    await oauth.refreshAccessToken(url, proxyUrl)
                    return 'retry'
                  } catch {
                    oauth.clearTokens(url)
                    return startSignIn()
                  }
                }
                return startSignIn()
              },
            }

      patchSession(id, {
        status: 'connecting',
        statusLabel: proxyUrl
          ? 'Connecting… waking the proxy if needed (up to a minute on first try)'
          : 'Connecting…',
        connectError: null,
        serverUrl,
        kind,
        effectiveUrl,
      })

      const timeoutMs = proxyUrl ? 90000 : 30000
      const onRetry = () =>
        patchSession(id, { statusLabel: 'Proxy did not answer — retrying…' })

      const makeTransport = (transportKind: TransportKind): Transport => {
        switch (transportKind) {
          case 'demo':
            return new DemoTransport()
          case 'stdio': {
            const transport = new StdioTransport(proxyUrl || DEFAULT_PROXY_URL, {
              command: form.stdioCommand.trim(),
              args: parseArgsString(substituteVars(form.stdioArgs, vars)),
              env: parseEnvLines(form.stdioEnv),
            })
            transport.onStderr = (line) => {
              dispatch({
                type: 'append-log',
                id,
                entry: { ts: new Date().toISOString(), dir: 'in', method: 'stdio/stderr', payload: line },
              })
            }
            return transport
          }
          case 'sse':
            return new SseTransport(effectiveUrl, { headers: headersFn })
          default:
            return new StreamableHttpTransport(effectiveUrl, { headers: headersFn })
        }
      }

      const finishOk = (client: McpClient, info: ConnectInfo, viaSse = false) => {
        clientsRef.current.set(id, client)
        const name = info.serverInfo?.name || (kind === 'demo' ? 'Demo server' : hostOf(url))
        patchSession(id, {
          status: 'connected',
          statusLabel: `Connected${viaSse ? ' (SSE)' : ''} · ${name}`,
          label: name,
          info,
          cachedLists: null,
          listsChanged: false,
        })
        if (kind === 'demo') {
          saveJson(KEYS.lastServer, { url: 'demo', transport: 'demo', proxy: '', kind: 'demo' })
        } else {
          saveJson(KEYS.lastServer, {
            url: serverUrl,
            transport: kind,
            proxy: proxyUrl,
            kind,
          })
          saveListsCache(serverUrl, {
            tools: info.tools,
            resources: info.resources,
            resourceTemplates: info.resourceTemplates,
            prompts: info.prompts,
          })
          if (kind !== 'stdio') {
            setRecents((prev) =>
              [{ url, transport: kind, ts: Date.now() }, ...prev.filter((r) => r.url !== url)].slice(
                0,
                MAX_RECENTS,
              ),
            )
          }
        }
        toast(viaSse ? 'Connected via legacy SSE transport' : `Connected to ${name}`)
      }

      const finishErr = (e: unknown) => {
        patchSession(id, { status: 'disconnected', statusLabel: 'Disconnected' })
        if (e instanceof McpError && e.code === 'AUTH_REDIRECT') {
          toast('Signing you in via the server’s login…')
          return
        }
        let text = explainError(e, !!proxyUrl)
        if (e instanceof McpError && e.code === 'HTTP' && e.status === 401 && manualToken) {
          text = 'That access token was rejected (401) — check it, or clear it and tap Connect to sign in.'
        }
        if (e instanceof McpError && e.code === 'RPC' && e.detail) {
          text += `\nServer said: ${JSON.stringify(e.detail)}`
        }
        patchSession(id, { connectError: text })
      }

      const beginConnect = async () => {
        const client = makeClient(id, { timeoutMs, authHandler, onRetry })
        try {
          if (kind === 'auto') {
            try {
              const info = await client.connect(makeTransport('streamable'))
              finishOk(client, info)
              return
            } catch (e) {
              const is404 = e instanceof McpError && e.code === 'HTTP' && /404|405/.test(e.message)
              if (!is404) throw e
              const sseClient = makeClient(id, { timeoutMs, authHandler, onRetry })
              const info = await sseClient.connect(makeTransport('sse'))
              finishOk(sseClient, info, true)
              return
            }
          }
          const info = await client.connect(makeTransport(kind))
          finishOk(client, info)
        } catch (e) {
          finishErr(e)
        }
      }

      // Refresh an already-expired stored token up front (best-effort).
      if (kind !== 'demo' && kind !== 'stdio' && oauth.isTokenExpired(url)) {
        const stored = oauth.getStoredToken(url)
        if (stored?.refresh_token) {
          try {
            await oauth.refreshAccessToken(url, proxyUrl)
          } catch {
            /* falls through to the 401 path */
          }
        }
      }
      await beginConnect()
    },
    [makeClient, oauth, patchForm, patchSession, sessionById, setRecents],
  )

  const disconnect = useCallback(
    (id: string) => {
      clientsRef.current.get(id)?.disconnect()
      clientsRef.current.delete(id)
      const session = sessionById(id)
      // Fall back to cached lists for this server, if any.
      const cache = session?.serverUrl ? loadListsCache(session.serverUrl) : null
      patchSession(id, {
        status: 'disconnected',
        statusLabel: 'Disconnected',
        info: null,
        connectError: null,
        cachedLists: cache,
        selectedTool: null,
        selectedPrompt: null,
        selectedResource: null,
      })
    },
    [patchSession, sessionById],
  )

  /* ---------------- calls ---------------- */

  const callTool = useCallback(
    async (id: string, tool: string, rawArgs: Record<string, unknown>) => {
      const client = clientsRef.current.get(id)
      const session = sessionById(id)
      if (!client?.connected || !session) throw new Error('Not connected — tap Connect first.')
      const args = substituteVarsDeep(rawArgs, envVarsRef.current)
      saveLastArgs(session.serverUrl, tool, args)
      const t0 = performance.now()
      const usedAuth =
        !!session.form.token.trim() ||
        !!(session.serverUrl && oauth.getAccessToken(session.serverUrl))
      try {
        const result = await client.callTool(tool, args)
        const durationMs = performance.now() - t0
        lastCallsRef.current.set(id, {
          tool,
          args,
          durationMs,
          serverUrl: session.kind === 'demo' ? '' : session.serverUrl,
          effectiveUrl: session.kind === 'demo' || session.kind === 'stdio' ? '' : session.effectiveUrl,
          proxyUrl: session.form.proxyUrl.trim(),
          usedAuth,
          customHeaderKeys: (customHeadersRef.current[session.serverUrl] || [])
            .map((r) => r.key.trim())
            .filter(Boolean),
        })
        addHistory({
          serverUrl: session.serverUrl,
          tool,
          args,
          durationMs,
          ok: !result?.isError,
          summary: toolResultSummary(result),
        })
        return { result, durationMs }
      } catch (e) {
        const durationMs = performance.now() - t0
        addHistory({
          serverUrl: session.serverUrl,
          tool,
          args,
          durationMs,
          ok: false,
          summary: e instanceof Error ? e.message : String(e),
        })
        throw e
      }
    },
    [addHistory, oauth, saveLastArgs, sessionById],
  )

  const readResource = useCallback(
    async (id: string, uri: string) => {
      const client = clientsRef.current.get(id)
      if (!client?.connected) throw new Error('Not connected — tap Connect first.')
      return client.readResource(uri)
    },
    [],
  )

  const getPrompt = useCallback(
    async (id: string, name: string, args: Record<string, unknown>) => {
      const client = clientsRef.current.get(id)
      if (!client?.connected) throw new Error('Not connected — tap Connect first.')
      return client.getPrompt(name, substituteVarsDeep(args, envVarsRef.current))
    },
    [],
  )

  const rawRequest = useCallback(
    async (id: string, method: string, params: Record<string, unknown>) => {
      const client = clientsRef.current.get(id)
      if (!client?.connected) throw new Error('Not connected — tap Connect first.')
      return client.request(method, params, { timeoutMs: 300000 })
    },
    [],
  )

  const ping = useCallback(
    async (id: string) => {
      const client = clientsRef.current.get(id)
      if (!client?.connected) {
        toast('Not connected — tap Connect first.')
        return
      }
      const t0 = performance.now()
      try {
        await client.ping()
        const ms = Math.round(performance.now() - t0)
        patchSession(id, { pingInfo: `Ping ok · ${ms} ms` })
        toast(`Ping ok · ${ms} ms`)
      } catch (e) {
        patchSession(id, { pingInfo: `Ping failed: ${e instanceof Error ? e.message : e}` })
        toast('Ping failed')
      }
    },
    [patchSession],
  )

  /* ---------------- session tab management ---------------- */

  const addSession = useCallback((form?: Partial<ConnectForm>) => {
    const session = blankSession({
      proxyUrl: isExtension ? '' : loadStored(KEYS.proxyUrl) || DEFAULT_PROXY_URL,
      token: loadStored(KEYS.accessToken),
      ...form,
    })
    dispatch({ type: 'add', session })
    return session.id
  }, [])

  const closeSession = useCallback((id: string) => {
    clientsRef.current.get(id)?.disconnect()
    clientsRef.current.delete(id)
    lastCallsRef.current.delete(id)
    dispatch({ type: 'close', id })
  }, [])

  const activateSession = useCallback((id: string) => dispatch({ type: 'activate', id }), [])

  const setActiveTab = useCallback(
    (tab: WorkspaceTab) => patchSession(sessionsRef.current.activeId, { activeTab: tab }),
    [patchSession],
  )

  /* ---------------- auth / bookmarks / share ---------------- */

  const signOut = useCallback(
    (id: string) => {
      const session = sessionById(id)
      const url = session?.form.url.trim() || ''
      if (url) oauth.signOut(url)
      patchForm(id, { token: '' })
      saveStored(KEYS.accessToken, '')
      toast('Signed out')
    },
    [oauth, patchForm, sessionById],
  )

  const refreshToken = useCallback(
    async (id: string) => {
      const session = sessionById(id)
      const url = session?.form.url.trim() || ''
      if (!url || !oauth.getStoredToken(url)?.refresh_token) {
        toast('No refresh token saved for this server.')
        return
      }
      toast('Refreshing token…')
      try {
        await oauth.refreshAccessToken(url, session?.form.proxyUrl.trim() || '')
        toast('Token refreshed')
        // Nudge a re-render so the expiry label updates.
        patchSession(id, {})
      } catch (e) {
        toast(`Refresh failed: ${e instanceof Error ? e.message : e}`)
      }
    },
    [oauth, patchSession, sessionById],
  )

  const bookmarkCurrent = useCallback(
    (id: string, name: string) => {
      const session = sessionById(id)
      const url = session?.form.url.trim() || ''
      if (!url) {
        toast('Enter a server URL first.')
        return
      }
      const bookmark: Bookmark = {
        id: `b${Date.now()}`,
        name: name || hostOf(url),
        url,
        proxy: session?.form.proxyUrl.trim() || '',
        ts: Date.now(),
      }
      setBookmarks((prev) => [bookmark, ...prev.filter((b) => b.url !== url)])
      toast(`Bookmarked ${bookmark.name}`)
    },
    [sessionById, setBookmarks],
  )

  const shareLinkFor = useCallback(
    (id: string) => {
      const session = sessionById(id)
      const url = session?.form.url.trim() || ''
      const proxy = isExtension ? '' : session?.form.proxyUrl.trim() || ''
      // From the extension, share links point at the web version.
      const base = isExtension ? WEB_APP_URL : window.location.origin + window.location.pathname
      return `${base}?server=${encodeURIComponent(url)}${proxy ? `&proxy=${encodeURIComponent(proxy)}` : ''}`
    },
    [sessionById],
  )

  /* ---------------- collections ---------------- */

  const saveCall = useCallback(
    (entry: Omit<SavedCall, 'id' | 'ts'>) => {
      const full: SavedCall = {
        ...entry,
        id: `s${Date.now()}${Math.floor(Math.random() * 1000)}`,
        ts: new Date().toISOString(),
      }
      setSavedCalls((prev) => [scrubForStorage(full), ...prev])
    },
    [setSavedCalls],
  )

  const importSavedCalls = useCallback(
    (list: unknown): number => {
      const arr = Array.isArray(list)
        ? list
        : (list as { savedCalls?: unknown[] })?.savedCalls
      if (!Array.isArray(arr)) return -1
      const good = arr.filter(
        (s): s is SavedCall =>
          !!s && typeof s === 'object' && !!(s as SavedCall).name && !!(s as SavedCall).tool &&
          (s as SavedCall).args !== undefined,
      )
      setSavedCalls((prev) => [
        ...good.map((s) =>
          scrubForStorage({
            id: `s${Date.now()}${Math.floor(Math.random() * 100000)}`,
            ts: new Date().toISOString(),
            name: s.name,
            collection: s.collection || 'General',
            serverUrl: s.serverUrl || '',
            tool: s.tool,
            args: s.args,
            assertions: s.assertions,
          }),
        ),
        ...prev,
      ])
      return good.length
    },
    [setSavedCalls],
  )

  const importAll = useCallback(
    (data: unknown) => {
      const res = importDataObject(data)
      if (res.ok) {
        setBookmarks(loadBookmarks())
        setRecents(loadRecents())
        setSavedCalls(loadSavedCalls())
        setHistory(loadHistory())
      }
      return res
    },
    [setBookmarks, setHistory, setRecents, setSavedCalls],
  )

  /* ---------------- mount: OAuth callback + safe auto-reconnect ---------------- */

  const bootedRef = useRef(false)
  useEffect(() => {
    if (bootedRef.current) return
    bootedRef.current = true
    const firstId = sessionsRef.current.activeId

    const maybeAutoReconnect = () => {
      const params = new URLSearchParams(window.location.search)
      const sharedServer = params.get('server') || ''
      const sharedProxy = params.get('proxy') || ''
      const last = loadLastServer()

      if (sharedServer) {
        // A shared link only prefills — it never connects by itself.
        patchForm(firstId, {
          url: sharedServer,
          ...(sharedProxy ? { proxyUrl: sharedProxy } : {}),
        })
        if (sharedProxy) saveStored(KEYS.proxyUrl, sharedProxy)
        const cache = loadListsCache(sharedServer)
        if (cache) patchSession(firstId, { cachedLists: cache, serverUrl: sharedServer })
        return
      }
      if (!last?.url) return
      if (last.kind === 'demo') {
        toast('Reconnecting to demo server…')
        void connect(firstId, { transport: 'demo' })
        return
      }
      patchForm(firstId, {
        url: last.url,
        transport: (last.transport as TransportKind) || 'auto',
        ...(last.proxy ? { proxyUrl: last.proxy } : {}),
      })
      const cache = loadListsCache(last.url)
      if (cache) patchSession(firstId, { cachedLists: cache, serverUrl: last.url })
      // Auto-connect ONLY with a stored, non-expired token. An OAuth
      // redirect is never triggered on page load. In the extension,
      // also only when host permission is already granted — never
      // prompt for permission without a user gesture.
      const token = oauth.getStoredToken(last.url)
      if (token?.access_token && !oauth.isTokenExpired(last.url)) {
        void (async () => {
          if (isExtension && !(await hasHostPermission(last.url))) return
          toast('Reconnecting to last server…')
          void connect(firstId, {
            url: last.url,
            transport: (last.transport as TransportKind) || 'auto',
            proxyUrl: isExtension
              ? ''
              : last.proxy || loadStored(KEYS.proxyUrl) || DEFAULT_PROXY_URL,
          })
        })()
      }
    }

    if (isExtension) {
      // No redirect callback in the extension — OAuth completes inline
      // via chrome.identity.launchWebAuthFlow.
      maybeAutoReconnect()
      return
    }
    oauth
      .handleCallback(window.location.search)
      .then((res) => {
        if (!res) {
          maybeAutoReconnect()
          return
        }
        patchForm(firstId, {
          url: res.serverUrl,
          ...(res.proxyUrl ? { proxyUrl: res.proxyUrl } : {}),
        })
        if (res.proxyUrl) saveStored(KEYS.proxyUrl, res.proxyUrl)
        toast('Signed in — connecting…')
        void connect(firstId, {
          url: res.serverUrl,
          transport: 'auto',
          proxyUrl: res.proxyUrl || loadStored(KEYS.proxyUrl) || DEFAULT_PROXY_URL,
        })
      })
      .catch((e) => {
        toast(`Sign-in failed: ${e instanceof Error ? e.message : e}`)
        maybeAutoReconnect()
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const value = useMemo<AppContextValue>(
    () => ({
      sessions: state.sessions,
      activeId: state.activeId,
      active: activeSession(state),
      addSession,
      closeSession,
      activateSession,
      patchSession,
      patchForm,
      setActiveTab,
      connect,
      disconnect,
      refreshLists,
      ping,
      callTool,
      readResource,
      getPrompt,
      rawRequest,
      clientFor: (id) => clientsRef.current.get(id) ?? null,
      lastCallFor: (id) => lastCallsRef.current.get(id) ?? null,
      clearLog: (id) => {
        dispatch({ type: 'clear-log', id })
        saveJson(KEYS.logPersist, [])
      },
      oauth,
      signOut,
      refreshToken,
      bookmarkCurrent,
      shareLinkFor,
      history,
      clearHistory: () => setHistory([]),
      deleteHistoryEntry: (entryId) => setHistory((prev) => prev.filter((h) => h.id !== entryId)),
      loadLastArgs,
      savedCalls,
      saveCall,
      deleteSavedCall: (entryId) => setSavedCalls((prev) => prev.filter((s) => s.id !== entryId)),
      updateSavedCallAssertions: (entryId, assertions) =>
        setSavedCalls((prev) => prev.map((s) => (s.id === entryId ? { ...s, assertions } : s))),
      importSavedCalls,
      bookmarks,
      deleteBookmark: (entryId) => setBookmarks((prev) => prev.filter((b) => b.id !== entryId)),
      recents,
      environments,
      activeEnvironment,
      setActiveEnvironmentId: setActiveEnvId,
      saveEnvironment: (env) =>
        setEnvironments((prev) => {
          const exists = prev.some((e) => e.id === env.id)
          return exists ? prev.map((e) => (e.id === env.id ? env : e)) : [...prev, env]
        }),
      deleteEnvironment: (envId) => {
        setEnvironments((prev) => prev.filter((e) => e.id !== envId))
        if (activeEnvId === envId) setActiveEnvId('')
      },
      envVars,
      customHeaders,
      setCustomHeaders: (serverUrl, rows) =>
        setCustomHeadersState((prev) => ({ ...prev, [serverUrl]: rows })),
      roots,
      setRoots: setRootsState,
      exportAll: exportDataObject,
      importAll,
      pendingRequest: pendingQueue[0] ?? null,
      answerPendingRequest,
      rejectPendingRequest,
      paletteOpen,
      setPaletteOpen,
      settingsOpen,
      setSettingsOpen,
      capabilitiesSessionId,
      setCapabilitiesSessionId,
      destructiveSkip,
      skipDestructiveConfirm: (key) =>
        setDestructiveSkip((prev) => new Set(prev).add(key)),
      toolLoadRequest,
      requestToolLoad: (req) => setToolLoadRequest({ ...req, nonce: Date.now() }),
    }),
    [
      state,
      addSession,
      closeSession,
      activateSession,
      patchSession,
      patchForm,
      setActiveTab,
      connect,
      disconnect,
      refreshLists,
      ping,
      callTool,
      readResource,
      getPrompt,
      rawRequest,
      oauth,
      signOut,
      refreshToken,
      bookmarkCurrent,
      shareLinkFor,
      history,
      setHistory,
      loadLastArgs,
      savedCalls,
      saveCall,
      setSavedCalls,
      importSavedCalls,
      bookmarks,
      setBookmarks,
      recents,
      environments,
      activeEnvironment,
      setActiveEnvId,
      setEnvironments,
      activeEnvId,
      envVars,
      customHeaders,
      setCustomHeadersState,
      roots,
      setRootsState,
      importAll,
      pendingQueue,
      answerPendingRequest,
      rejectPendingRequest,
      paletteOpen,
      settingsOpen,
      capabilitiesSessionId,
      destructiveSkip,
      toolLoadRequest,
    ],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside <AppProvider>')
  return ctx
}

/** The active MCP session (tab) plus session actions. */
export function useMcpSession() {
  const app = useApp()
  return {
    session: app.active,
    sessions: app.sessions,
    activeId: app.activeId,
    addSession: app.addSession,
    closeSession: app.closeSession,
    activateSession: app.activateSession,
    connect: app.connect,
    disconnect: app.disconnect,
  }
}

/** Call history (persisted, cap 50). */
export function useCallHistory() {
  const app = useApp()
  return {
    history: app.history,
    clearHistory: app.clearHistory,
    deleteHistoryEntry: app.deleteHistoryEntry,
  }
}

/** Server bookmarks (persisted). */
export function useServerBookmarks() {
  const app = useApp()
  return {
    bookmarks: app.bookmarks,
    deleteBookmark: app.deleteBookmark,
    bookmarkCurrent: app.bookmarkCurrent,
  }
}
