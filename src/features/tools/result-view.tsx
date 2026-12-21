/* Tool result rendering: summary-first content blocks, structured
 * output with schema validation, search-in-result, wrap toggle, and
 * export actions (Copy JSON / cURL / JS / Python / Download / Save). */

import { useMemo, useRef, useState } from 'react'
import {
  Braces,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  RotateCcw,
  Save,
  Search,
  WrapText,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { BlockWithCopy, CopyButton, JsonHighlight, JsonTree, TextBlock } from '@/components/json-view'
import { useApp } from '@/features/session/app-context'
import type { SessionState } from '@/features/session/session-state'
import type { McpTool } from '@/lib/mcp-client'
import {
  buildCurl,
  buildJsSnippet,
  buildPythonSnippet,
  byteLen,
  copyText,
  downloadFile,
  formatBytes,
} from '@/lib/format'
import { deepResolveSchema, validateAgainstSchema } from '@/lib/schema'
import { cn } from '@/lib/utils'

export function ResultView({
  session,
  tool,
  result,
  durationMs,
  onRerun,
}: {
  session: SessionState
  tool: McpTool
  result: Record<string, any>
  durationMs: number
  onRerun: () => void
}) {
  const app = useApp()
  const [wrap, setWrap] = useState(true)
  const [fullOpen, setFullOpen] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveCollection, setSaveCollection] = useState('General')
  const bodyRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<{ matches: HTMLElement[]; index: number }>({ matches: [], index: -1 })
  const [searchCount, setSearchCount] = useState('')

  const isError = result?.isError === true
  const fullText = useMemo(() => JSON.stringify(result, null, 2), [result])
  const size = formatBytes(byteLen(fullText))
  const lastCall = app.lastCallFor(session.id)

  const texts: string[] = []
  if (Array.isArray(result?.content)) {
    for (const c of result.content) {
      if (c.type === 'text' && c.text) texts.push(c.text)
      else if (c.type === 'resource' && c.resource?.text) texts.push(c.resource.text)
      else if (c.type === 'image' && c.data) texts.push(`__IMAGE__:${c.mimeType || 'image/png'}:${c.data}`)
      else texts.push(JSON.stringify(c))
    }
  }
  const hasStructured = result?.structuredContent !== undefined
  const hasSummary = texts.length > 0 || hasStructured

  const validation = useMemo(() => {
    if (!tool.outputSchema || !hasStructured) return null
    const issues = validateAgainstSchema(result.structuredContent, tool.outputSchema)
    return { issues, valid: issues.length === 0 }
  }, [tool.outputSchema, hasStructured, result.structuredContent])

  /* Search inside the rendered summary (imperative <mark> wrapping,
   * like v1; the body is static for a given result). */
  const clearMarks = () => {
    const container = bodyRef.current
    if (!container) return
    container.querySelectorAll('mark.search-hit').forEach((m) => {
      m.parentNode?.replaceChild(document.createTextNode(m.textContent || ''), m)
      m.parentNode?.normalize()
    })
    searchRef.current = { matches: [], index: -1 }
  }
  const jumpTo = (i: number) => {
    const s = searchRef.current
    if (!s.matches.length) return
    s.matches.forEach((m) => m.classList.remove('current'))
    s.index = ((i % s.matches.length) + s.matches.length) % s.matches.length
    s.matches[s.index].classList.add('current')
    s.matches[s.index].scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  const applySearch = (query: string) => {
    clearMarks()
    const container = bodyRef.current
    if (!container || !query) {
      setSearchCount('')
      return
    }
    const q = query.toLowerCase()
    const matches: HTMLElement[] = []
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.nodeValue || ''
        const lower = text.toLowerCase()
        const found: number[] = []
        let idx = 0
        while ((idx = lower.indexOf(q, idx)) !== -1) {
          found.push(idx)
          idx += q.length
        }
        if (!found.length) return
        const frag = document.createDocumentFragment()
        let last = 0
        for (const start of found) {
          frag.appendChild(document.createTextNode(text.slice(last, start)))
          const mark = document.createElement('mark')
          mark.className = 'search-hit'
          mark.textContent = text.slice(start, start + q.length)
          frag.appendChild(mark)
          matches.push(mark)
          last = start + q.length
        }
        frag.appendChild(document.createTextNode(text.slice(last)))
        node.parentNode?.replaceChild(frag, node)
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = (node as Element).tagName
        if (['SCRIPT', 'STYLE', 'INPUT', 'TEXTAREA', 'BUTTON'].includes(tag)) return
        Array.from(node.childNodes).forEach(walk)
      }
    }
    walk(container)
    searchRef.current = { matches, index: matches.length ? 0 : -1 }
    setSearchCount(matches.length ? `${matches.length} match${matches.length === 1 ? '' : 'es'}` : 'no matches')
    jumpTo(0)
  }

  const copySnippet = async (kind: 'curl' | 'js' | 'python') => {
    const text =
      kind === 'curl' ? buildCurl(lastCall) : kind === 'js' ? buildJsSnippet(lastCall) : buildPythonSnippet(lastCall)
    await copyText(text)
    toast(kind === 'curl' ? 'cURL copied (token is a placeholder)' : 'Snippet copied (token is a placeholder)')
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className={cn('font-medium', isError && 'text-destructive')}>
          {isError ? 'Tool returned an error' : 'Result'}
          <span className="text-muted-foreground ml-2 font-normal">
            · {size} · {Math.round(durationMs)} ms
          </span>
        </h4>
        {validation &&
          (validation.valid ? (
            <Badge variant="outline" className="border-signal-line bg-signal-dim text-signal">
              <CheckCircle2 /> structured output valid
            </Badge>
          ) : (
            <Badge variant="outline" className="border-destructive/50 bg-destructive/10 text-destructive">
              <XCircle /> structured output invalid ({validation.issues.length})
            </Badge>
          ))}
        <div className="ml-auto flex flex-wrap gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            aria-pressed={wrap}
            onClick={() => setWrap((w) => !w)}
          >
            <WrapText /> Wrap: {wrap ? 'on' : 'off'}
          </Button>
          <CopyButton text={fullText} label="Copy JSON" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs">
                <Code2 /> Export call <ChevronDown className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void copySnippet('curl')}>Copy as cURL</DropdownMenuItem>
              <DropdownMenuItem onClick={() => void copySnippet('js')}>Copy JavaScript (fetch)</DropdownMenuItem>
              <DropdownMenuItem onClick={() => void copySnippet('python')}>Copy Python (httpx)</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => {
              downloadFile('mcp-tool-result.json', fullText)
              toast('Result downloaded')
            }}
          >
            <Download /> Download
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={onRerun}>
            <RotateCcw /> Re-run
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => {
              setSaveName(
                `${tool.name} · ${new Date().toLocaleTimeString([], { hour12: false })}`,
              )
              setSaveOpen(true)
            }}
          >
            <Save /> Save
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            aria-label="Search result"
            placeholder="Search result…"
            autoComplete="off"
            className="h-8 pl-8"
            onChange={(e) => applySearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                jumpTo(searchRef.current.index + 1)
              }
            }}
          />
        </div>
        {searchCount && <span className="text-muted-foreground text-xs">{searchCount}</span>}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label="Previous match"
          onClick={() => jumpTo(searchRef.current.index - 1)}
        >
          <ChevronUp />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label="Next match"
          onClick={() => jumpTo(searchRef.current.index + 1)}
        >
          <ChevronDown />
        </Button>
      </div>

      <div
        ref={bodyRef}
        className={cn(
          'space-y-3',
          !wrap && '[&_pre]:overflow-x-auto [&_pre]:whitespace-pre [&_pre]:break-normal',
        )}
      >
        {texts.map((t, i) =>
          t.startsWith('__IMAGE__:') ? (
            <img
              key={i}
              alt="Tool result image"
              className="max-h-80 rounded-md border"
              src={`data:${t.split(':')[1]};base64,${t.slice(t.indexOf(':', 10) + 1)}`}
            />
          ) : (
            <BlockWithCopy key={i} text={t}>
              <TextBlock text={t} isError={isError} truncNote="Truncated — Copy JSON has the full response." />
            </BlockWithCopy>
          ),
        )}
        {hasStructured && (
          <div className="space-y-1.5">
            <p className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium tracking-wide uppercase">
              <Braces className="size-3.5" /> structuredContent
            </p>
            <BlockWithCopy text={JSON.stringify(result.structuredContent, null, 2)}>
              <JsonHighlight
                value={result.structuredContent}
                truncNote="Truncated — Copy JSON has the full response."
              />
            </BlockWithCopy>
            {validation && !validation.valid && (
              <ul className="border-destructive/40 bg-destructive/10 space-y-0.5 rounded-md border px-3 py-2 font-mono text-xs">
                {validation.issues.map((issue, i) => (
                  <li key={i}>
                    {issue.path}: {issue.message}
                  </li>
                ))}
              </ul>
            )}
            {tool.outputSchema && (
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" className="text-muted-foreground h-7 text-xs">
                    <ChevronDown /> outputSchema
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <JsonHighlight value={deepResolveSchema(tool.outputSchema, tool.outputSchema, [])} />
                </CollapsibleContent>
              </Collapsible>
            )}
          </div>
        )}
        {!hasSummary && (
          <JsonHighlight value={result} truncNote="Truncated — Copy JSON has the full response." />
        )}
      </div>

      {hasSummary && (
        <Collapsible open={fullOpen} onOpenChange={setFullOpen}>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="text-muted-foreground">
              <ChevronDown className={cn('transition-transform', fullOpen && 'rotate-180')} />
              Full response · {size}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <JsonTree value={result} />
          </CollapsibleContent>
        </Collapsible>
      )}

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save call</DialogTitle>
            <DialogDescription>
              Saved calls live in collections, with optional test assertions.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="save-name">Name</Label>
              <Input id="save-name" value={saveName} onChange={(e) => setSaveName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="save-collection">Collection</Label>
              <Input
                id="save-collection"
                value={saveCollection}
                onChange={(e) => setSaveCollection(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (!lastCall) return
                app.saveCall({
                  name: saveName || tool.name,
                  collection: saveCollection || 'General',
                  serverUrl: session.serverUrl,
                  tool: tool.name,
                  args: lastCall.args,
                })
                setSaveOpen(false)
                toast(`Saved to ${saveCollection || 'General'}`)
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
