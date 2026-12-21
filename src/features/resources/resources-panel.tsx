/* Resources tab: direct resources + URI templates with variable
 * inputs. Reading renders contents with copy/download. */

import { Fragment, useMemo, useState } from 'react'
import { Download, FileText, Link2, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { BlockWithCopy, CopyButton, JsonHighlight, TextBlock } from '@/components/json-view'
import { useApp } from '@/features/session/app-context'
import { sessionLists, type SessionState } from '@/features/session/session-state'
import { useIsWorkbench } from '@/hooks/use-media-query'
import { explainError, type McpResource, type McpResourceTemplate } from '@/lib/mcp-client'
import { downloadFile } from '@/lib/format'
import { expandUriTemplate, uriTemplateVars } from '@/lib/schema'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'

interface ReadState {
  uri: string
  contents: { uri?: string; mimeType?: string; text?: string; blob?: string }[] | null
  error: string | null
  loading: boolean
}

export function ResourcesPanel({ session }: { session: SessionState }) {
  const app = useApp()
  const isWorkbench = useIsWorkbench()
  const [query, setQuery] = useState('')
  const [read, setRead] = useState<ReadState | null>(null)
  const { resources, resourceTemplates, fromCache } = sessionLists(session)

  const shown = useMemo(() => {
    const q = query.toLowerCase()
    return resources.filter(
      (r) => !q || r.uri.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q),
    )
  }, [resources, query])

  const doRead = async (uri: string) => {
    if (!isWorkbench && read?.uri === uri && !read.loading) {
      setRead(null)
      app.patchSession(session.id, { selectedResource: null })
      return
    }
    app.patchSession(session.id, { selectedResource: uri })
    setRead({ uri, contents: null, error: null, loading: true })
    try {
      const res = await app.readResource(session.id, uri)
      setRead({ uri, contents: res?.contents || [], error: null, loading: false })
    } catch (e) {
      setRead({
        uri,
        contents: null,
        error: explainError(e, !!session.form.proxyUrl.trim()),
        loading: false,
      })
    }
  }

  if (!resources.length && !resourceTemplates.length) {
    return <p className="text-muted-foreground py-6 text-sm">This server exposes no resources.</p>
  }

  const detail = read ? (
    <ResourceDetail session={session} read={read} />
  ) : (
    <div className="text-muted-foreground flex min-h-48 items-center justify-center rounded-lg border border-dashed p-6 text-sm">
      Select a resource to read it.
    </div>
  )

  const list = (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="relative">
          <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            aria-label="Search resources"
            placeholder="Search resources…"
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
        {!resources.length && (
          <p className="text-muted-foreground text-sm">No direct resources.</p>
        )}
        {resources.length > 0 && !shown.length && (
          <p className="text-muted-foreground text-sm">No resources match “{query}”.</p>
        )}
        <div className="space-y-1.5">
          {shown.map((r) => (
            <Fragment key={r.uri}>
              <ResourceRow
                resource={r}
                active={read?.uri === r.uri}
                onClick={() => void doRead(r.uri)}
              />
              {!isWorkbench && read?.uri === r.uri && detail}
            </Fragment>
          ))}
        </div>
      </div>

      {resourceTemplates.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-muted-foreground flex items-center gap-2 text-xs font-medium tracking-wide uppercase">
            <Link2 className="size-3.5" /> Resource templates
          </h4>
          {resourceTemplates.map((t) => (
            <TemplateRow
              key={t.uriTemplate}
              template={t}
              activeUri={read?.uri}
              onRead={(uri) => void doRead(uri)}
              inlineDetail={!isWorkbench ? detail : null}
            />
          ))}
        </div>
      )}
    </div>
  )

  if (!isWorkbench) return list
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(280px,380px)_1fr]">
      <ScrollArea className="h-[min(720px,calc(100vh-320px))] pr-2">{list}</ScrollArea>
      <div className="min-w-0">{detail}</div>
    </div>
  )
}

function ResourceRow({
  resource,
  active,
  onClick,
}: {
  resource: McpResource
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-expanded={active}
      onClick={onClick}
      className={cn(
        'hover:border-signal-line hover:bg-accent/50 w-full rounded-lg border px-3 py-2.5 text-left transition-colors',
        active && 'border-signal-line bg-signal-dim',
      )}
    >
      <span className="flex items-center gap-2">
        <FileText className="text-signal size-4 shrink-0" />
        <span className="font-mono text-sm font-medium break-all">
          {resource.name || resource.uri}
        </span>
      </span>
      <span className="text-muted-foreground mt-1 block font-mono text-xs break-all">
        {resource.uri}
        {resource.mimeType ? ` · ${resource.mimeType}` : ''}
      </span>
      {resource.description && (
        <span className="text-muted-foreground mt-1 line-clamp-2 block text-sm">
          {resource.description}
        </span>
      )}
    </button>
  )
}

