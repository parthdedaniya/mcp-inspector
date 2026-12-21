/* History tab: last 50 tool calls across servers, load args / re-run. */

import { CheckCircle2, RotateCcw, Trash2, Upload, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useApp, useCallHistory } from '@/features/session/app-context'
import type { SessionState } from '@/features/session/session-state'
import { hostOf, timeStr } from '@/lib/format'
import type { HistoryEntry } from '@/lib/storage'

export function HistoryPanel({ session }: { session: SessionState }) {
  const app = useApp()
  const { history, clearHistory, deleteHistoryEntry } = useCallHistory()

  const loadEntry = (entry: HistoryEntry, rerun: boolean) => {
    app.patchSession(session.id, { activeTab: 'tools' })
    if (session.status !== 'connected') {
      toast('Not connected — connect to this server first.')
      return
    }
    const tools = session.info?.tools || []
    if (!tools.some((t) => t.name === entry.tool)) {
      toast(`Tool "${entry.tool}" is not on this server.`)
      return
    }
    app.patchSession(session.id, { selectedTool: entry.tool })
    app.requestToolLoad({
      sessionId: session.id,
      tool: entry.tool,
      args: entry.args || {},
      rerun,
    })
  }

  if (!history.length) {
    return (
      <p className="text-muted-foreground py-6 text-sm">
        No calls yet. Call a tool and it shows up here.
      </p>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-muted-foreground text-sm">
          {history.length} call{history.length === 1 ? '' : 's'} (last 50 kept)
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-destructive h-7 px-2 text-xs"
          onClick={() => {
            clearHistory()
            toast('History cleared')
          }}
        >
          <Trash2 /> Clear history
        </Button>
      </div>
      <div className="space-y-1.5">
        {history.map((entry) => (
          <div key={entry.id} className="rounded-lg border px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {entry.ok ? (
                <CheckCircle2 className="text-signal size-4 shrink-0" aria-label="ok" />
              ) : (
                <XCircle className="text-destructive size-4 shrink-0" aria-label="error" />
              )}
              <span className="font-mono text-sm font-medium break-all">{entry.tool}</span>
              <Badge variant="secondary" className="font-mono text-[11px]">
                {entry.serverUrl === 'demo' ? 'demo' : hostOf(entry.serverUrl)}
              </Badge>
              <span className="text-muted-foreground font-mono text-xs">
                {timeStr(entry.ts)} · {Math.round(entry.durationMs)} ms
              </span>
            </div>
            {entry.summary && (
              <p className="text-muted-foreground mt-1 line-clamp-2 text-sm break-words">
                {entry.summary}
              </p>
            )}
            <div className="mt-2 flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => loadEntry(entry, false)}
              >
                <Upload /> Load args
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => loadEntry(entry, true)}
              >
                <RotateCcw /> Re-run
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive h-7 px-2 text-xs"
                onClick={() => deleteHistoryEntry(entry.id)}
              >
                <Trash2 /> Delete
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
