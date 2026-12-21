/* Saved tab: server bookmarks, saved-call collections with test
 * assertions (run-all report), and export/import. */

import { useMemo, useRef, useState } from 'react'
import {
  Bookmark as BookmarkIcon,
  CheckCircle2,
  Download,
  Play,
  Plus,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useApp, useServerBookmarks } from '@/features/session/app-context'
import type { SessionState } from '@/features/session/session-state'
import { downloadFile, hostOf, readJsonFile, timeStr, toolResultText } from '@/lib/format'
import { getJsonPath } from '@/lib/schema'
import {
  loadSavedCalls,
  type Assertion,
  type AssertionKind,
  type SavedCall,
} from '@/lib/storage'

interface RunResult {
  callId: string
  ok: boolean
  detail: string
  assertions: { assertion: Assertion; pass: boolean; detail: string }[]
}

export function SavedPanel({ session }: { session: SessionState }) {
  const app = useApp()
  const { bookmarks, deleteBookmark } = useServerBookmarks()
  const [runResults, setRunResults] = useState<RunResult[] | null>(null)
  const [running, setRunning] = useState(false)
  const [assertionsFor, setAssertionsFor] = useState<SavedCall | null>(null)
  const importSavedRef = useRef<HTMLInputElement>(null)
  const importAllRef = useRef<HTMLInputElement>(null)

  const groups = useMemo(() => {
    const map = new Map<string, SavedCall[]>()
    for (const s of app.savedCalls) {
      const key = s.collection || 'General'
      map.set(key, [...(map.get(key) || []), s])
    }
    return [...map.entries()]
  }, [app.savedCalls])

  const loadSaved = (s: SavedCall) => {
    if (session.serverUrl && s.serverUrl && s.serverUrl !== session.serverUrl) {
      toast('Saved for a different server — connect to it first.')
      return
    }
    if (session.status !== 'connected') {
      toast('Not connected — connect to this server first.')
      return
    }
    if (!(session.info?.tools || []).some((t) => t.name === s.tool)) {
      toast(`Tool "${s.tool}" is not on this server.`)
      return
    }
    app.patchSession(session.id, { activeTab: 'tools', selectedTool: s.tool })
    app.requestToolLoad({ sessionId: session.id, tool: s.tool, args: s.args || {}, rerun: false })
  }

  const runAll = async (collection: string, calls: SavedCall[]) => {
    if (session.status !== 'connected') {
      toast('Not connected — connect to this server first.')
      return
    }
    setRunning(true)
    setRunResults(null)
    const results: RunResult[] = []
    for (const call of calls) {
      const t0 = performance.now()
      try {
        const { result, durationMs } = await app.callTool(session.id, call.tool, call.args || {})
        const assertions = (call.assertions || []).map((a) =>
          checkAssertion(a, result, durationMs),
        )
        const failed = assertions.filter((a) => !a.pass)
        results.push({
          callId: call.id,
          ok: !result?.isError && failed.length === 0,
          detail: result?.isError
            ? 'tool returned isError'
            : `${Math.round(durationMs)} ms${assertions.length ? ` · ${assertions.length - failed.length}/${assertions.length} assertions passed` : ''}`,
          assertions,
        })
      } catch (e) {
        results.push({
          callId: call.id,
          ok: false,
          detail: e instanceof Error ? e.message : String(e),
          assertions: [],
        })
      }
      void t0
    }
    setRunResults(results)
    setRunning(false)
    const passed = results.filter((r) => r.ok).length
    toast(
      `${collection}: ${passed}/${results.length} passed`,
      passed === results.length ? undefined : { description: 'See the report below.' },
    )
  }

  return (
    <div className="space-y-6">
      {/* Bookmarks */}
      <section aria-label="Bookmarked servers" className="space-y-2">
        <h4 className="flex items-center gap-2 text-sm font-medium">
          <BookmarkIcon className="text-signal size-4" /> Bookmarked servers
        </h4>
        {!bookmarks.length && (
          <p className="text-muted-foreground text-sm">
            No bookmarks yet. Tap “Bookmark server” above to save this one.
          </p>
        )}
        <div className="space-y-1.5">
          {bookmarks.map((b) => (
            <div key={b.id} className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5">
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                onClick={() => {
                  app.patchForm(session.id, {
                    url: b.url,
                    ...(b.proxy ? { proxyUrl: b.proxy } : {}),
                  })
                  toast(`Loaded ${b.name} — tap Connect.`)
                }}
              >
                <span className="block font-medium">{b.name}</span>
                <span className="text-muted-foreground block truncate font-mono text-xs">
                  {b.url}
                  {b.proxy ? ' · proxy set' : ''}
                </span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive h-7 px-2 text-xs"
                onClick={() => deleteBookmark(b.id)}
              >
                <Trash2 /> Delete
              </Button>
            </div>
          ))}
        </div>
      </section>

      {/* Saved calls */}
      <section aria-label="Saved calls" className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-sm font-medium">Saved calls</h4>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => {
                downloadFile('mcp-inspector-saved-calls.json', JSON.stringify(loadSavedCalls(), null, 2))
                toast('Saved calls exported')
              }}
            >
              <Download /> Export saved
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => importSavedRef.current?.click()}
            >
              <Upload /> Import saved
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => {
                downloadFile('mcp-inspector-data.json', JSON.stringify(app.exportAll(), null, 2))
                toast('All data exported (no tokens included)')
              }}
            >
              <Download /> Export all data
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => importAllRef.current?.click()}
            >
              <Upload /> Import all data
            </Button>
          </div>
        </div>

        {!app.savedCalls.length && (
          <p className="text-muted-foreground text-sm">
            No saved calls yet. Call a tool, then tap Save on the result.
          </p>
        )}

        {groups.map(([collection, calls]) => (
          <div key={collection} className="space-y-1.5">
            <div className="flex items-center gap-2">
              <h5 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                {collection}
              </h5>
              <Badge variant="secondary" className="text-[11px]">
                {calls.length}
              </Badge>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="ml-auto h-7 px-2 text-xs"
                disabled={running}
                onClick={() => void runAll(collection, calls)}
              >
                <Play /> {running ? 'Running…' : 'Run all'}
              </Button>
            </div>
            {calls.map((s) => {
              const run = runResults?.find((r) => r.callId === s.id)
              return (
                <div key={s.id} className="rounded-lg border px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {run &&
                      (run.ok ? (
                        <CheckCircle2 className="text-signal size-4" aria-label="passed" />
                      ) : (
                        <XCircle className="text-destructive size-4" aria-label="failed" />
                      ))}
                    <span className="font-medium">{s.name}</span>
                    <span className="text-muted-foreground font-mono text-xs">
                      {s.tool} · {hostOf(s.serverUrl || '')} · {timeStr(s.ts)}
                    </span>
                    {!!s.assertions?.length && (
                      <Badge variant="outline" className="text-[11px]">
                        {s.assertions.length} assertion{s.assertions.length === 1 ? '' : 's'}
                      </Badge>
                    )}
                  </div>
                  {run && (
                    <div className="mt-1.5 space-y-0.5 text-sm">
                      <p className={run.ok ? 'text-signal' : 'text-destructive'}>{run.detail}</p>
                      {run.assertions.map((a, i) => (
                        <p key={i} className="font-mono text-xs">
                          {a.pass ? '✓' : '✗'} {describeAssertion(a.assertion)} — {a.detail}
                        </p>
                      ))}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => loadSaved(s)}
                    >
                      Load
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => setAssertionsFor(s)}
                    >
                      Assertions
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-destructive h-7 px-2 text-xs"
                      onClick={() => app.deleteSavedCall(s.id)}
                    >
                      <Trash2 /> Delete
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </section>

      <input
        ref={importSavedRef}
        type="file"
        accept="application/json"
        className="hidden"
        aria-label="Import saved calls file"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          readJsonFile(
            file,
            (data) => {
              const count = app.importSavedCalls(data)
              if (count < 0) toast('Import failed: expected a list of saved calls.')
              else toast(`Imported ${count} saved call${count === 1 ? '' : 's'}`)
            },
            (msg) => toast(msg),
          )
        }}
      />
      <input
        ref={importAllRef}
        type="file"
        accept="application/json"
        className="hidden"
        aria-label="Import all data file"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          readJsonFile(
            file,
            (data) => {
              const res = app.importAll(data)
              if (!res.ok) toast(`Import failed: ${res.msg}`)
              else
                toast(
                  `Imported ${res.counts.bookmarks} bookmarks, ${res.counts.savedCalls} saved calls, ${res.counts.history} history entries`,
                )
            },
            (msg) => toast(msg),
          )
        }}
      />

      {assertionsFor && (
        <AssertionsDialog
          call={assertionsFor}
          onClose={() => setAssertionsFor(null)}
          onSave={(assertions) => {
            app.updateSavedCallAssertions(assertionsFor.id, assertions)
            setAssertionsFor(null)
            toast('Assertions saved')
          }}
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Assertions                                                          */
/* ------------------------------------------------------------------ */

const ASSERTION_KINDS: { value: AssertionKind; label: string; hint: string }[] = [
  { value: 'text-contains', label: 'Result text contains', hint: 'substring' },
  { value: 'json-path-equals', label: 'JSON path equals', hint: 'path, e.g. structuredContent.sum' },
  { value: 'not-error', label: 'isError is false', hint: '' },
  { value: 'max-duration', label: 'Response time under (ms)', hint: 'milliseconds' },
]

export function describeAssertion(a: Assertion): string {
  switch (a.kind) {
    case 'text-contains':
      return `text contains "${a.value}"`
    case 'json-path-equals':
      return `${a.value} == ${a.expected}`
    case 'not-error':
      return 'isError == false'
    case 'max-duration':
      return `duration < ${a.value} ms`
  }
}

function checkAssertion(
  a: Assertion,
  result: Record<string, any>,
  durationMs: number,
): { assertion: Assertion; pass: boolean; detail: string } {
  switch (a.kind) {
    case 'text-contains': {
      const pass = toolResultText(result).includes(a.value)
      return { assertion: a, pass, detail: pass ? 'found' : 'not found in result text' }
    }
    case 'json-path-equals': {
      const actual = getJsonPath(result, a.value)
      let expected: unknown = a.expected
      try {
        expected = JSON.parse(a.expected || '')
      } catch {
        /* plain string comparison */
      }
      const pass = JSON.stringify(actual) === JSON.stringify(expected)
      return {
        assertion: a,
        pass,
        detail: `actual ${JSON.stringify(actual)}`,
      }
    }
    case 'not-error': {
      const pass = result?.isError !== true
      return { assertion: a, pass, detail: pass ? 'not an error' : 'isError is true' }
    }
    case 'max-duration': {
      const limit = Number(a.value)
      const pass = durationMs < limit
      return { assertion: a, pass, detail: `${Math.round(durationMs)} ms` }
    }
  }
}

function AssertionsDialog({
  call,
  onClose,
  onSave,
}: {
  call: SavedCall
  onClose: () => void
  onSave: (assertions: Assertion[]) => void
}) {
  const [rows, setRows] = useState<Assertion[]>(call.assertions || [])

  const addRow = () =>
    setRows((prev) => [
      ...prev,
      { id: `a${Date.now()}${prev.length}`, kind: 'text-contains', value: '' },
    ])

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Assertions — {call.name}</DialogTitle>
          <DialogDescription>
            Checked when you Run all in this collection. All assertions must pass.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {!rows.length && (
            <p className="text-muted-foreground text-sm">No assertions yet.</p>
          )}
          {rows.map((row, i) => (
            <div key={row.id} className="flex flex-wrap items-center gap-2">
              <Select
                value={row.kind}
                onValueChange={(v) =>
                  setRows((prev) =>
                    prev.map((r, j) => (j === i ? { ...r, kind: v as AssertionKind } : r)),
                  )
                }
              >
                <SelectTrigger aria-label="Assertion kind" className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ASSERTION_KINDS.map((k) => (
                    <SelectItem key={k.value} value={k.value}>
                      {k.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {row.kind !== 'not-error' && (
                <Input
                  aria-label="Assertion value"
                  placeholder={ASSERTION_KINDS.find((k) => k.value === row.kind)?.hint}
                  className="min-w-32 flex-1 font-mono text-[13px]"
                  value={row.value}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)),
                    )
                  }
                />
              )}
              {row.kind === 'json-path-equals' && (
                <Input
                  aria-label="Expected value"
                  placeholder="expected (JSON or text)"
                  className="min-w-32 flex-1 font-mono text-[13px]"
                  value={row.expected || ''}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r, j) => (j === i ? { ...r, expected: e.target.value } : r)),
                    )
                  }
                />
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Remove assertion"
                className="text-destructive"
                onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
              >
                <X />
              </Button>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={addRow}>
            <Plus /> Add assertion
          </Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onSave(rows.filter((r) => r.kind === 'not-error' || r.value.trim()))}>
            Save assertions
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
