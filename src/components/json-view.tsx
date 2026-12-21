/* JSON rendering: syntax highlighting (tokenizer → React spans, never
 * innerHTML) and a collapsible tree with leaf copy / copy-path. */

import { memo, useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { copyText } from '@/lib/format'
import { cn } from '@/lib/utils'

/* ------------------------------------------------------------------ */
/* Copy button with transient "Copied" state                           */
/* ------------------------------------------------------------------ */

export function CopyButton({
  text,
  label = 'Copy',
  className,
  toastMessage,
}: {
  text: string | (() => string)
  label?: string
  className?: string
  toastMessage?: string
}) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn('h-7 px-2 text-xs', className)}
      onClick={async (e) => {
        e.stopPropagation()
        const value = typeof text === 'function' ? text() : text
        if (await copyText(value)) {
          setCopied(true)
          if (toastMessage) toast(toastMessage)
          setTimeout(() => setCopied(false), 1200)
        }
      }}
    >
      {copied ? <Check className="text-signal" /> : <Copy />}
      {copied ? 'Copied' : label}
    </Button>
  )
}

/* ------------------------------------------------------------------ */
/* Syntax highlighting                                                 */
/* ------------------------------------------------------------------ */

/** Pretty-printed JSON is capped so a giant payload never freezes the UI. */
export const JSON_HIGHLIGHT_LIMIT = 200 * 1024

interface Token {
  text: string
  cls: string
}

/**
 * Tokenize pretty-printed JSON. The string alternative runs first, so
 * keywords/numbers inside strings are never matched as tokens. Output
 * is React spans — hostile input renders as text and cannot execute.
 */
export function tokenizeJson(jsonText: string): { tokens: Token[]; truncated: boolean } {
  let text = jsonText
  let truncated = false
  if (text.length > JSON_HIGHLIGHT_LIMIT) {
    let cut = text.lastIndexOf('\n', JSON_HIGHLIGHT_LIMIT)
    if (cut < JSON_HIGHLIGHT_LIMIT / 2) cut = JSON_HIGHLIGHT_LIMIT
    text = text.slice(0, cut)
    truncated = true
  }
  const re = /("(?:\\.|[^"\\])*")(\s*)(:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g
  const tokens: Token[] = []
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) tokens.push({ text: text.slice(last, m.index), cls: 'tok-punc' })
    if (m[1] !== undefined) {
      if (m[3] === ':') {
        tokens.push({ text: m[1], cls: 'tok-key' })
        if (m[2]) tokens.push({ text: m[2], cls: 'tok-punc' })
        tokens.push({ text: ':', cls: 'tok-punc' })
      } else {
        tokens.push({ text: m[1], cls: 'tok-str' })
      }
    } else if (m[4] !== undefined) {
      tokens.push({ text: m[4], cls: m[4] === 'null' ? 'tok-null' : 'tok-bool' })
    } else {
      tokens.push({ text: m[0], cls: 'tok-num' })
    }
    last = m.index + m[0].length
  }
  if (last < text.length) tokens.push({ text: text.slice(last), cls: 'tok-punc' })
  return { tokens, truncated }
}

/** Highlight any value as JSON. A string is parsed first; non-JSON
 *  strings render as plain text. */
export const JsonHighlight = memo(function JsonHighlight({
  value,
  className,
  truncNote,
}: {
  value: unknown
  className?: string
  truncNote?: string
}) {
  const rendered = useMemo((): { node: ReactNode; truncated: boolean } => {
    let text: string | null = null
    if (typeof value === 'string') {
      try {
        text = JSON.stringify(JSON.parse(value), null, 2)
      } catch {
        return { node: value, truncated: false }
      }
    } else {
      try {
        text = JSON.stringify(value, null, 2) ?? String(value)
      } catch {
        return { node: String(value), truncated: false }
      }
    }
    const { tokens, truncated } = tokenizeJson(text)
    return {
      node: tokens.map((t, i) => (
        <span key={i} className={t.cls}>
          {t.text}
        </span>
      )),
      truncated,
    }
  }, [value])

  return (
    <div>
      <pre
        className={cn(
          'overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-[13px] leading-relaxed whitespace-pre-wrap break-words',
          className,
        )}
      >
        {rendered.node}
      </pre>
      {rendered.truncated && (
        <p className="text-muted-foreground mt-1 text-xs">
          {truncNote || 'Truncated — showing the first ~200 KB.'}
        </p>
      )}
    </div>
  )
})

/** A text content block: highlighted when it parses as JSON, else plain. */
export function TextBlock({
  text,
  isError = false,
  truncNote,
}: {
  text: string
  isError?: boolean
  truncNote?: string
}) {
  if (isError) {
    return (
      <pre className="border-destructive/40 bg-destructive/10 text-destructive overflow-x-auto rounded-md border p-3 font-mono text-[13px] leading-relaxed whitespace-pre-wrap break-words">
        {text}
      </pre>
    )
  }
  return <JsonHighlight value={text} truncNote={truncNote} />
}

