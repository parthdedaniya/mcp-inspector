/* Settings dialog: environments ({{var}} substitution), per-server
 * custom headers (masked, never logged), and client roots. */

import { useEffect, useState } from 'react'
import { Eye, EyeOff, FolderRoot, Layers, Plus, Settings2, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useApp } from '@/features/session/app-context'
import type { Environment, HeaderRow, RootEntry } from '@/lib/storage'

export function SettingsDialog() {
  const app = useApp()
  return (
    <Dialog open={app.settingsOpen} onOpenChange={app.setSettingsOpen}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Settings2 className="text-signal size-5" /> Settings
          </DialogTitle>
          <DialogDescription>
            Environments, custom headers and roots — stored only in this browser.
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="environments">
          <TabsList className="w-full">
            <TabsTrigger value="environments">
              <Layers /> Environments
            </TabsTrigger>
            <TabsTrigger value="headers">Custom headers</TabsTrigger>
            <TabsTrigger value="roots">
              <FolderRoot /> Roots
            </TabsTrigger>
          </TabsList>
          <TabsContent value="environments" className="pt-4">
            <EnvironmentsEditor />
          </TabsContent>
          <TabsContent value="headers" className="pt-4">
            <HeadersEditor />
          </TabsContent>
          <TabsContent value="roots" className="pt-4">
            <RootsEditor />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}

/* ------------------------------------------------------------------ */

function EnvironmentsEditor() {
  const app = useApp()
  const [editingId, setEditingId] = useState<string | null>(null)
  const editing = app.environments.find((e) => e.id === editingId) ?? null

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        Named variable sets. Use <code className="font-mono">{'{{var}}'}</code> in the server
        URL, custom headers and tool arguments — the active environment substitutes values at
        connect/call time.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="active-env">Active environment</Label>
        <Select
          value={app.activeEnvironment?.id || 'none'}
          onValueChange={(v) => app.setActiveEnvironmentId(v === 'none' ? '' : v)}
        >
          <SelectTrigger id="active-env" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">None</SelectItem>
            {app.environments.map((e) => (
              <SelectItem key={e.id} value={e.id}>
                {e.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={() => {
            const env: Environment = {
              id: `env-${Date.now()}`,
              name: `Environment ${app.environments.length + 1}`,
              vars: {},
            }
            app.saveEnvironment(env)
            setEditingId(env.id)
          }}
        >
          <Plus /> New environment
        </Button>
      </div>

      {!app.environments.length && (
        <p className="text-muted-foreground text-sm">
          No environments yet — create dev / staging / prod sets to switch servers and tokens
          in one click.
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {app.environments.map((e) => (
          <Button
            key={e.id}
            type="button"
            variant={editingId === e.id ? 'secondary' : 'outline'}
            size="sm"
            onClick={() => setEditingId(e.id)}
          >
            {e.name}
            {app.activeEnvironment?.id === e.id && (
              <span className="bg-signal size-1.5 rounded-full" aria-label="active" />
            )}
          </Button>
        ))}
      </div>

      {editing && (
        <EnvironmentForm
          key={editing.id}
          env={editing}
          onSave={(env) => {
            app.saveEnvironment(env)
            toast(`Saved environment ${env.name}`)
          }}
          onDelete={() => {
            app.deleteEnvironment(editing.id)
            setEditingId(null)
            toast(`Deleted environment ${editing.name}`)
          }}
        />
      )}
    </div>
  )
}

function EnvironmentForm({
  env,
  onSave,
  onDelete,
}: {
  env: Environment
  onSave: (env: Environment) => void
  onDelete: () => void
}) {
  const [name, setName] = useState(env.name)
  const [rows, setRows] = useState<{ key: string; value: string }[]>(
    Object.entries(env.vars).map(([key, value]) => ({ key, value })),
  )

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <Input
          aria-label="Environment name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="max-w-56"
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-destructive ml-auto"
          onClick={onDelete}
        >
          <Trash2 /> Delete
        </Button>
      </div>
      {rows.map((row, i) => (
        <div key={i} className="flex gap-2">
          <Input
            aria-label="Variable name"
            placeholder="name"
            className="font-mono text-[13px]"
            value={row.key}
            onChange={(e) =>
              setRows((prev) => prev.map((r, j) => (j === i ? { ...r, key: e.target.value } : r)))
            }
          />
          <Input
            aria-label="Variable value"
            placeholder="value"
            className="font-mono text-[13px]"
            value={row.value}
            onChange={(e) =>
              setRows((prev) => prev.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)))
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Remove variable"
            className="text-destructive shrink-0"
            onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
          >
            <X />
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRows((prev) => [...prev, { key: '', value: '' }])}
        >
          <Plus /> Add variable
        </Button>
        <Button
          type="button"
          size="sm"
          className="ml-auto"
          onClick={() => {
            const vars: Record<string, string> = {}
            for (const r of rows) if (r.key.trim()) vars[r.key.trim()] = r.value
            onSave({ ...env, name: name.trim() || env.name, vars })
          }}
        >
          Save environment
        </Button>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */

function HeadersEditor() {
  const app = useApp()
  const [serverUrl, setServerUrl] = useState(app.active.form.url.trim())
  const [rows, setRows] = useState<HeaderRow[]>([])
  const [revealed, setRevealed] = useState<Set<number>>(new Set())

  useEffect(() => {
    setRows(app.customHeaders[serverUrl] || [])
    setRevealed(new Set())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverUrl])

  const knownServers = Object.keys(app.customHeaders)

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        Extra headers sent with every request to a server (e.g. an API key header). Values are
        masked here, never written to the log, and exported calls use placeholders. Supports{' '}
        <code className="font-mono">{'{{var}}'}</code> substitution.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="headers-server">Server URL</Label>
        <Input
          id="headers-server"
          placeholder="https://your-mcp-server.example.com/mcp"
          className="font-mono text-[13px]"
          value={serverUrl}
          onChange={(e) => setServerUrl(e.target.value.trim())}
          list="headers-known-servers"
        />
        <datalist id="headers-known-servers">
          {knownServers.map((u) => (
            <option key={u} value={u} />
          ))}
        </datalist>
      </div>
      {rows.map((row, i) => (
        <div key={i} className="flex gap-2">
          <Input
            aria-label="Header name"
            placeholder="X-Api-Key"
            className="font-mono text-[13px]"
            value={row.key}
            onChange={(e) =>
              setRows((prev) => prev.map((r, j) => (j === i ? { ...r, key: e.target.value } : r)))
            }
          />
          <div className="relative flex-1">
            <Input
              aria-label="Header value"
              placeholder="value"
              type={revealed.has(i) ? 'text' : 'password'}
              autoComplete="off"
              className="pr-9 font-mono text-[13px]"
              value={row.value}
              onChange={(e) =>
                setRows((prev) => prev.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)))
              }
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={revealed.has(i) ? 'Hide value' : 'Show value'}
              className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
              onClick={() =>
                setRevealed((prev) => {
                  const next = new Set(prev)
                  if (next.has(i)) next.delete(i)
                  else next.add(i)
                  return next
                })
              }
            >
              {revealed.has(i) ? <EyeOff /> : <Eye />}
            </Button>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Remove header"
            className="text-destructive shrink-0"
            onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
          >
            <X />
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRows((prev) => [...prev, { key: '', value: '' }])}
        >
          <Plus /> Add header
        </Button>
        <Button
          type="button"
          size="sm"
          className="ml-auto"
          disabled={!serverUrl}
          onClick={() => {
            app.setCustomHeaders(serverUrl, rows.filter((r) => r.key.trim()))
            toast('Custom headers saved')
          }}
        >
          Save headers
        </Button>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */

function RootsEditor() {
  const app = useApp()
  const [rows, setRows] = useState<RootEntry[]>(app.roots)

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        Roots are returned when a server asks <code className="font-mono">roots/list</code> —
        typically the workspace folders the server may access.
      </p>
      {rows.map((row, i) => (
        <div key={i} className="flex gap-2">
          <Input
            aria-label="Root URI"
            placeholder="file:///home/you/project"
            className="flex-[2] font-mono text-[13px]"
            value={row.uri}
            onChange={(e) =>
              setRows((prev) => prev.map((r, j) => (j === i ? { ...r, uri: e.target.value } : r)))
            }
          />
          <Input
            aria-label="Root name"
            placeholder="name (optional)"
            className="flex-1"
            value={row.name || ''}
            onChange={(e) =>
              setRows((prev) => prev.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Remove root"
            className="text-destructive shrink-0"
            onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
          >
            <X />
          </Button>
        </div>
      ))}
      <Separator />
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRows((prev) => [...prev, { uri: '', name: '' }])}
        >
          <Plus /> Add root
        </Button>
        <Button
          type="button"
          size="sm"
          className="ml-auto"
          onClick={() => {
            app.setRoots(
              rows
                .filter((r) => r.uri.trim())
                .map((r) => ({ uri: r.uri.trim(), ...(r.name?.trim() ? { name: r.name.trim() } : {}) })),
            )
            toast('Roots saved')
          }}
        >
          Save roots
        </Button>
      </div>
    </div>
  )
}
