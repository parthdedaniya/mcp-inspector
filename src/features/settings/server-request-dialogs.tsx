/* Server-initiated request dialogs: sampling/createMessage and
 * elicitation/create. The server is blocked waiting for the answer —
 * approve/accept resolves the transport promise, reject/decline/cancel
 * answers with the spec-shaped result or a JSON-RPC error. */

import { useRef, useState } from 'react'
import { Bot, ClipboardList } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { JsonHighlight } from '@/components/json-view'
import { SchemaForm, type SchemaFormHandle } from '@/components/schema-form'
import { useApp, type PendingServerRequest } from '@/features/session/app-context'
import type { JsonSchema } from '@/lib/mcp-client'

export function ServerRequestDialogs() {
  const app = useApp()
  const pending = app.pendingRequest
  if (!pending) return null
  return pending.method === 'sampling/createMessage' ? (
    <SamplingDialog key={pending.id} pending={pending} />
  ) : (
    <ElicitationDialog key={pending.id} pending={pending} />
  )
}

interface SamplingMessage {
  role?: string
  content?: { type?: string; text?: string; data?: string; mimeType?: string }
}

function SamplingDialog({ pending }: { pending: PendingServerRequest }) {
  const app = useApp()
  const params = pending.params as {
    messages?: SamplingMessage[]
    systemPrompt?: string
    modelPreferences?: {
      hints?: { name?: string }[]
      intelligencePriority?: number
      speedPriority?: number
      costPriority?: number
    }
    maxTokens?: number
    temperature?: number
  }
  const hintedModel = params.modelPreferences?.hints?.[0]?.name
  const [responseText, setResponseText] = useState('')
  const [model, setModel] = useState(hintedModel || 'manual (typed in MCP Inspector)')
  const [stopReason, setStopReason] = useState('endTurn')

  const approve = () => {
    app.answerPendingRequest({
      role: 'assistant',
      content: { type: 'text', text: responseText },
      model,
      stopReason,
    })
  }

  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bot className="text-signal size-5" /> Sampling request
          </DialogTitle>
          <DialogDescription>
            The server asks your client to run a model completion (
            <code className="font-mono">sampling/createMessage</code>). Review the prompt,
            write the assistant response, then approve — or reject to send an error back.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {params.systemPrompt && (
            <div className="space-y-1">
              <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                System prompt
              </p>
              <pre className="bg-muted/40 rounded-md border p-3 font-mono text-[13px] whitespace-pre-wrap">
                {params.systemPrompt}
              </pre>
            </div>
          )}
          <div className="space-y-2">
            <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              Messages
            </p>
            {(params.messages || []).map((m, i) => (
              <div key={i} className="space-y-1">
                <Badge variant="secondary" className="font-mono text-[11px]">
                  {m.role || 'user'}
                </Badge>
                {m.content?.type === 'image' && m.content.data ? (
                  <img
                    alt="Sampling message image"
                    className="max-h-60 rounded-md border"
                    src={`data:${m.content.mimeType || 'image/png'};base64,${m.content.data}`}
                  />
                ) : (
                  <pre className="bg-muted/40 rounded-md border p-3 font-mono text-[13px] whitespace-pre-wrap">
                    {m.content?.text || JSON.stringify(m.content, null, 2)}
                  </pre>
                )}
              </div>
            ))}
          </div>

          {(params.modelPreferences || params.maxTokens || params.temperature !== undefined) && (
            <div className="flex flex-wrap gap-1.5">
              {hintedModel && <Badge variant="outline">model hint: {hintedModel}</Badge>}
              {params.maxTokens && <Badge variant="outline">maxTokens: {params.maxTokens}</Badge>}
              {params.temperature !== undefined && (
                <Badge variant="outline">temperature: {params.temperature}</Badge>
              )}
              {params.modelPreferences?.intelligencePriority !== undefined && (
                <Badge variant="outline">
                  intelligence: {params.modelPreferences.intelligencePriority}
                </Badge>
              )}
              {params.modelPreferences?.speedPriority !== undefined && (
                <Badge variant="outline">speed: {params.modelPreferences.speedPriority}</Badge>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="sampling-response">Assistant response</Label>
            <Textarea
              id="sampling-response"
              rows={5}
              placeholder="Type the model's reply…"
              value={responseText}
              onChange={(e) => setResponseText(e.target.value)}
              autoFocus
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="sampling-model">Model name reported</Label>
              <Input
                id="sampling-model"
                className="font-mono text-[13px]"
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sampling-stop">Stop reason</Label>
              <Select value={stopReason} onValueChange={setStopReason}>
                <SelectTrigger id="sampling-stop" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="endTurn">endTurn</SelectItem>
                  <SelectItem value="stopSequence">stopSequence</SelectItem>
                  <SelectItem value="maxTokens">maxTokens</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            className="text-destructive"
            onClick={() => app.rejectPendingRequest('Sampling request rejected by user')}
          >
            Reject
          </Button>
          <Button onClick={approve} disabled={!responseText.trim()}>
            Approve &amp; send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ElicitationDialog({ pending }: { pending: PendingServerRequest }) {
  const app = useApp()
  const formRef = useRef<SchemaFormHandle>(null)
  const params = pending.params as {
    message?: string
    requestedSchema?: JsonSchema
  }

  const accept = () => {
    const { values, errors } = formRef.current?.collect() ?? { values: {}, errors: [] }
    if (errors.length) return // inline hints already painted
    app.answerPendingRequest({ action: 'accept', content: values })
  }

  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ClipboardList className="text-signal size-5" /> Elicitation request
          </DialogTitle>
          <DialogDescription>
            {params.message || 'The server is requesting information.'}
          </DialogDescription>
        </DialogHeader>

        {params.requestedSchema ? (
          <SchemaForm ref={formRef} schema={params.requestedSchema} />
        ) : (
          <JsonHighlight value={params} />
        )}

        <DialogFooter className="sm:justify-between">
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => app.answerPendingRequest({ action: 'decline' })}
            >
              Decline
            </Button>
            <Button
              variant="ghost"
              onClick={() => app.answerPendingRequest({ action: 'cancel' })}
            >
              Cancel
            </Button>
          </div>
          <Button onClick={accept}>Accept</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