/** Wrap a block with a per-block Copy button (copies the raw text). */
export function BlockWithCopy({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="group/block relative">
      <div className="absolute top-2 right-2 z-10 opacity-0 transition-opacity group-hover/block:opacity-100 focus-within:opacity-100">
        <CopyButton text={text} />
      </div>
      {children}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Collapsible JSON tree (500-node cap, leaf copy, copy-path)          */
/* ------------------------------------------------------------------ */

export const JSON_TREE_NODE_LIMIT = 500

function pathSeg(key: string | number, isArr: boolean): string {
  if (isArr) return `[${key}]`
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(String(key))
    ? `.${key}`
    : `[${JSON.stringify(String(key))}]`
}

function LeafRow({ label, value, path }: { label: string | null; value: unknown; path: string }) {
  return (
    <div className="flex items-baseline gap-2 py-0.5 pl-5">
      {label !== null && <span className="tok-key shrink-0">{JSON.stringify(label)}:</span>}
      <button
        type="button"
        title={`${path} — click to copy value`}
        className="hover:bg-accent min-w-0 rounded px-1 text-left break-all"
        onClick={async () => {
          await copyText(typeof value === 'string' ? value : JSON.stringify(value))
          toast('Copied value')
        }}
      >
        <LeafValue value={value} />
      </button>
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground shrink-0 text-[11px] underline-offset-2 hover:underline"
        onClick={async (e) => {
          e.stopPropagation()
          await copyText(path)
          toast(`Copied path ${path}`)
        }}
      >
        Path
      </button>
    </div>
  )
}

function LeafValue({ value }: { value: unknown }) {
  if (typeof value === 'string') return <span className="tok-str">{JSON.stringify(value)}</span>
  if (typeof value === 'number') return <span className="tok-num">{String(value)}</span>
  if (typeof value === 'boolean') return <span className="tok-bool">{String(value)}</span>
  if (value === null) return <span className="tok-null">null</span>
  return <span className="tok-punc">{Array.isArray(value) ? '[]' : '{}'}</span>
}

function TreeNode({
  label,
  value,
  path,
  depth,
  expandSignal,
  budget,
}: {
  label: string | number | null
  value: unknown
  path: string
  depth: number
  /** Bumped by Expand/Collapse all; null = default (open first 2 levels). */
  expandSignal: { open: boolean; nonce: number } | null
  budget: { remaining: number; truncated: boolean }
}) {
  const [open, setOpen] = useState(depth < 2)
  const [seenNonce, setSeenNonce] = useState(0)
  if (expandSignal && expandSignal.nonce !== seenNonce) {
    setSeenNonce(expandSignal.nonce)
    setOpen(expandSignal.open)
  }

  if (value === null || typeof value !== 'object') {
    return <LeafRow label={label === null ? null : String(label)} value={value} path={path} />
  }
  const isArr = Array.isArray(value)
  const keys = isArr ? value.map((_, i) => i) : Object.keys(value)
  if (!keys.length) {
    return <LeafRow label={label === null ? null : String(label)} value={value} path={path} />
  }

  return (
    <div>
      <button
        type="button"
        title={path}
        aria-expanded={open}
        className="hover:bg-accent flex items-baseline gap-1 rounded px-1 py-0.5 text-left"
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronRight
          className={cn('size-3.5 shrink-0 self-center transition-transform', open && 'rotate-90')}
        />
        {label !== null && <span className="tok-key">{JSON.stringify(String(label))}:</span>}
        <span className="tok-punc">{isArr ? `[${keys.length}]` : `{${keys.length}}`}</span>
      </button>
      {open && (
        <div className="border-border/60 ml-3 border-l pl-2">
          {keys.map((k) => {
            if (budget.remaining <= 0) {
              budget.truncated = true
              return null
            }
            budget.remaining -= 1
            return (
              <TreeNode
                key={String(k)}
                label={k}
                value={(value as Record<string, unknown>)[k as string]}
                path={path + pathSeg(k, isArr)}
                depth={depth + 1}
                expandSignal={expandSignal}
                budget={budget}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}

export function JsonTree({ value }: { value: unknown }) {
  const [expandSignal, setExpandSignal] = useState<{ open: boolean; nonce: number } | null>(null)
  const budget = { remaining: JSON_TREE_NODE_LIMIT, truncated: false }

  let body: ReactNode
  if (value !== null && typeof value === 'object') {
    const isArr = Array.isArray(value)
    const keys = isArr ? value.map((_, i) => i) : Object.keys(value)
    body = keys.length ? (
      keys.map((k) => {
        if (budget.remaining <= 0) {
          budget.truncated = true
          return null
        }
        budget.remaining -= 1
        return (
          <TreeNode
            key={String(k)}
            label={k}
            value={(value as Record<string, unknown>)[k as string]}
            path={`$${pathSeg(k, isArr)}`}
            depth={1}
            expandSignal={expandSignal}
            budget={budget}
          />
        )
      })
    ) : (
      <span className="tok-punc">{isArr ? '[]' : '{}'}</span>
    )
  } else {
    body = <LeafRow label={null} value={value} path="$" />
  }

  return (
    <div>
      <div className="mb-2 flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => setExpandSignal({ open: true, nonce: Date.now() })}
        >
          Expand all
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => setExpandSignal({ open: false, nonce: Date.now() })}
        >
          Collapse all
        </Button>
      </div>
      <div className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-[13px]">
        {body}
        {budget.truncated && (
          <p className="text-muted-foreground mt-2 font-sans text-xs">
            Tree cut at 500 nodes — Copy JSON has the full response.
          </p>
        )}
      </div>
    </div>
  )
}
