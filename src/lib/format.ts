/* Formatting, clipboard/download helpers, and call-export generators
 * (cURL, JavaScript, Python). Exports never embed real tokens. */

export function byteLen(s: string): number {
  try {
    return new TextEncoder().encode(s).length
  } catch {
    return s.length
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
}

export function timeStr(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour12: false })
  } catch {
    return iso
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    ta.remove()
    return ok
  }
}

export function downloadFile(name: string, text: string, type = 'application/json'): void {
  const blob = new Blob([text], { type })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    URL.revokeObjectURL(a.href)
    a.remove()
  }, 500)
}

export function readJsonFile(file: File, onData: (data: unknown) => void, onError: (msg: string) => void): void {
  const reader = new FileReader()
  reader.onload = () => {
    try {
      onData(JSON.parse(String(reader.result)))
    } catch {
      onError('Import failed: not valid JSON.')
    }
  }
  reader.onerror = () => onError('Import failed: could not read file.')
  reader.readAsText(file)
}

/* ------------------------------------------------------------------ */
/* Tool-result summary (history rows)                                  */
/* ------------------------------------------------------------------ */

export function toolResultSummary(res: Record<string, any> | null | undefined): string {
  if (res && Array.isArray(res.content)) {
    for (const c of res.content) {
      const t = (c.type === 'text' && c.text) || (c.type === 'resource' && c.resource?.text)
      if (t) return String(t).slice(0, 120)
    }
  }
  if (res && res.structuredContent !== undefined) return 'structuredContent'
  try {
    return JSON.stringify(res).slice(0, 120)
  } catch {
    return ''
  }
}

/** All human-readable text in a tool result (for assertions/search). */
export function toolResultText(res: Record<string, any> | null | undefined): string {
  if (!res) return ''
  const parts: string[] = []
  if (Array.isArray(res.content)) {
    for (const c of res.content) {
      if (c.type === 'text' && c.text) parts.push(c.text)
      else if (c.type === 'resource' && c.resource?.text) parts.push(c.resource.text)
    }
  }
  if (res.structuredContent !== undefined) parts.push(JSON.stringify(res.structuredContent))
  return parts.join('\n')
}

/* ------------------------------------------------------------------ */
/* Call export: cURL / JavaScript / Python                             */
/* ------------------------------------------------------------------ */

export interface CallExportContext {
  tool: string
  args: Record<string, unknown>
  serverUrl: string
  effectiveUrl: string
  usedAuth: boolean
  customHeaderKeys: string[]
}

const DEMO_EXPORT_NOTE =
  'Demo server runs in this page — there is no HTTP endpoint to reproduce. Connect to a real server to export this call.'

export function buildCurl(call: CallExportContext | null): string {
  if (!call) return ''
  if (!call.effectiveUrl && !call.serverUrl) return `# ${DEMO_EXPORT_NOTE}`
  const body = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: call.tool, arguments: call.args || {} },
  }
  const sq = (s: string) => `'${String(s).replace(/'/g, "'\\''")}'`
  const lines = [`curl -X POST ${sq(call.effectiveUrl || call.serverUrl)}`]
  lines.push("  -H 'Content-Type: application/json'")
  lines.push("  -H 'Accept: application/json, text/event-stream'")
  if (call.usedAuth) lines.push("  -H 'Authorization: Bearer <TOKEN>'")
  for (const key of call.customHeaderKeys) lines.push(`  -H '${key}: <${key.toUpperCase()}>'`)
  lines.push(`  --data ${sq(JSON.stringify(body))}`)
  return lines.join(' \\\n')
}

export function buildJsSnippet(call: CallExportContext | null): string {
  if (!call) return ''
  if (!call.effectiveUrl && !call.serverUrl) return `// ${DEMO_EXPORT_NOTE}`
  const url = call.effectiveUrl || call.serverUrl
  const headers: string[] = [
    `    'Content-Type': 'application/json',`,
    `    Accept: 'application/json, text/event-stream',`,
  ]
  if (call.usedAuth) headers.push(`    Authorization: 'Bearer <TOKEN>',`)
  for (const key of call.customHeaderKeys) headers.push(`    '${key}': '<${key.toUpperCase()}>',`)
  return `// MCP tools/call — ${call.tool}
// Note: a full client first sends an "initialize" request and a
// "notifications/initialized" notification, and echoes the
// Mcp-Session-Id response header on later requests if the server sets one.
const response = await fetch('${url}', {
  method: 'POST',
  headers: {
${headers.join('\n')}
  },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: ${JSON.stringify(call.tool)},
      arguments: ${JSON.stringify(call.args || {}, null, 6).replace(/\n/g, '\n      ')},
    },
  }),
});

const result = await response.json();
console.log(result);`
}

export function buildPythonSnippet(call: CallExportContext | null): string {
  if (!call) return ''
  if (!call.effectiveUrl && !call.serverUrl) return `# ${DEMO_EXPORT_NOTE}`
  const url = call.effectiveUrl || call.serverUrl
  const headers: string[] = [
    `        "Content-Type": "application/json",`,
    `        "Accept": "application/json, text/event-stream",`,
  ]
  if (call.usedAuth) headers.push(`        "Authorization": "Bearer <TOKEN>",`)
  for (const key of call.customHeaderKeys) headers.push(`        "${key}": "<${key.toUpperCase()}>",`)
  const argsJson = JSON.stringify(call.args || {}, null, 4)
    .replace(/\btrue\b/g, 'True')
    .replace(/\bfalse\b/g, 'False')
    .replace(/\bnull\b/g, 'None')
  return `# MCP tools/call — ${call.tool}
# Note: a full client first sends an "initialize" request and a
# "notifications/initialized" notification, and echoes the
# Mcp-Session-Id response header on later requests if the server sets one.
import httpx

response = httpx.post(
    "${url}",
    headers={
${headers.join('\n')}
    },
    json={
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": ${JSON.stringify(call.tool)},
            "arguments": ${argsJson.replace(/\n/g, '\n            ')},
        },
    },
    timeout=30,
)
print(response.json())`
}

/* ------------------------------------------------------------------ */
/* Latency stats from history                                          */
/* ------------------------------------------------------------------ */

export interface LatencyStats {
  count: number
  last: number
  avg: number
  p95: number
  /** Most recent durations, oldest → newest (for the sparkline). */
  series: number[]
}

export function latencyStats(durationsMs: number[]): LatencyStats | null {
  if (!durationsMs.length) return null
  const sorted = [...durationsMs].sort((a, b) => a - b)
  const avg = durationsMs.reduce((s, v) => s + v, 0) / durationsMs.length
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]
  return {
    count: durationsMs.length,
    last: durationsMs[0],
    avg,
    p95,
    series: durationsMs.slice(0, 24).reverse(),
  }
}
