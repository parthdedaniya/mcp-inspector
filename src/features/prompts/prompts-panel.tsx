/* Prompts tab: list + argument form + rendered messages preview. */

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { MessageSquareText, Play, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { BlockWithCopy, JsonHighlight, TextBlock } from '@/components/json-view'
import { SchemaForm, type SchemaFormHandle } from '@/components/schema-form'
import { useApp } from '@/features/session/app-context'
import { sessionLists, type SessionState } from '@/features/session/session-state'
import { useIsWorkbench } from '@/hooks/use-media-query'
import { explainError, type JsonSchema, type McpPrompt } from '@/lib/mcp-client'
import { cn } from '@/lib/utils'

export function PromptsPanel({ session }: { session: SessionState }) {
  const app = useApp()
  const isWorkbench = useIsWorkbench()
  const [query, setQuery] = useState('')
  const { prompts, fromCache } = sessionLists(session)
  const selected = prompts.find((p) => p.name === session.selectedPrompt) ?? null

  const shown = useMemo(() => {
    const q = query.toLowerCase()
    return prompts.filter(
      (p) =>
        !q ||
        p.name.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q),
    )
  }, [prompts, query])

  if (!prompts.length) {
    return <p className="text-muted-foreground py-6 text-sm">This server exposes no prompts.</p>
  }

  const list = (
    <div className="space-y-2">
      <div className="relative">
        <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
        <Input
          aria-label="Search prompts"
          placeholder="Search prompts…"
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
        <p className="text-muted-foreground py-4 text-sm">No prompts match “{query}”.</p>
      )}
      <div className="space-y-1.5">
        {shown.map((p) => (
          <Fragment key={p.name}>
            <button
              type="button"
              aria-expanded={session.selectedPrompt === p.name}
              onClick={() => {
                if (!isWorkbench && session.selectedPrompt === p.name) {
                  app.patchSession(session.id, { selectedPrompt: null })
                } else {
                  app.patchSession(session.id, { selectedPrompt: p.name })
                }
              }}
              className={cn(
                'hover:border-signal-line hover:bg-accent/50 w-full rounded-lg border px-3 py-2.5 text-left transition-colors',
                session.selectedPrompt === p.name && 'border-signal-line bg-signal-dim',
              )}
            >
              <span className="flex items-center gap-2">
                <MessageSquareText className="text-signal size-4 shrink-0" />
                <span className="font-mono text-sm font-medium break-all">{p.name}</span>
              </span>
              {p.description && (
                <span className="text-muted-foreground mt-1 line-clamp-2 block text-sm">
                  {p.description}
                </span>
              )}
            </button>
            {!isWorkbench && selected?.name === p.name && (
              <PromptDetail key={`${session.id}:${p.name}`} session={session} prompt={p} />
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
          <PromptDetail key={`${session.id}:${selected.name}`} session={session} prompt={selected} />
        ) : (
          <div className="text-muted-foreground flex min-h-48 items-center justify-center rounded-lg border border-dashed p-6 text-sm">
            Select a prompt to fill its arguments and preview the messages.
          </div>
        )}
      </div>
    </div>
  )
}

interface PromptMessage {
  role?: string
  content?: { type?: string; text?: string; data?: string; mimeType?: string }
}

function PromptDetail({ session, prompt }: { session: SessionState; prompt: McpPrompt }) {
  const app = useApp()
  const formRef = useRef<SchemaFormHandle>(null)
  const [getting, setGetting] = useState(false)
  const [messages, setMessages] = useState<PromptMessage[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const schema = useMemo<JsonSchema>(() => {
    const properties: Record<string, JsonSchema> = {}
    const required: string[] = []
    for (const arg of prompt.arguments || []) {
      properties[arg.name] = { type: 'string', description: arg.description || '' }
      if (arg.required) required.push(arg.name)
    }
    return { type: 'object', properties, required }
  }, [prompt])

  const onGet = async () => {
    const { values, errors } = formRef.current?.collect() ?? { values: {}, errors: [] }
    if (errors.length) {
      toast(`${errors[0].name}: ${errors[0].msg}`)
      return
    }
    setGetting(true)
    setError(null)
    setMessages(null)
    try {
      const res = await app.getPrompt(session.id, prompt.name, values)
      setMessages((res?.messages as PromptMessage[]) || [])
    } catch (e) {
      setError(explainError(e, !!session.form.proxyUrl.trim()))
    } finally {
      setGetting(false)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault()
        void onGet()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt.name, session.id])

  return (
    <section aria-label={`Prompt ${prompt.name}`} className="space-y-4 rounded-lg border p-4">
      <div>
        <h3 className="font-mono text-base font-semibold break-all">{prompt.name}</h3>
        <p className="text-muted-foreground mt-1 text-sm">{prompt.description || 'No description.'}</p>
      </div>

      <SchemaForm ref={formRef} schema={schema} />

      <Button type="button" disabled={getting} onClick={() => void onGet()} className="px-6">
        <Play /> {getting ? 'Getting…' : 'Get prompt'}
      </Button>

      {getting && (
        <div className="space-y-2">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}
      {error && (
        <div role="alert" className="border-destructive/40 bg-destructive/10 rounded-md border px-3 py-2.5 text-sm">
          {error}
        </div>
      )}
      {messages && !messages.length && (
        <p className="text-muted-foreground text-sm">Prompt returned no messages.</p>
      )}
      {messages?.map((m, i) => (
        <div key={i} className="space-y-1.5">
          <Badge variant="secondary" className="font-mono text-[11px]">
            {m.role || 'user'}
          </Badge>
          {m.content?.type === 'image' && m.content.data ? (
            <img
              alt="Prompt image content"
              className="max-h-80 rounded-md border"
              src={`data:${m.content.mimeType || 'image/png'};base64,${m.content.data}`}
            />
          ) : m.content?.text ? (
            <BlockWithCopy text={m.content.text}>
              <TextBlock text={m.content.text} />
            </BlockWithCopy>
          ) : (
            <BlockWithCopy text={JSON.stringify(m.content, null, 2)}>
              <JsonHighlight value={m.content} />
            </BlockWithCopy>
          )}
        </div>
      ))}
    </section>
  )
}
