/* Connect panel: URL / stdio command, transport, proxy, token, auth
 * state, recents, bookmark + share. Mirrors v1 behaviour exactly:
 * manual token wins and never redirects; share links only prefill. */

import { useState } from 'react'
import { BookmarkPlus, ChevronDown, Link2, Play, Plug, PlugZap, TerminalSquare } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useApp } from '@/features/session/app-context'
import type { SessionState, TransportKind } from '@/features/session/session-state'
import { isExtension } from '@/extension/runtime'
import { copyText, hostOf } from '@/lib/format'
import { cn } from '@/lib/utils'

const TRANSPORT_OPTIONS: { value: TransportKind; label: string }[] = [
  { value: 'auto', label: 'Auto (Streamable HTTP, SSE fallback)' },
  { value: 'streamable', label: 'Streamable HTTP' },
  { value: 'sse', label: 'Legacy SSE' },
  {
    value: 'stdio',
    label: isExtension ? 'stdio (not available in extension)' : 'stdio (local command via proxy)',
  },
]

export function ConnectPanel({ session }: { session: SessionState }) {
  const app = useApp()
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [bookmarkOpen, setBookmarkOpen] = useState(false)
  const [bookmarkName, setBookmarkName] = useState('')
  const form = session.form
  const connecting = session.status === 'connecting'
  const connected = session.status === 'connected'
  const isStdio = form.transport === 'stdio'

  const stored = form.url.trim() ? app.oauth.getStoredToken(form.url.trim()) : null
  const expiryText = (() => {
    if (!stored?.expires_at) return ''
    const mins = Math.round((stored.expires_at - Date.now()) / 60000)
    if (mins <= 0) return ' · token expired'
    return ` · expires in ~${mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`}`
  })()

  const onConnectClick = () => {
    if (connected) app.disconnect(session.id)
    else void app.connect(session.id)
  }

  return (
    <Card className="py-4">
      <CardContent className="space-y-3 px-4 sm:px-6">
        {isStdio && isExtension ? (
          <div className="border-amber-signal/40 bg-amber-signal/10 space-y-2 rounded-md border px-3 py-2.5 text-sm">
            <p className="flex items-center gap-2 font-medium">
              <TerminalSquare className="size-4" /> stdio is not available in the extension
            </p>
            <p className="text-muted-foreground">
              Browsers cannot spawn processes, so the extension cannot run a local command.
              Use the{' '}
              <a
                className="underline underline-offset-4"
                href="https://parthdedaniya.github.io/mcp-inspector/"
                target="_blank"
                rel="noreferrer"
              >
                web version
              </a>{' '}
              with a self-hosted proxy for stdio servers — or expose this server over HTTP and
              connect to it directly here, localhost included.
            </p>
            <Button
              type="button"
              variant="outline"
              className="border-signal-line bg-signal-dim text-signal hover:bg-signal-dim hover:text-signal"
              disabled={connecting}
              onClick={() => void app.connect(session.id, { transport: 'demo' })}
            >
              <Play /> Demo server
            </Button>
          </div>
        ) : isStdio ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              aria-label="stdio command"
              placeholder="command, e.g. npx"
              className="font-mono text-[13px] sm:max-w-44"
              value={form.stdioCommand}
              onChange={(e) => app.patchForm(session.id, { stdioCommand: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && onConnectClick()}
            />
            <Input
              aria-label="stdio arguments"
              placeholder="args, e.g. -y @modelcontextprotocol/server-filesystem /tmp"
              className="flex-1 font-mono text-[13px]"
              value={form.stdioArgs}
              onChange={(e) => app.patchForm(session.id, { stdioArgs: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && onConnectClick()}
            />
            <ConnectButtons session={session} onConnectClick={onConnectClick} />
          </div>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              aria-label="MCP server URL"
              placeholder={
                isExtension
                  ? 'http://localhost:3000/mcp or https://your-server.example.com/mcp'
                  : 'https://your-mcp-server.example.com/mcp'
              }
              className="flex-1 font-mono text-[13px]"
              value={form.url}
              onChange={(e) => app.patchForm(session.id, { url: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && onConnectClick()}
            />
            <ConnectButtons session={session} onConnectClick={onConnectClick} />
          </div>
        )}

        {(stored || form.token.trim()) && !isStdio && (
          <div className="border-signal-line bg-signal-dim flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
            <span className="text-signal font-medium break-all">
              {stored
                ? `Signed in to ${hostOf(form.url.trim())}${expiryText}`
                : 'Access token set'}
            </span>
            <span className="ml-auto flex gap-2">
              {stored?.refresh_token && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => void app.refreshToken(session.id)}
                >
                  Refresh token
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => app.signOut(session.id)}
              >
                Sign out
              </Button>
            </span>
          </div>
        )}

        {app.recents.length > 0 && !isStdio && (
          <div className="flex flex-wrap gap-1.5" aria-label="Recent servers">
            {app.recents.map((r) => (
              <Button
                key={r.url}
                type="button"
                variant="outline"
                size="sm"
                title={r.transport}
                className="h-7 max-w-full rounded-full px-2.5 font-mono text-xs"
                onClick={() =>
                  app.patchForm(session.id, {
                    url: r.url,
                    transport: (r.transport as TransportKind) || 'auto',
                  })
                }
              >
                <span className="truncate">{r.url}</span>
              </Button>
            ))}
          </div>
        )}

        {isExtension && !isStdio && (
          <p className="text-muted-foreground text-xs">
            Direct connection — no proxy, no CORS, localhost works. Chrome will ask permission
            for the server origin you enter.
          </p>
        )}

        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
          <div className="flex flex-wrap items-center gap-2">
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="text-muted-foreground">
                <ChevronDown className={cn('transition-transform', advancedOpen && 'rotate-180')} />
                Connection options
              </Button>
            </CollapsibleTrigger>
            <span className="ml-auto flex gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (!form.url.trim()) {
                    toast('Enter a server URL first.')
                    return
                  }
                  setBookmarkName(hostOf(form.url.trim()))
                  setBookmarkOpen(true)
                }}
              >
                <BookmarkPlus /> Bookmark server
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={async () => {
                  if (!form.url.trim()) {
                    toast('Enter a server URL first.')
                    return
                  }
                  await copyText(app.shareLinkFor(session.id))
                  toast('Share link copied — it prefills, never auto-connects')
                }}
              >
                <Link2 /> Copy share link
              </Button>
            </span>
          </div>
          <CollapsibleContent className="space-y-3 pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`transport-${session.id}`}>Transport</Label>
                <Select
                  value={form.transport === 'demo' ? 'auto' : form.transport}
                  onValueChange={(v) =>
                    app.patchForm(session.id, { transport: v as TransportKind })
                  }
                >
                  <SelectTrigger id={`transport-${session.id}`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TRANSPORT_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {!isExtension && (
                <div className="space-y-1.5">
                  <Label htmlFor={`proxy-${session.id}`}>
                    Proxy URL{' '}
                    <span className="text-muted-foreground font-normal">
                      (routes requests past CORS)
                    </span>
                  </Label>
                  <Input
                    id={`proxy-${session.id}`}
                    placeholder="https://mcp-inspector-proxy.onrender.com"
                    className="font-mono text-[13px]"
                    value={form.proxyUrl}
                    onChange={(e) => app.patchForm(session.id, { proxyUrl: e.target.value })}
                  />
                </div>
              )}
              {!isStdio && (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor={`token-${session.id}`}>
                    Access token{' '}
                    <span className="text-muted-foreground font-normal">
                      (optional — or leave empty and Connect to sign in via OAuth)
                    </span>
                  </Label>
                  <Input
                    id={`token-${session.id}`}
                    type="password"
                    autoComplete="off"
                    placeholder="Bearer token"
                    className="font-mono text-[13px]"
                    value={form.token}
                    onChange={(e) => app.patchForm(session.id, { token: e.target.value })}
                  />
                </div>
              )}
              {isStdio && !isExtension && (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor={`stdio-env-${session.id}`}>
                    Environment variables{' '}
                    <span className="text-muted-foreground font-normal">(one KEY=value per line)</span>
                  </Label>
                  <Textarea
                    id={`stdio-env-${session.id}`}
                    rows={3}
                    placeholder={'API_KEY=...\nDEBUG=1'}
                    className="font-mono text-[13px]"
                    value={form.stdioEnv}
                    onChange={(e) => app.patchForm(session.id, { stdioEnv: e.target.value })}
                  />
                </div>
              )}
            </div>

            {isStdio && !isExtension && (
              <div className="border-amber-signal/40 bg-amber-signal/10 space-y-2 rounded-md border px-3 py-2.5 text-sm">
                <p className="flex items-center gap-2 font-medium">
                  <TerminalSquare className="size-4" /> stdio needs a self-hosted proxy
                </p>
                <p className="text-muted-foreground">
                  Browsers cannot spawn processes, and the public proxy will not run arbitrary
                  commands for anonymous users. Run the proxy on your own machine with stdio
                  enabled, then point the Proxy URL above at it:
                </p>
                <pre className="overflow-x-auto rounded bg-black/30 p-2 font-mono text-xs">
                  {`git clone https://github.com/parthdedaniya/mcp-inspector\ncd mcp-inspector/server && npm install\nALLOW_STDIO=1 npm start   # listens on http://localhost:3000`}
                </pre>
                <p className="text-muted-foreground">
                  Then set Proxy URL to <code className="font-mono">http://localhost:3000</code>{' '}
                  and connect. The command runs on your machine, as you.
                </p>
              </div>
            )}
          </CollapsibleContent>
        </Collapsible>

        {session.connectError && (
          <div
            role="alert"
            className="border-destructive/40 bg-destructive/10 rounded-md border px-3 py-2.5 text-sm whitespace-pre-wrap"
          >
            <strong>Could not connect.</strong>
            {'\n'}
            {session.connectError}
          </div>
        )}

        {session.cachedLists && session.status !== 'connected' && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="outline" className="border-amber-signal/40 text-amber-signal">
              cached
            </Badge>
            <span className="text-muted-foreground">
              Showing cached lists from {new Date(session.cachedLists.ts).toLocaleString()} —
              connect to refresh.
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              disabled={connecting}
              onClick={() => void app.connect(session.id)}
            >
              Connect
            </Button>
          </div>
        )}
      </CardContent>

      <Dialog open={bookmarkOpen} onOpenChange={setBookmarkOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Bookmark server</DialogTitle>
            <DialogDescription className="break-all">{form.url.trim()}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="bookmark-name">Name</Label>
            <Input
              id="bookmark-name"
              value={bookmarkName}
              onChange={(e) => setBookmarkName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  app.bookmarkCurrent(session.id, bookmarkName)
                  setBookmarkOpen(false)
                }
              }}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBookmarkOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                app.bookmarkCurrent(session.id, bookmarkName)
                setBookmarkOpen(false)
              }}
            >
              Save bookmark
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}

function ConnectButtons({
  session,
  onConnectClick,
}: {
  session: SessionState
  onConnectClick: () => void
}) {
  const app = useApp()
  const connecting = session.status === 'connecting'
  const connected = session.status === 'connected'
  return (
    <div className="flex gap-2">
      <Button
        type="button"
        className="flex-1 sm:flex-none sm:px-6"
        disabled={connecting}
        onClick={onConnectClick}
      >
        {connected ? <PlugZap /> : <Plug />}
        {connecting ? 'Connecting…' : connected ? 'Disconnect' : 'Connect'}
      </Button>
      <Button
        type="button"
        variant="outline"
        className="border-signal-line bg-signal-dim text-signal hover:bg-signal-dim hover:text-signal"
        disabled={connecting}
        onClick={() => void app.connect(session.id, { transport: 'demo' })}
      >
        <Play /> Demo server
      </Button>
    </div>
  )
}