function TemplateRow({
  template,
  activeUri,
  onRead,
  inlineDetail,
}: {
  template: McpResourceTemplate
  activeUri?: string
  onRead: (uri: string) => void
  inlineDetail: React.ReactNode
}) {
  const vars = uriTemplateVars(template.uriTemplate)
  const [values, setValues] = useState<Record<string, string>>({})
  const uri = expandUriTemplate(template.uriTemplate, values)
  const complete = vars.every((v) => values[v]?.trim())

  return (
    <div className="space-y-2 rounded-lg border px-3 py-2.5">
      <p className="font-mono text-sm font-medium break-all">
        {template.name || template.uriTemplate}
      </p>
      <p className="text-muted-foreground font-mono text-xs break-all">
        {template.uriTemplate}
        {template.mimeType ? ` · ${template.mimeType}` : ''}
      </p>
      {template.description && (
        <p className="text-muted-foreground text-sm">{template.description}</p>
      )}
      {vars.map((v) => (
        <div key={v} className="flex items-center gap-2">
          <Label htmlFor={`tpl-${template.uriTemplate}-${v}`} className="w-24 shrink-0 font-mono text-xs">
            {`{${v}}`}
          </Label>
          <Input
            id={`tpl-${template.uriTemplate}-${v}`}
            className="h-8 font-mono text-[13px]"
            placeholder={v}
            value={values[v] || ''}
            onChange={(e) => setValues((prev) => ({ ...prev, [v]: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && complete) onRead(uri)
            }}
          />
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" disabled={!complete} onClick={() => onRead(uri)}>
          Read
        </Button>
        <span className="text-muted-foreground truncate font-mono text-xs">{uri}</span>
      </div>
      {inlineDetail && activeUri === uri && inlineDetail}
    </div>
  )
}

function ResourceDetail({ session, read }: { session: SessionState; read: ReadState }) {
  void session
  return (
    <section aria-label={`Resource ${read.uri}`} className="space-y-3 rounded-lg border p-4">
      <h3 className="font-mono text-sm font-semibold break-all">{read.uri}</h3>
      {read.loading && (
        <div className="space-y-2">
          <p className="text-muted-foreground text-sm">Reading…</p>
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}
      {read.error && (
        <div role="alert" className="border-destructive/40 bg-destructive/10 rounded-md border px-3 py-2.5 text-sm">
          {read.error}
        </div>
      )}
      {read.contents && !read.contents.length && (
        <p className="text-muted-foreground text-sm">Resource returned no content.</p>
      )}
      {read.contents?.map((c, i) => (
        <div key={i} className="space-y-1.5">
          <p className="text-muted-foreground font-mono text-xs break-all">
            {c.uri || read.uri}
            {c.mimeType ? ` · ${c.mimeType}` : ''}
          </p>
          {c.text !== undefined ? (
            <BlockWithCopy text={c.text}>
              <TextBlock text={c.text} />
            </BlockWithCopy>
          ) : c.blob ? (
            <div className="space-y-2">
              {(c.mimeType || '').startsWith('image/') && (
                <img
                  alt={read.uri}
                  className="max-h-80 rounded-md border"
                  src={`data:${c.mimeType};base64,${c.blob}`}
                />
              )}
              <p className="text-muted-foreground text-sm">
                Binary content ({c.mimeType || 'unknown type'}, {Math.round(c.blob.length * 0.75)} bytes)
              </p>
            </div>
          ) : (
            <BlockWithCopy text={JSON.stringify(c, null, 2)}>
              <JsonHighlight value={c} truncNote="Truncated — showing the first ~200 KB." />
            </BlockWithCopy>
          )}
        </div>
      ))}
      {read.contents && read.contents.length > 0 && (
        <div className="flex gap-2">
          <CopyButton
            label="Copy content"
            text={read.contents.map((c) => c.text || '').join('\n')}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => {
              const contents = read.contents!
              const isJson = contents.some((c) => (c.mimeType || '').includes('json'))
              const text = contents
                .map((c) => c.text || JSON.stringify(c, null, 2))
                .join('\n')
              const name =
                'mcp-resource-' +
                (read.uri.split('/').pop() || 'content').replace(/[^A-Za-z0-9._-]/g, '_')
              downloadFile(
                name + (isJson ? '.json' : '.txt'),
                text,
                isJson ? 'application/json' : 'text/plain',
              )
              toast('Resource downloaded')
            }}
          >
            <Download /> Download
          </Button>
        </div>
      )}
    </section>
  )
}
