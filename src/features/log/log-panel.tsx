/* JSON-RPC log tab: full transcript with text + direction filters,
 * copy/download/clear. Last 100 entries persist (scrubbed). */

import { useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, Download, Search, Trash2 } from 'lucide-react'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CopyButton, JsonHighlight } from '@/components/json-view'
import { useApp } from '@/features/session/app-context'
import type { SessionState } from '@/features/session/session-state'
import type { LogEntry } from '@/lib/mcp-client'
import { downloadFile, timeStr } from '@/lib/format'
import { cn } from '@/lib/utils'

type DirFilter = 'all' | 'out' | 'in'

export function LogPanel({ session }: { session: SessionState }) {
  const app = useApp()
  const [text, setText] = useState('')
  const [dir, setDir] = useState<DirFilter>('all')

  const shown = useMemo(
    () => session.log.filter((entry) => matches(entry, text, dir)),
    [session.log, text, dir],
  )

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            aria-label="Filter log"
            placeholder="Filter by method or payload…"
            className="pl-8"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <Select value={dir} onValueChange={(v) => setDir(v as DirFilter)}>
          <SelectTrigger aria-label="Direction filter" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All messages</SelectItem>
            <SelectItem value="out">Requests →</SelectItem>
            <SelectItem value="in">← Responses</SelectItem>
          </SelectContent>
        </Select>
        <CopyButton text={() => JSON.stringify(session.log, null, 2)} label="Copy log" />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => downloadFile('mcp-inspector-log.json', JSON.stringify(session.log, null, 2))}
        >
          <Download /> Download
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-destructive h-7 px-2 text-xs"
          onClick={() => app.clearLog(session.id)}
        >
          <Trash2 /> Clear
        </Button>
      </div>

      {!session.log.length && (
        <p className="text-muted-foreground py-6 text-sm">
          No messages yet. Connect to a server and the full JSON-RPC transcript appears here.
        </p>
      )}
      {session.log.length > 0 && !shown.length && (
        <p className="text-muted-foreground py-6 text-sm">No log entries match the filter.</p>
      )}

      <Accordion type="multiple" className="rounded-lg border px-3">
        {shown.map((entry, i) => (
          <AccordionItem key={`${entry.ts}-${i}`} value={`${entry.ts}-${i}`}>
            <AccordionTrigger className="py-2.5 hover:no-underline">
              <span className="flex min-w-0 items-center gap-2 font-mono text-[13px]">
                <span className="text-muted-foreground">{timeStr(entry.ts)}</span>
                {entry.dir === 'out' ? (
                  <ArrowUpRight className="text-signal size-4 shrink-0" aria-label="request" />
                ) : (
                  <ArrowDownLeft className="text-cyan-signal size-4 shrink-0" aria-label="response" />
                )}
                <span className={cn('truncate', entry.dir === 'out' ? 'text-signal' : 'text-cyan-signal')}>
                  {entry.method}
                </span>
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <div className="space-y-2">
                <div className="flex justify-end">
                  <CopyButton text={JSON.stringify(entry.payload, null, 2)} />
                </div>
                <JsonHighlight value={entry.payload} />
              </div>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </div>
  )
}

function matches(entry: LogEntry, text: string, dir: DirFilter): boolean {
  if (dir !== 'all' && entry.dir !== dir) return false
  const q = text.trim().toLowerCase()
  if (!q) return true
  if ((entry.method || '').toLowerCase().includes(q)) return true
  try {
    return JSON.stringify(entry.payload).toLowerCase().includes(q)
  } catch {
    return false
  }
}
