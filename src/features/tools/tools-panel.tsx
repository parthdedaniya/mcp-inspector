/* Tools tab: searchable list + detail workbench. On narrow screens the
 * detail expands inline under the tapped row (tap again to collapse);
 * on wide screens list and detail sit side by side. */

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ChevronDown, Play, Search, Wrench } from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { JsonHighlight } from '@/components/json-view'
import { SchemaForm, type SchemaFormHandle } from '@/components/schema-form'
import { AnnotationBadges, isDestructive } from '@/components/signal'
import { useApp } from '@/features/session/app-context'
import { sessionLists, type SessionState } from '@/features/session/session-state'
import { useIsWorkbench } from '@/hooks/use-media-query'
import { explainError, type McpTool } from '@/lib/mcp-client'
import { latencyStats } from '@/lib/format'
import { deepResolveSchema } from '@/lib/schema'
import { cn } from '@/lib/utils'
import { ResultView } from './result-view'

export function ToolsPanel({ session }: { session: SessionState }) {
  const app = useApp()
  const isWorkbench = useIsWorkbench()
  const [query, setQuery] = useState('')
  const { tools, fromCache } = sessionLists(session)
  const selected = tools.find((t) => t.name === session.selectedTool) ?? null

  const shown = useMemo(() => {
    const q = query.toLowerCase()
    return tools.filter(
      (t) =>
        !q ||
        t.name.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q),
    )
  }, [tools, query])

  const select = (tool: McpTool) => {
    if (!isWorkbench && session.selectedTool === tool.name) {
      app.patchSession(session.id, { selectedTool: null })
      return
    }
    app.patchSession(session.id, { selectedTool: tool.name })
  }

  if (!tools.length) {
    return (
      <p className="text-muted-foreground py-6 text-sm">
        {session.status === 'connecting'
          ? 'Connecting…'
          : 'This server exposes no tools.'}
      </p>
    )
  }

  const list = (
    <div className="space-y-2">
      <div className="relative">
        <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
        <Input
          aria-label="Search tools"
          placeholder="Search tools…"
          className="pl-8"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {fromCache && (
        <Badge variant="outline" className="border-amber-signal/40 text-amber-signal">
          cached lists — connect to refresh
        </Badge>
      )}
      {!shown.length && (
        <p className="text-muted-foreground py-4 text-sm">No tools match “{query}”.</p>
      )}
      <div className="space-y-1.5">
        {shown.map((tool) => (
          <Fragment key={tool.name}>
            <button
              type="button"
              aria-expanded={session.selectedTool === tool.name}
              onClick={() => select(tool)}
              className={cn(
                'hover:border-signal-line hover:bg-accent/50 w-full rounded-lg border px-3 py-2.5 text-left transition-colors',
                session.selectedTool === tool.name &&
                  'border-signal-line bg-signal-dim',
              )}
            >
              <span className="flex flex-wrap items-center gap-2">
                <Wrench className="text-signal size-4 shrink-0" />
                <span className="font-mono text-sm font-medium break-all">
                  {tool.annotations?.title || tool.title || tool.name}
                </span>
                {(tool.annotations?.title || tool.title) &&
                  (tool.annotations?.title || tool.title) !== tool.name && (
                    <span className="text-muted-foreground font-mono text-xs">{tool.name}</span>
                  )}
                <AnnotationBadges tool={tool} />
              </span>
              {tool.description && (
                <span className="text-muted-foreground mt-1 line-clamp-2 block text-sm">
                  {tool.description}
                </span>
              )}
            </button>
            {!isWorkbench && selected?.name === tool.name && (
              <ToolDetail key={`${session.id}:${tool.name}`} session={session} tool={tool} />
            )}
          </Fragment>
        ))}
      </div>
    </div>
  )

  if (!isWorkbench) return list

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(280px,380px)_1fr]">
      <ScrollArea className="h-[min(720px,calc(100vh-320px))] pr-2">{list}</ScrollArea>
      <div className="min-w-0">
        {selected ? (
          <ToolDetail key={`${session.id}:${selected.name}`} session={session} tool={selected} />
        ) : (
          <div className="text-muted-foreground flex min-h-48 items-center justify-center rounded-lg border border-dashed p-6 text-sm">
            Select a tool to inspect its schema and call it.
          </div>
        )}
      </div>
    </div>
  )
}

