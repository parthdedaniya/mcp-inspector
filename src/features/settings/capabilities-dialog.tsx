/* Server capability inspector: the initialize result (protocol,
 * serverInfo, capabilities tree, instructions) and the client
 * capabilities this app sent. */

import { Info } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Separator } from '@/components/ui/separator'
import { JsonTree } from '@/components/json-view'
import { useApp } from '@/features/session/app-context'
import { APP_NAME, APP_VERSION, CLIENT_CAPABILITIES } from '@/lib/mcp-client'

export function CapabilitiesDialog() {
  const app = useApp()
  const session = app.sessions.find((s) => s.id === app.capabilitiesSessionId) ?? null
  const info = session?.info

  return (
    <Dialog
      open={!!session}
      onOpenChange={(open) => {
        if (!open) app.setCapabilitiesSessionId(null)
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Info className="text-signal size-5" /> Capabilities
          </DialogTitle>
          <DialogDescription>
            What the server declared in its <code className="font-mono">initialize</code>{' '}
            result, and what this client sent.
          </DialogDescription>
        </DialogHeader>

        {info && (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground text-xs">Server</dt>
                <dd className="font-medium">{info.serverInfo.name}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-xs">Version</dt>
                <dd className="font-mono text-[13px]">{info.serverInfo.version || '—'}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-xs">Protocol</dt>
                <dd className="font-mono text-[13px]">{info.protocolVersion}</dd>
              </div>
              <div className="col-span-2 sm:col-span-3">
                <dt className="text-muted-foreground text-xs">Session</dt>
                <dd className="font-mono text-[13px] break-all">{info.sessionId || '—'}</dd>
              </div>
            </dl>

            {info.instructions && (
              <div className="space-y-1">
                <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                  Instructions
                </p>
                <pre className="bg-muted/40 rounded-md border p-3 font-mono text-[13px] whitespace-pre-wrap">
                  {info.instructions}
                </pre>
              </div>
            )}

            <div className="space-y-1.5">
              <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                Server capabilities
              </p>
              <div className="flex flex-wrap gap-1.5">
                {Object.keys(info.capabilities || {}).map((c) => (
                  <Badge key={c} variant="secondary" className="font-mono text-[11px]">
                    {c}
                  </Badge>
                ))}
              </div>
              <JsonTree value={info.capabilities} />
            </div>

            <Separator />

            <div className="space-y-1.5">
              <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                Client capabilities sent ({APP_NAME} {APP_VERSION})
              </p>
              <JsonTree value={CLIENT_CAPABILITIES} />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
