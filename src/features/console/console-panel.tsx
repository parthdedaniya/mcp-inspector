/* Raw JSON-RPC console: send any method through the live session.
 * Goes through the same client, so it lands in the log like everything
 * else. */

import { useState } from 'react'
import { Send } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { BlockWithCopy, JsonHighlight } from '@/components/json-view'
import { useApp } from '@/features/session/app-context'
import type { SessionState } from '@/features/session/session-state'
import { explainError } from '@/lib/mcp-client'

const COMMON_METHODS = [
  'ping',
  'tools/list',
  'tools/call',
  'resources/list',
  'resources/templates/list',
  'resources/read',
  'prompts/list',
  'prompts/get',
]

const PARAMS_PLACEHOLDERS: Record<string, string> = {
  'tools/call': '{\n  "name": "echo",\n  "arguments": { "message": "hello" }\n}',
  'resources/read': '{\n  "uri": "demo://hello"\n}',
  'prompts/get': '{\n  "name": "summarize",\n  "arguments": { "text": "..." }\n}',
}

export function ConsolePanel({ session }: { session: SessionState }) {
  const app = useApp()
  const [method, setMethod] = useState('ping')
  const [paramsText, setParamsText] = useState('{}')
  const [sending, setSending] = useState(false)
  const [response, setResponse] = useState<{ ok: boolean; value: unknown; ms: number } | null>(null)

  const send = async () => {
    if (session.status !== 'connected') {
      toast('Not connected — tap Connect first.')
      return
    }
    let params: Record<string, unknown> = {}
    const raw = paramsText.trim()
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          toast('Params must be a JSON object.')
          return
        }
        params = parsed
      } catch (e) {
        toast(`Invalid JSON: ${e instanceof Error ? e.message : e}`)
        return
      }
    }
    setSending(true)
    setResponse(null)
    const t0 = performance.now()
    try {
      const value = await app.rawRequest(session.id, method.trim(), params)
      setResponse({ ok: true, value, ms: performance.now() - t0 })
    } catch (e) {
      setResponse({
        ok: false,
        value: explainError(e, !!session.form.proxyUrl.trim()),
        ms: performance.now() - t0,
      })
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        Send any JSON-RPC method through this session. Requests and responses appear in the
        Log tab.
      </p>
      <div className="flex flex-wrap gap-1.5" aria-label="Common methods">
        {COMMON_METHODS.map((m) => (
          <Button
            key={m}
            type="button"
            variant={method === m ? 'secondary' : 'outline'}
            size="sm"
            className="h-7 rounded-full px-2.5 font-mono text-xs"
            onClick={() => {
              setMethod(m)
              if (PARAMS_PLACEHOLDERS[m] && (paramsText.trim() === '{}' || paramsText.trim() === '')) {
                setParamsText(PARAMS_PLACEHOLDERS[m])
              }
            }}
          >
            {m}
          </Button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-[minmax(200px,320px)_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="console-method">Method</Label>
          <Input
            id="console-method"
            className="font-mono text-[13px]"
            value={method}
            onChange={(e) => setMethod(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send()
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="console-params">Params (JSON)</Label>
          <Textarea
            id="console-params"
            rows={5}
            className="font-mono text-[13px]"
            value={paramsText}
            onChange={(e) => setParamsText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send()
            }}
          />
        </div>
      </div>
      <Button type="button" disabled={sending} onClick={() => void send()} className="px-6">
        <Send /> {sending ? 'Sending…' : 'Send request'}
      </Button>

      {response && (
        <div className="space-y-1.5">
          <p className="text-sm font-medium">
            {response.ok ? 'Result' : 'Error'}
            <span className="text-muted-foreground ml-2 font-normal">
              · {Math.round(response.ms)} ms
            </span>
          </p>
          {response.ok ? (
            <BlockWithCopy text={JSON.stringify(response.value, null, 2)}>
              <JsonHighlight value={response.value} />
            </BlockWithCopy>
          ) : (
            <div role="alert" className="border-destructive/40 bg-destructive/10 rounded-md border px-3 py-2.5 text-sm whitespace-pre-wrap">
              {String(response.value)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
