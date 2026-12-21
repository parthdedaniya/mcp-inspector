/* Signal identity components: heartbeat trace, status lamp, tool
 * annotation badges. App-specific — everything else is shadcn/ui. */

import { AlertTriangle, Eye, Globe, RefreshCcw, ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { McpTool } from '@/lib/mcp-client'
import type { SessionStatus } from '@/features/session/session-state'
import { cn } from '@/lib/utils'

/** The heartbeat line under the masthead. A bright segment travels the
 *  trace; it runs faster while connected. */
export function Heartbeat({ connected, className }: { connected: boolean; className?: string }) {
  const path =
    'M0 14 H70 l6-9 7 18 6-9 H150 l6-9 7 18 6-9 H230 l6-9 7 18 6-9 H320 l6-9 7 18 6-9 H420'
  return (
    <svg
      viewBox="0 0 420 28"
      preserveAspectRatio="none"
      aria-hidden="true"
      className={cn('h-5 w-full', className)}
    >
      <path
        d={path}
        fill="none"
        stroke="var(--signal)"
        strokeWidth="1.5"
        opacity={connected ? 0.35 : 0.18}
      />
      <path
        d={path}
        fill="none"
        stroke="var(--signal)"
        strokeWidth="1.8"
        strokeLinecap="round"
        className={cn('heartbeat-pulse', connected && 'heartbeat-fast')}
        opacity="0.95"
      />
    </svg>
  )
}

export function StatusLamp({ status, className }: { status: SessionStatus; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        status === 'connected' && 'bg-signal lamp-connected',
        status === 'connecting' && 'bg-amber-signal lamp-connecting',
        status === 'disconnected' && 'bg-muted-foreground/50',
        className,
      )}
    />
  )
}

const ANNOTATION_META = [
  {
    key: 'readOnlyHint',
    label: 'read-only',
    icon: Eye,
    className: 'border-signal-line bg-signal-dim text-signal',
    tip: 'readOnlyHint: the tool does not modify its environment',
  },
  {
    key: 'destructiveHint',
    label: 'destructive',
    icon: AlertTriangle,
    className: 'border-destructive/50 bg-destructive/10 text-destructive',
    tip: 'destructiveHint: the tool may perform destructive updates',
  },
  {
    key: 'idempotentHint',
    label: 'idempotent',
    icon: RefreshCcw,
    className: 'border-cyan-signal/40 bg-cyan-signal/10 text-cyan-signal',
    tip: 'idempotentHint: repeated calls with the same arguments have no extra effect',
  },
  {
    key: 'openWorldHint',
    label: 'open-world',
    icon: Globe,
    className: 'border-amber-signal/40 bg-amber-signal/10 text-amber-signal',
    tip: 'openWorldHint: the tool interacts with external entities',
  },
] as const

/** Badges for a tool's annotations (only hints the server asserted). */
export function AnnotationBadges({ tool, className }: { tool: McpTool; className?: string }) {
  const ann = tool.annotations
  if (!ann) return null
  const shown = ANNOTATION_META.filter((m) => ann[m.key] === true)
  if (!shown.length) return null
  return (
    <span className={cn('inline-flex flex-wrap gap-1', className)}>
      {shown.map((m) => (
        <Tooltip key={m.key}>
          <TooltipTrigger asChild>
            <Badge variant="outline" className={cn('font-mono text-[10px]', m.className)}>
              <m.icon />
              {m.label}
            </Badge>
          </TooltipTrigger>
          <TooltipContent>{m.tip}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  )
}

export function isDestructive(tool: McpTool): boolean {
  return tool.annotations?.destructiveHint === true
}

export { ShieldCheck }