function ToolDetail({ session, tool }: { session: SessionState; tool: McpTool }) {
  const app = useApp()
  const formRef = useRef<SchemaFormHandle>(null)
  const [rawMode, setRawMode] = useState(false)
  const [rawText, setRawText] = useState('{}')
  const [formNonce, setFormNonce] = useState(0)
  const [initialArgs, setInitialArgs] = useState<Record<string, unknown> | null>(() =>
    app.loadLastArgs(session.serverUrl, tool.name),
  )
  const [calling, setCalling] = useState(false)
  const [result, setResult] = useState<{ data: Record<string, any>; durationMs: number } | null>(null)
  const [callError, setCallError] = useState<string | null>(null)
  const [schemaOpen, setSchemaOpen] = useState(false)
  const [confirmArgs, setConfirmArgs] = useState<Record<string, unknown> | null>(null)
  const [dontAskAgain, setDontAskAgain] = useState(false)

  // History / saved-call "Load args" and "Re-run" land here.
  const loadRequest = app.toolLoadRequest
  const seenNonce = useRef(0)
  useEffect(() => {
    if (
      !loadRequest ||
      loadRequest.nonce === seenNonce.current ||
      loadRequest.sessionId !== session.id ||
      loadRequest.tool !== tool.name
    ) {
      return
    }
    seenNonce.current = loadRequest.nonce
    setInitialArgs(loadRequest.args)
    setRawText(JSON.stringify(loadRequest.args, null, 2))
    setRawMode(false)
    setFormNonce((n) => n + 1)
    if (loadRequest.rerun) {
      // Let the form remount with the loaded args first.
      setTimeout(() => void runCall(loadRequest.args), 50)
    } else {
      toast(`Loaded args for ${tool.name}`)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadRequest])

  const stats = useMemo(() => {
    const durations = app.history
      .filter((h) => h.tool === tool.name && h.serverUrl === session.serverUrl)
      .map((h) => h.durationMs)
    return latencyStats(durations)
  }, [app.history, tool.name, session.serverUrl])

  const resolvedSchema = useMemo(
    () => (tool.inputSchema ? deepResolveSchema(tool.inputSchema, tool.inputSchema, []) : null),
    [tool.inputSchema],
  )

  const runCall = async (args: Record<string, unknown>) => {
    setCalling(true)
    setCallError(null)
    setResult(null)
    try {
      const { result: data, durationMs } = await app.callTool(session.id, tool.name, args)
      setResult({ data, durationMs })
    } catch (e) {
      setCallError(explainError(e, !!session.form.proxyUrl.trim()))
    } finally {
      setCalling(false)
    }
  }

  const collectArgs = (): Record<string, unknown> | null => {
    if (rawMode) {
      const raw = rawText.trim()
      if (!raw) return {}
      try {
        return JSON.parse(raw) as Record<string, unknown>
      } catch (e) {
        toast(`Invalid JSON: ${e instanceof Error ? e.message : e}`)
        return null
      }
    }
    const { values, errors } = formRef.current?.collect() ?? { values: {}, errors: [] }
    if (errors.length) {
      toast(`${errors[0].name}: ${errors[0].msg}`)
      return null
    }
    return values
  }

  const onCall = () => {
    if (session.status !== 'connected') {
      toast('Not connected — tap Connect first.')
      return
    }
    const args = collectArgs()
    if (args === null) return
    const skipKey = `${session.id}:${tool.name}`
    if (isDestructive(tool) && !app.destructiveSkip.has(skipKey)) {
      setConfirmArgs(args)
      return
    }
    void runCall(args)
  }

  // Ctrl/Cmd+Enter calls the open tool; never hijacks typing or IME.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault()
        onCall()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawMode, rawText, session.status, tool.name])

  const toggleRaw = () => {
    if (!rawMode) {
      const { values, errors } = formRef.current?.collect() ?? { values: {}, errors: [] }
      if (!errors.length) setRawText(JSON.stringify(values, null, 2))
      setRawMode(true)
    } else {
      try {
        const parsed = JSON.parse(rawText || '{}') as Record<string, unknown>
        setInitialArgs(parsed)
        setFormNonce((n) => n + 1)
      } catch {
        toast('Invalid JSON — form kept as-is.')
      }
      setRawMode(false)
    }
  }

  return (
    <section
      aria-label={`Tool ${tool.name}`}
      className="space-y-4 rounded-lg border p-4"
    >
      <div>
        <h3 className="flex flex-wrap items-center gap-2 font-mono text-base font-semibold break-all">
          {tool.name}
          <AnnotationBadges tool={tool} />
        </h3>
        <p className="text-muted-foreground mt-1 text-sm">
          {tool.description || 'No description.'}
        </p>
        {stats && (
          <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-xs">
            <span className="text-muted-foreground">
              latency · last {Math.round(stats.last)} ms · avg {Math.round(stats.avg)} ms ·
              p95 {Math.round(stats.p95)} ms · {stats.count} call{stats.count === 1 ? '' : 's'}
            </span>
            <Sparkline series={stats.series} />
          </div>
        )}
      </div>

      <Collapsible open={schemaOpen} onOpenChange={setSchemaOpen}>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="text-muted-foreground h-7 text-xs">
            <ChevronDown className={cn('transition-transform', schemaOpen && 'rotate-180')} />
            inputSchema (resolved)
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          {resolvedSchema ? (
            <JsonHighlight value={resolvedSchema} />
          ) : (
            <p className="text-muted-foreground text-sm">No schema provided by the server.</p>
          )}
        </CollapsibleContent>
      </Collapsible>

      {rawMode ? (
        <div className="space-y-1.5">
          <Label htmlFor={`raw-${tool.name}`}>Arguments (JSON)</Label>
          <Textarea
            id={`raw-${tool.name}`}
            rows={6}
            className="font-mono text-[13px]"
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
          />
        </div>
      ) : (
        <SchemaForm
          key={formNonce}
          ref={formRef}
          schema={tool.inputSchema}
          description={tool.description}
          initialArgs={initialArgs}
        />
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={calling} onClick={onCall} className="px-6">
          <Play /> {calling ? 'Calling…' : 'Call'}
        </Button>
        <Button type="button" variant="outline" onClick={toggleRaw}>
          {rawMode ? 'Form' : 'Raw JSON'}
        </Button>
        <span className="text-muted-foreground ml-auto hidden items-center text-xs sm:flex">
          Ctrl/⌘ + Enter to call
        </span>
      </div>

      {calling && (
        <div className="space-y-2" aria-label="Calling tool">
          <p className="text-muted-foreground text-sm">Calling {tool.name}…</p>
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}
      {callError && (
        <div role="alert" className="border-destructive/40 bg-destructive/10 rounded-md border px-3 py-2.5 text-sm whitespace-pre-wrap">
          {callError}
        </div>
      )}
      {result && !calling && (
        <ResultView
          session={session}
          tool={tool}
          result={result.data}
          durationMs={result.durationMs}
          onRerun={onCall}
        />
      )}

      <AlertDialog
        open={confirmArgs !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmArgs(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="text-destructive size-5" />
              Call destructive tool?
            </AlertDialogTitle>
            <AlertDialogDescription>
              <span className="font-mono">{tool.name}</span> is annotated{' '}
              <span className="font-mono">destructiveHint</span> — it may delete or
              irreversibly modify data on the server.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <pre className="bg-muted/40 max-h-40 overflow-auto rounded-md border p-3 font-mono text-xs">
            {JSON.stringify(confirmArgs, null, 2)}
          </pre>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={dontAskAgain}
              onCheckedChange={(c) => setDontAskAgain(c === true)}
            />
            Don’t ask again for this tool in this session
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() => {
                if (dontAskAgain) app.skipDestructiveConfirm(`${session.id}:${tool.name}`)
                const args = confirmArgs
                setConfirmArgs(null)
                if (args) void runCall(args)
              }}
            >
              Call anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

function Sparkline({ series }: { series: number[] }) {
  if (series.length < 2) return null
  const max = Math.max(...series, 1)
  const w = 96
  const h = 20
  const points = series
    .map((v, i) => `${(i / (series.length - 1)) * w},${h - 2 - (v / max) * (h - 4)}`)
    .join(' ')
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-5 w-24"
      role="img"
      aria-label={`Latency sparkline, last ${series.length} calls`}
    >
      <polyline points={points} fill="none" stroke="var(--signal)" strokeWidth="1.5" />
    </svg>
  )
}
