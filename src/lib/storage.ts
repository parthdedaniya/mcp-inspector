/* ============================================================================
 * Persistence — localStorage keys, record types, credential scrubbing.
 *
 * Every key is namespaced `mcp-inspector-*` and compatible with the v1
 * app's stored data, so existing users keep bookmarks, history, saved
 * calls and OAuth tokens across the upgrade.
 * ========================================================================== */

import type { LogEntry, McpPrompt, McpResource, McpResourceTemplate, McpTool } from './mcp-client'

export const KEYS = {
  recents: 'mcp-inspector-recent',
  history: 'mcp-inspector-history',
  savedCalls: 'mcp-inspector-saved-calls',
  lastArgs: 'mcp-inspector-last-args',
  bookmarks: 'mcp-inspector-bookmarks',
  lastServer: 'mcp-inspector-last-server',
  listsCache: 'mcp-inspector-lists-cache',
  logPersist: 'mcp-inspector-log-persist',
  proxyUrl: 'mcp-inspector-proxy-url',
  accessToken: 'mcp-inspector-access-token',
  theme: 'mcp-inspector-theme',
  environments: 'mcp-inspector-environments',
  activeEnvironment: 'mcp-inspector-active-environment',
  customHeaders: 'mcp-inspector-custom-headers',
  roots: 'mcp-inspector-roots',
} as const

export const MAX_RECENTS = 8
export const MAX_HISTORY = 50
export const MAX_LOG_PERSIST = 100

/* ------------------------------------------------------------------ */
/* Record types (shapes match v1 storage)                              */
/* ------------------------------------------------------------------ */

export interface RecentServer {
  url: string
  transport: string
  ts: number
}

export interface HistoryEntry {
  id: string
  ts: string
  serverUrl: string
  tool: string
  args: Record<string, unknown>
  durationMs: number
  ok: boolean
  summary: string
}

export type AssertionKind = 'text-contains' | 'json-path-equals' | 'not-error' | 'max-duration'

export interface Assertion {
  id: string
  kind: AssertionKind
  /** text-contains: substring · json-path-equals: path · max-duration: ms */
  value: string
  /** json-path-equals: expected value (JSON or plain string) */
  expected?: string
}

export interface SavedCall {
  id: string
  ts: string
  name: string
  collection: string
  serverUrl: string
  tool: string
  args: Record<string, unknown>
  assertions?: Assertion[]
}

export interface Bookmark {
  id: string
  name: string
  url: string
  proxy: string
  ts: number
}

export interface LastServer {
  url: string
  transport: string
  proxy: string
  kind: string
}

export interface CachedLists {
  ts: number
  tools: McpTool[]
  resources: McpResource[]
  resourceTemplates?: McpResourceTemplate[]
  prompts: McpPrompt[]
}

export interface Environment {
  id: string
  name: string
  vars: Record<string, string>
}

export interface HeaderRow {
  key: string
  value: string
}

export interface RootEntry {
  uri: string
  name?: string
}

/* ------------------------------------------------------------------ */
/* JSON localStorage helpers                                           */
/* ------------------------------------------------------------------ */

export function loadJson<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
    return v === null || v === undefined ? fallback : v
  } catch {
    return fallback
  }
}

export function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage full / private mode — persistence is best-effort */
  }
}

export function loadStored(key: string): string {
  try {
    return localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}

export function saveStored(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}

/**
 * Deep-clone with any credential-looking value redacted, so persisted
 * logs/history can never leak a token pasted as an argument.
 */
export function scrubForStorage<T>(value: T): T {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map(scrubForStorage) as T
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = /authorization|access[_-]?token|refresh[_-]?token|api[_-]?key|password|secret/i.test(k)
        ? '[redacted]'
        : scrubForStorage(v)
    }
    return out as T
  }
  return value
}

/* ------------------------------------------------------------------ */
/* Domain loaders (thin wrappers so components never touch raw keys)   */
/* ------------------------------------------------------------------ */

export const loadRecents = (): RecentServer[] => {
  const v = loadJson<RecentServer[]>(KEYS.recents, [])
  return Array.isArray(v) ? v : []
}

export const loadHistory = (): HistoryEntry[] => {
  const v = loadJson<HistoryEntry[]>(KEYS.history, [])
  return Array.isArray(v) ? v : []
}

export const loadSavedCalls = (): SavedCall[] => {
  const v = loadJson<SavedCall[]>(KEYS.savedCalls, [])
  return Array.isArray(v) ? v : []
}

export const loadBookmarks = (): Bookmark[] => {
  const v = loadJson<Bookmark[]>(KEYS.bookmarks, [])
  return Array.isArray(v) ? v : []
}

