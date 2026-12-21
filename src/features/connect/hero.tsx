/* First-run hero + connected server info card. */

import { Braces, FileText, Info, MessageSquareText, Play, RefreshCw, Unplug, Wrench, Zap } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { useApp } from '@/features/session/app-context'
import type { SessionState } from '@/features/session/session-state'
import { APP_VERSION } from '@/lib/mcp-client'
import { cn } from '@/lib/utils'

export function Hero({ session }: { session: SessionState }) {
  const app = useApp()
  return (
    <Card className="py-0">
      <CardContent className="px-4 py-8 sm:px-8">
        <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          Postman for <span className="text-signal">MCP servers</span>.
        </h2>
        <p className="text-muted-foreground mt-2 max-w-2xl text-sm leading-relaxed sm:text-base">
          Connect to any Model Context Protocol server, browse its tools, resources and
          prompts, call tools with schema-generated forms, and inspect the raw JSON-RPC
          traffic — including sampling and elicitation requests the server sends back.
        </p>

        <HandshakeDiagram />

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Button
            size="lg"
            className="px-6 text-base"
            disabled={session.status === 'connecting'}
            onClick={() => void app.connect(session.id, { transport: 'demo' })}
          >
            <Play /> Try the demo server
          </Button>
          <p className="text-muted-foreground text-sm">
            No server handy? The demo runs entirely in this page.
          </p>
        </div>

        <div className="text-muted-foreground mt-8 grid gap-3 text-sm sm:grid-cols-3">
          <Feature icon={Wrench} title="Tools" text="Schema forms with $ref, nested objects, arrays and free-form editors." />
          <Feature icon={FileText} title="Resources" text="Read resources and expand URI templates with variables." />
          <Feature icon={MessageSquareText} title="Prompts" text="Fill prompt arguments and preview the rendered messages." />
        </div>
        <p className="text-muted-foreground/70 mt-6 text-xs">
          Press <kbd className="bg-muted rounded border px-1 font-mono">Ctrl/⌘ K</kbd> for the
          command palette. Version {APP_VERSION}.
        </p>
      </CardContent>
    </Card>
  )
}

function Feature({
  icon: Icon,
  title,
  text,
}: {
  icon: typeof Wrench
  title: string
  text: string
}) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-foreground flex items-center gap-2 font-medium">
        <Icon className="text-signal size-4" /> {title}
      </p>
      <p className="mt-1 leading-relaxed">{text}</p>
    </div>
  )
}

function HandshakeDiagram() {
  return (
    <svg
      viewBox="0 0 560 120"
      role="img"
      aria-label="Diagram: client and server exchange initialize, tools/list and tools/call messages"
      className="mt-6 w-full max-w-xl"
    >
      <rect x="10" y="35" width="110" height="50" rx="10" className="fill-secondary stroke-border" />
      <text x="65" y="64" textAnchor="middle" className="fill-foreground font-mono text-[12px] font-bold tracking-widest">
        CLIENT
      </text>
      <rect x="440" y="35" width="110" height="50" rx="10" className="fill-secondary stroke-border" />
      <text x="495" y="64" textAnchor="middle" className="fill-foreground font-mono text-[12px] font-bold tracking-widest">
        SERVER
      </text>
      {[
        { y: 30, label: 'initialize', dir: 1 },
        { y: 60, label: 'tools/list', dir: 1 },
        { y: 90, label: 'tools/call', dir: 1 },
      ].map(({ y, label }) => (
        <g key={label}>
          <line x1="130" y1={y} x2="425" y2={y} stroke="var(--signal)" strokeWidth="1.5" opacity="0.75" />
          <path d={`M425 ${y} l-8 -4 v8 z`} fill="var(--signal)" />
          <text x="277" y={y - 6} textAnchor="middle" className="fill-muted-foreground font-mono text-[11px]">
            {label}
          </text>
        </g>
      ))}
    </svg>
  )
}

export function ServerInfoCard({ session }: { session: SessionState }) {
  const app = useApp()
  const info = session.info
  if (!info) return null
  const caps = Object.keys(info.capabilities || {})

  return (
    <Card className="py-4">
      <CardContent className="space-y-3 px-4 sm:px-6">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold">{info.serverInfo.name}</h2>
            <p className="text-muted-foreground font-mono text-xs break-all">
              {session.kind === 'demo'
                ? 'built-in demo server'
                : session.kind === 'stdio'
                  ? session.serverUrl
                  : session.serverUrl}
            </p>
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void app.ping(session.id)}>
              <Zap /> Ping
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(session.listsChanged && 'border-signal text-signal')}
              onClick={() => void app.refreshLists(session.id)}
            >
              <RefreshCw /> Refresh lists
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => app.setCapabilitiesSessionId(session.id)}
            >
              <Info /> Capabilities
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => app.disconnect(session.id)}>
              <Unplug /> Disconnect
            </Button>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
          <InfoItem label="Version" value={info.serverInfo.version || '—'} />
          <InfoItem label="Protocol" value={info.protocolVersion || '—'} />
          <InfoItem label="Session" value={info.sessionId || '—'} />
          <InfoItem
            label="Exposes"
            value={`${info.tools.length} tools · ${info.resources.length} resources · ${info.prompts.length} prompts`}
          />
        </dl>

        <div className="flex flex-wrap items-center gap-1.5">
          {caps.length ? (
            caps.map((c) => (
              <Badge key={c} variant="secondary" className="font-mono text-[11px]">
                <Braces className="size-3" /> {c}
              </Badge>
            ))
          ) : (
            <Badge variant="outline">no capabilities reported</Badge>
          )}
          {session.pingInfo && (
            <span className="text-muted-foreground ml-2 font-mono text-xs">{session.pingInfo}</span>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-mono text-[13px] [overflow-wrap:anywhere]">{value}</dd>
    </div>
  )
}
