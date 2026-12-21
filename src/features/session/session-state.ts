/* ============================================================================
 * Multi-server session state.
 *
 * Each tab is one SessionState in a useReducer store, keyed by id, so
 * switching tabs preserves that server's lists, selection, log and
 * connect form. The non-serializable McpClient instances live in a ref
 * map in the provider — the reducer only ever holds plain data.
 * ========================================================================== */

import {
  DEFAULT_PROXY_URL,
  type ConnectInfo,
  type LogEntry,
} from '@/lib/mcp-client'
import type { CachedLists } from '@/lib/storage'

export type TransportKind = 'auto' | 'streamable' | 'sse' | 'stdio' | 'demo'
export type SessionStatus = 'disconnected' | 'connecting' | 'connected'
export type WorkspaceTab = 'tools' | 'resources' | 'prompts' | 'console' | 'history' | 'saved' | 'log'

export interface ConnectForm {
  transport: TransportKind
  url: string
  proxyUrl: string
  token: string
  stdioCommand: string
  stdioArgs: string
  /** One KEY=value per line. */
  stdioEnv: string
}

export interface SessionState {
  id: string
  /** Tab label: server name once connected, else the host / "New server". */
  label: string
  status: SessionStatus
  statusLabel: string
  form: ConnectForm
  /** Identity of the current/last connection ('' before first connect). */
  serverUrl: string
  kind: TransportKind | ''
  effectiveUrl: string
  info: ConnectInfo | null
  /** Cached lists shown while offline (with a badge). */
  cachedLists: CachedLists | null
  connectError: string | null
  pingInfo: string | null
  activeTab: WorkspaceTab
  selectedTool: string | null
  selectedResource: string | null
  selectedPrompt: string | null
  log: LogEntry[]
  /** A list_changed notification arrived; Refresh button pulses. */
  listsChanged: boolean
}

export interface SessionsState {
  sessions: SessionState[]
  activeId: string
}

let sessionCounter = 0
export function newSessionId(): string {
  sessionCounter += 1
  return `session-${Date.now()}-${sessionCounter}`
}

export function blankConnectForm(partial?: Partial<ConnectForm>): ConnectForm {
  return {
    transport: 'auto',
    url: '',
    proxyUrl: DEFAULT_PROXY_URL,
    token: '',
    stdioCommand: 'npx',
    stdioArgs: '-y @modelcontextprotocol/server-filesystem /tmp',
    stdioEnv: '',
    ...partial,
  }
}

export function blankSession(form?: Partial<ConnectForm>): SessionState {
  return {
    id: newSessionId(),
    label: 'New server',
    status: 'disconnected',
    statusLabel: 'Disconnected',
    form: blankConnectForm(form),
    serverUrl: '',
    kind: '',
    effectiveUrl: '',
    info: null,
    cachedLists: null,
    connectError: null,
    pingInfo: null,
    activeTab: 'tools',
    selectedTool: null,
    selectedResource: null,
    selectedPrompt: null,
    log: [],
    listsChanged: false,
  }
}

export type SessionsAction =
  | { type: 'add'; session: SessionState }
  | { type: 'close'; id: string }
  | { type: 'activate'; id: string }
  | { type: 'patch'; id: string; patch: Partial<SessionState> }
  | { type: 'patch-form'; id: string; patch: Partial<ConnectForm> }
  | { type: 'append-log'; id: string; entry: LogEntry }
  | { type: 'clear-log'; id: string }

const MAX_LOG_IN_MEMORY = 100

export function sessionsReducer(state: SessionsState, action: SessionsAction): SessionsState {
  switch (action.type) {
    case 'add':
      return { sessions: [...state.sessions, action.session], activeId: action.session.id }
    case 'close': {
      const sessions = state.sessions.filter((s) => s.id !== action.id)
      if (!sessions.length) {
        const fresh = blankSession()
        return { sessions: [fresh], activeId: fresh.id }
      }
      const activeId =
        state.activeId === action.id ? sessions[sessions.length - 1].id : state.activeId
      return { sessions, activeId }
    }
    case 'activate':
      return state.sessions.some((s) => s.id === action.id)
        ? { ...state, activeId: action.id }
        : state
    case 'patch':
      return {
        ...state,
        sessions: state.sessions.map((s) => (s.id === action.id ? { ...s, ...action.patch } : s)),
      }
    case 'patch-form':
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.id ? { ...s, form: { ...s.form, ...action.patch } } : s,
        ),
      }
    case 'append-log':
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.id
            ? { ...s, log: [...s.log, action.entry].slice(-MAX_LOG_IN_MEMORY) }
            : s,
        ),
      }
    case 'clear-log':
      return {
        ...state,
        sessions: state.sessions.map((s) => (s.id === action.id ? { ...s, log: [] } : s)),
      }
    default:
      return state
  }
}

export function activeSession(state: SessionsState): SessionState {
  return state.sessions.find((s) => s.id === state.activeId) ?? state.sessions[0]
}

/** Lists the UI should show: live when connected, cached while offline. */
export function sessionLists(session: SessionState): {
  tools: ConnectInfo['tools']
  resources: ConnectInfo['resources']
  resourceTemplates: ConnectInfo['resourceTemplates']
  prompts: ConnectInfo['prompts']
  fromCache: boolean
} {
  if (session.info) {
    return {
      tools: session.info.tools,
      resources: session.info.resources,
      resourceTemplates: session.info.resourceTemplates,
      prompts: session.info.prompts,
      fromCache: false,
    }
  }
  if (session.cachedLists) {
    return {
      tools: session.cachedLists.tools || [],
      resources: session.cachedLists.resources || [],
      resourceTemplates: session.cachedLists.resourceTemplates || [],
      prompts: session.cachedLists.prompts || [],
      fromCache: true,
    }
  }
  return { tools: [], resources: [], resourceTemplates: [], prompts: [], fromCache: false }
}