export const loadLastServer = (): LastServer | null => loadJson<LastServer | null>(KEYS.lastServer, null)

export const loadListsCache = (serverUrl: string): CachedLists | null => {
  if (!serverUrl) return null
  return loadJson<Record<string, CachedLists>>(KEYS.listsCache, {})[serverUrl] || null
}

export function saveListsCache(serverUrl: string, lists: Omit<CachedLists, 'ts'>): void {
  if (!serverUrl) return
  const all = loadJson<Record<string, CachedLists>>(KEYS.listsCache, {})
  all[serverUrl] = { ts: Date.now(), ...lists }
  saveJson(KEYS.listsCache, all)
}

export const loadPersistedLog = (): LogEntry[] => {
  const v = loadJson<LogEntry[]>(KEYS.logPersist, [])
  return Array.isArray(v) ? v : []
}

export function persistLog(entries: LogEntry[]): void {
  saveJson(KEYS.logPersist, scrubForStorage(entries.slice(-MAX_LOG_PERSIST)))
}

/* ------------------------------------------------------------------ */
/* Environments — {{var}} substitution                                 */
/* ------------------------------------------------------------------ */

/** Replace {{name}} with the environment's value; unknown vars stay literal. */
export function substituteVars(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (whole, name: string) =>
    name in vars ? vars[name] : whole,
  )
}

/** Substitute inside every string of a JSON value (tool arguments). */
export function substituteVarsDeep<T>(value: T, vars: Record<string, string>): T {
  if (typeof value === 'string') return substituteVars(value, vars) as T
  if (Array.isArray(value)) return value.map((v) => substituteVarsDeep(v, vars)) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = substituteVarsDeep(v, vars)
    }
    return out as T
  }
  return value
}

/* ------------------------------------------------------------------ */
/* Export / import (never includes tokens)                             */
/* ------------------------------------------------------------------ */

export interface ExportData {
  version: 1
  exportedAt: string
  bookmarks: Bookmark[]
  recents: RecentServer[]
  savedCalls: SavedCall[]
  history: HistoryEntry[]
  listsCache: Record<string, CachedLists>
}

export function exportDataObject(): ExportData {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    bookmarks: loadBookmarks(),
    recents: loadRecents(),
    savedCalls: loadSavedCalls(),
    history: loadHistory(),
    listsCache: loadJson(KEYS.listsCache, {}),
  }
}

export interface ImportCounts {
  bookmarks: number
  recents: number
  savedCalls: number
  history: number
}

/** Validate shape, ignore bad entries, never import tokens. */
export function importDataObject(data: unknown): { ok: true; counts: ImportCounts } | { ok: false; msg: string } {
  if (!data || typeof data !== 'object') return { ok: false, msg: 'Not a valid export file.' }
  const d = data as Record<string, unknown>

  function cleanList<T extends Record<string, unknown>>(v: unknown, requiredKeys: string[]): T[] {
    if (!Array.isArray(v)) return []
    return v.filter(
      (item): item is T =>
        !!item &&
        typeof item === 'object' &&
        requiredKeys.every((k) => (item as Record<string, unknown>)[k] !== undefined),
    )
  }

  const bookmarks = cleanList<Bookmark & Record<string, unknown>>(d.bookmarks, ['name', 'url'])
  const recents = cleanList<RecentServer & Record<string, unknown>>(d.recents, ['url'])
  const savedCalls = cleanList<SavedCall & Record<string, unknown>>(d.savedCalls, ['name', 'tool', 'args'])
  const history = cleanList<HistoryEntry & Record<string, unknown>>(d.history, ['tool', 'args'])

  const cache: Record<string, CachedLists> = {}
  if (d.listsCache && typeof d.listsCache === 'object') {
    for (const [url, c] of Object.entries(d.listsCache as Record<string, CachedLists>)) {
      if (c && Array.isArray(c.tools) && Array.isArray(c.resources) && Array.isArray(c.prompts)) {
        cache[url] = c
      }
    }
  }

  saveJson(KEYS.bookmarks, bookmarks)
  saveJson(KEYS.recents, recents.slice(0, MAX_RECENTS))
  saveJson(KEYS.savedCalls, savedCalls)
  saveJson(KEYS.history, history.slice(0, MAX_HISTORY))
  saveJson(KEYS.listsCache, cache)

  return {
    ok: true,
    counts: {
      bookmarks: bookmarks.length,
      recents: recents.length,
      savedCalls: savedCalls.length,
      history: history.length,
    },
  }
}
