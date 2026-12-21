/* ============================================================================
 * SchemaForm — JSON Schema → form, and back.
 *
 * Renders a tool's inputSchema (or an elicitation requestedSchema) as
 * shadcn controls: nested objects as fieldsets, arrays of objects as a
 * repeatable item editor, enums as Select, booleans as Switch, dates as
 * date inputs, circular/free-form object schemas as JSON or a key/value
 * row editor with description-mined suggestion chips.
 *
 * The parent drives it through an imperative handle:
 *   formRef.current.collect() -> { values, errors }
 * Errors carry dotted/indexed paths ("reporter.name", "assignees[0].role")
 * and are painted inline. Remount (via key) to load different arguments.
 * ========================================================================== */

import {
  forwardRef,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import type { JsonSchema } from '@/lib/mcp-client'
import {
  deepResolveSchema,
  extractSuggestedParams,
  prefillValue,
  schemaType,
} from '@/lib/schema'
import { cn } from '@/lib/utils'

export interface FieldError {
  name: string
  msg: string
}

export interface CollectResult {
  values: Record<string, unknown>
  errors: FieldError[]
}

export interface SchemaFormHandle {
  collect: () => CollectResult
}

type FormValue = Record<string, unknown>

function isNestedObject(def: JsonSchema): boolean {
  return (
    schemaType(def) === 'object' &&
    !!def.properties &&
    Object.keys(def.properties).length > 0 &&
    !def.__circular
  )
}

function isArrayOfObjects(def: JsonSchema): boolean {
  return (
    schemaType(def) === 'array' &&
    !!def.items &&
    !def.items.__circular &&
    !!def.items.properties &&
    Object.keys(def.items.properties).length > 0
  )
}

/** Build the initial form value from saved args, else examples/defaults. */
export function initialFormValue(
  resolved: JsonSchema,
  initialArgs: Record<string, unknown> | null | undefined,
): FormValue {
  const out: FormValue = {}
  const required = resolved.required || []
  for (const [name, def] of Object.entries(resolved.properties || {})) {
    const fromArgs = initialArgs?.[name]
    const source = fromArgs !== undefined ? fromArgs : prefillValue(def)
    if (isNestedObject(def)) {
      out[name] = initialFormValue(
        def,
        source && typeof source === 'object' && !Array.isArray(source)
          ? (source as Record<string, unknown>)
          : null,
      )
    } else if (isArrayOfObjects(def)) {
      if (Array.isArray(source)) {
        out[name] = source.map((item) =>
          initialFormValue(
            def.items!,
            item && typeof item === 'object' ? (item as Record<string, unknown>) : null,
          ),
        )
      } else {
        out[name] = required.includes(name) ? [initialFormValue(def.items!, null)] : []
      }
    } else if (def.enum?.length) {
      out[name] =
        source !== undefined && def.enum.includes(source) ? String(source) : String(def.enum[0])
    } else if (schemaType(def) === 'boolean') {
      out[name] = source === true
    } else if (schemaType(def) === 'array' || schemaType(def) === 'object') {
      out[name] = source !== undefined ? JSON.stringify(source) : ''
    } else {
      out[name] = source !== undefined ? String(source) : ''
    }
  }
  return out
}

/** Convert form values to typed arguments + per-field errors. */
export function collectFormValue(resolved: JsonSchema, form: FormValue): CollectResult {
  const values: Record<string, unknown> = {}
  const errors: FieldError[] = []
  const required = resolved.required || []

  for (const [name, def] of Object.entries(resolved.properties || {})) {
    const isReq = required.includes(name)
    const raw = form[name]

    if (isNestedObject(def)) {
      const sub = collectFormValue(def, (raw as FormValue) || {})
      if (sub.errors.length) {
        for (const e of sub.errors) errors.push({ name: `${name}.${e.name}`, msg: e.msg })
      } else if (Object.keys(sub.values).length) {
        values[name] = sub.values
      } else if (isReq) {
        errors.push({ name, msg: `Required — fill in ${name}.` })
      }
      continue
    }

    if (isArrayOfObjects(def)) {
      const items = Array.isArray(raw) ? (raw as FormValue[]) : []
      const arr: Record<string, unknown>[] = []
      items.forEach((item, i) => {
        const r = collectFormValue(def.items!, item)
        if (r.errors.length) {
          for (const e of r.errors) errors.push({ name: `${name}[${i}].${e.name}`, msg: e.msg })
        } else if (Object.keys(r.values).length) {
          arr.push(r.values)
        }
        // Fully-empty items are skipped.
      })
      if (arr.length) values[name] = arr
      else if (isReq) errors.push({ name, msg: 'Required — add at least one item.' })
      continue
    }

    const type = schemaType(def)
    if (def.enum?.length) {
      values[name] = raw
    } else if (type === 'boolean') {
      values[name] = raw === true
    } else if (type === 'integer' || type === 'number') {
      const text = String(raw ?? '').trim()
      if (text === '') {
        if (isReq) errors.push({ name, msg: `Required — enter ${type === 'integer' ? 'an integer' : 'a number'}.` })
        continue
      }
      const v = type === 'integer' ? parseInt(text, 10) : parseFloat(text)
      if (Number.isNaN(v)) {
        errors.push({ name, msg: `Must be ${type === 'integer' ? 'an integer' : 'a number'}.` })
        continue
      }
      values[name] = v
    } else if (type === 'array' || type === 'object') {
      const text = String(raw ?? '').trim()
      if (text === '') {
        if (isReq) errors.push({ name, msg: 'Required — enter valid JSON.' })
        continue
      }
      try {
        values[name] = JSON.parse(text)
      } catch {
        errors.push({ name, msg: 'Invalid JSON.' })
      }
    } else {
      const text = String(raw ?? '')
      if (text === '') {
        if (isReq) errors.push({ name, msg: 'Required — this field is empty.' })
        continue
      }
      values[name] = text
    }
  }
  return { values, errors }
}

/* ------------------------------------------------------------------ */
/* Field rendering                                                     */
/* ------------------------------------------------------------------ */

function FieldShell({
  id,
  name,
  required,
  description,
  error,
  children,
}: {
  id: string
  name: string
  required: boolean
  description?: string
  error?: string
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="flex-wrap gap-x-2">
        <span className="font-mono text-[13px]">
          {name}
          {required && <span className="text-destructive"> *</span>}
        </span>
        {description && (
          <span className="text-muted-foreground font-normal">{description}</span>
        )}
      </Label>
      {children}
      {error && <p className="text-destructive text-xs">{error}</p>}
    </div>
  )
}

interface LevelProps {
  schema: JsonSchema
  value: FormValue
  onChange: (next: FormValue) => void
  errors: FieldError[]
  path: string
  idPrefix: string
}

function errorAt(errors: FieldError[], path: string): string | undefined {
  return errors.find((e) => e.name === path)?.msg
}

function FieldsLevel({ schema, value, onChange, errors, path, idPrefix }: LevelProps) {
  const required = schema.required || []
  const set = (name: string, v: unknown) => onChange({ ...value, [name]: v })

  return (
    <div className="space-y-4">
      {Object.entries(schema.properties || {}).map(([name, def]) => {
        const fieldPath = path ? `${path}.${name}` : name
        const id = `${idPrefix}-${fieldPath.replace(/[^A-Za-z0-9_-]/g, '-')}`
        const isReq = required.includes(name)
        const type = def.__circular ? 'object' : schemaType(def)
        const error = errorAt(errors, fieldPath)
        const invalid = error ? true : undefined

        if (isNestedObject(def)) {
          return (
            <fieldset key={name} className="rounded-md border p-3">
              <legend className="px-1 font-mono text-[13px] font-medium">
                {name}
                {isReq && <span className="text-destructive"> *</span>}
                {def.description && (
                  <span className="text-muted-foreground ml-2 font-sans font-normal">
                    {def.description}
                  </span>
                )}
              </legend>
              <FieldsLevel
                schema={def}
                value={(value[name] as FormValue) || {}}
                onChange={(next) => set(name, next)}
                errors={errors}
                path={fieldPath}
                idPrefix={idPrefix}
              />
              {error && <p className="text-destructive mt-2 text-xs">{error}</p>}
            </fieldset>
          )
        }

        if (isArrayOfObjects(def)) {
          const items = Array.isArray(value[name]) ? (value[name] as FormValue[]) : []
          return (
            <div key={name} className="space-y-2">
              <Label className="flex-wrap gap-x-2">
                <span className="font-mono text-[13px]">
                  {name}
                  {isReq && <span className="text-destructive"> *</span>}
                </span>
                {def.description && (
                  <span className="text-muted-foreground font-normal">{def.description}</span>
                )}
              </Label>
              {items.map((item, i) => (
                <div key={i} className="rounded-md border p-3">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-muted-foreground text-xs font-medium">
                      Item {i + 1}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-destructive h-7 px-2 text-xs"
                      onClick={() => set(name, items.filter((_, j) => j !== i))}
                    >
                      Remove
                    </Button>
                  </div>
                  <FieldsLevel
                    schema={def.items!}
                    value={item}
                    onChange={(next) =>
                      set(name, items.map((it, j) => (j === i ? next : it)))
                    }
                    errors={errors}
                    path={`${fieldPath}[${i}]`}
                    idPrefix={idPrefix}
                  />
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => set(name, [...items, initialFormValue(def.items!, null)])}
              >
                <Plus /> Add item
              </Button>
              {error && <p className="text-destructive text-xs">{error}</p>}
            </div>
          )
        }

        if (def.enum?.length) {
          return (
            <FieldShell key={name} id={id} name={name} required={isReq} description={def.description} error={error}>
              <Select value={String(value[name] ?? '')} onValueChange={(v) => set(name, v)}>
                <SelectTrigger id={id} className="w-full" aria-invalid={invalid}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {def.enum.map((v) => (
                    <SelectItem key={String(v)} value={String(v)}>
                      {String(v)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FieldShell>
          )
        }

        if (type === 'boolean') {
          return (
            <div key={name} className="flex items-center gap-3">
              <Switch
                id={id}
                checked={value[name] === true}
                onCheckedChange={(checked) => set(name, checked)}
              />
              <Label htmlFor={id} className="flex-wrap gap-x-2">
                <span className="font-mono text-[13px]">
                  {name}
                  {isReq && <span className="text-destructive"> *</span>}
                </span>
                {def.description && (
                  <span className="text-muted-foreground font-normal">{def.description}</span>
                )}
              </Label>
              {error && <p className="text-destructive text-xs">{error}</p>}
            </div>
          )
        }

        if (type === 'array' || type === 'object') {
          const hint =
            type === 'array'
              ? def.items
                ? `JSON array of ${schemaType(def.items)}s`
                : 'JSON array, e.g. ["a", "b"]'
              : def.__circular
                ? 'JSON object (circular schema — enter raw JSON)'
                : def.additionalProperties
                  ? 'JSON object — any keys allowed'
                  : 'JSON object, e.g. {"key": "value"}'
          return (
            <FieldShell key={name} id={id} name={name} required={isReq} description={def.description} error={error}>
              <Textarea
                id={id}
                rows={3}
                placeholder={hint}
                className="font-mono text-[13px]"
                aria-invalid={invalid}
                value={String(value[name] ?? '')}
                onChange={(e) => set(name, e.target.value)}
              />
            </FieldShell>
          )
        }

        const inputType =
          type === 'integer' || type === 'number'
            ? 'number'
            : def.format === 'date'
              ? 'date'
              : def.format === 'date-time'
                ? 'datetime-local'
                : 'text'
        return (
          <FieldShell key={name} id={id} name={name} required={isReq} description={def.description} error={error}>
            <Input
              id={id}
              type={inputType}
              step={type === 'integer' ? '1' : type === 'number' ? 'any' : undefined}
              placeholder={type === 'string' ? 'string' : type}
              className={type === 'string' ? undefined : 'font-mono'}
              aria-invalid={invalid}
              value={String(value[name] ?? '')}
              onChange={(e) => set(name, e.target.value)}
            />
          </FieldShell>
        )
      })}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Free-form editor (additionalProperties, no fixed properties)        */
/* ------------------------------------------------------------------ */

interface KvRow {
  key: string
  value: string
}

const FreeformEditor = forwardRef<
  SchemaFormHandle,
  { description?: string; initialArgs?: Record<string, unknown> | null }
>(function FreeformEditor({ description, initialArgs }, ref) {
  const idPrefix = useId()
  const [mode, setMode] = useState<'rows' | 'json'>('rows')
  const [rows, setRows] = useState<KvRow[]>(() =>
    initialArgs
      ? Object.entries(initialArgs).map(([key, v]) => ({
          key,
          value: typeof v === 'string' ? v : JSON.stringify(v),
        }))
      : [],
  )
  const [jsonText, setJsonText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const suggestions = useMemo(() => extractSuggestedParams(description), [description])

  const parseValue = (raw: string): unknown => {
    const v = raw.trim()
    if (v === '') return ''
    try {
      return JSON.parse(v)
    } catch {
      return v
    }
  }

  const collectRows = (): CollectResult => {
    const values: Record<string, unknown> = {}
    const errors: FieldError[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      const k = row.key.trim()
      if (k === '' && row.value.trim() === '') continue
      if (k === '') {
        errors.push({ name: 'arguments', msg: 'Enter a key for every parameter.' })
        continue
      }
      if (seen.has(k)) {
        errors.push({ name: 'arguments', msg: `Duplicate key: "${k}".` })
        continue
      }
      seen.add(k)
      values[k] = parseValue(row.value)
    }
    return { values, errors }
  }

  const collect = (): CollectResult => {
    let result: CollectResult
    if (mode === 'json') {
      const raw = jsonText.trim()
      if (raw === '') result = { values: {}, errors: [] }
      else {
        try {
          const v = JSON.parse(raw)
          result =
            v && typeof v === 'object' && !Array.isArray(v)
              ? { values: v, errors: [] }
              : { values: {}, errors: [{ name: 'arguments', msg: 'Must be a JSON object.' }] }
        } catch {
          result = { values: {}, errors: [{ name: 'arguments', msg: 'Invalid JSON.' }] }
        }
      }
    } else {
      result = collectRows()
    }
    setError(result.errors[0]?.msg ?? null)
    return result
  }

  useImperativeHandle(ref, () => ({ collect }))

  const addRowWithKey = (key: string) => {
    if (rows.some((r) => r.key === key)) return
    setRows((prev) => [...prev, { key, value: '' }])
  }

  const toggleMode = () => {
    if (mode === 'rows') {
      setJsonText(JSON.stringify(collectRows().values, null, 2))
      setMode('json')
      setError(null)
    } else {
      const raw = jsonText.trim()
      if (raw !== '') {
        try {
          const v = JSON.parse(raw)
          if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not object')
          setRows(
            Object.entries(v).map(([key, val]) => ({
              key,
              value: typeof val === 'string' ? val : JSON.stringify(val),
            })),
          )
        } catch {
          setError('Invalid JSON — fix it before switching to rows.')
          return
        }
      } else {
        setRows([])
      }
      setMode('rows')
      setError(null)
    }
  }

  return (
    <div className="space-y-3">
      <Label className="flex-wrap gap-x-2">
        <span className="font-mono text-[13px]">arguments</span>
        <span className="text-muted-foreground font-normal">
          Free-form — add the parameters this tool accepts.
        </span>
      </Label>

      {mode === 'rows' && suggestions.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-muted-foreground text-xs">Suggested from description:</p>
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((s) => (
              <Button
                key={s}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 rounded-full px-2.5 font-mono text-xs"
                onClick={() => addRowWithKey(s)}
              >
                {s}
              </Button>
            ))}
          </div>
        </div>
      )}

      {mode === 'rows' ? (
        <div className="space-y-2">
          {rows.map((row, i) => (
            <div key={i} className="flex gap-2">
              <Input
                id={`${idPrefix}-k-${i}`}
                aria-label="parameter name"
                placeholder="key"
                className="font-mono text-[13px]"
                value={row.key}
                onChange={(e) =>
                  setRows((prev) => prev.map((r, j) => (j === i ? { ...r, key: e.target.value } : r)))
                }
              />
              <Input
                aria-label="parameter value"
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
                aria-label="remove parameter"
                className="text-destructive shrink-0"
                onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
              >
                <X />
              </Button>
            </div>
          ))}
          <p className="text-muted-foreground text-xs">Leave empty to call with no arguments.</p>
        </div>
      ) : (
        <Textarea
          rows={5}
          placeholder='{"key": "value"}'
          className="font-mono text-[13px]"
          aria-label="arguments as JSON"
          aria-invalid={error ? true : undefined}
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
        />
      )}

      <div className="flex gap-2">
        {mode === 'rows' && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRows((prev) => [...prev, { key: '', value: '' }])}
          >
            <Plus /> Add parameter
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={toggleMode}>
          {mode === 'rows' ? 'Paste as JSON' : 'Back to rows'}
        </Button>
      </div>
      {error && <p className="text-destructive text-xs">{error}</p>}
    </div>
  )
})

/* ------------------------------------------------------------------ */
/* SchemaForm                                                          */
/* ------------------------------------------------------------------ */

export interface SchemaFormProps {
  schema?: JsonSchema | null
  description?: string
  initialArgs?: Record<string, unknown> | null
  className?: string
}

export const SchemaForm = forwardRef<SchemaFormHandle, SchemaFormProps>(function SchemaForm(
  { schema, description, initialArgs, className },
  ref,
) {
  const idPrefix = useId()
  const resolved = useMemo(
    () => (schema ? deepResolveSchema(schema, schema, []) : null),
    [schema],
  )
  const [formValue, setFormValue] = useState<FormValue>(() =>
    resolved ? initialFormValue(resolved, initialArgs) : {},
  )
  const [errors, setErrors] = useState<FieldError[]>([])
  const freeformRef = useRef<SchemaFormHandle | null>(null)

  const propNames = resolved ? Object.keys(resolved.properties || {}) : []
  const isFreeform = !!resolved && propNames.length === 0 && !!resolved.additionalProperties

  useImperativeHandle(ref, () => ({
    collect: () => {
      if (!resolved) return { values: {}, errors: [] }
      if (isFreeform) return freeformRef.current?.collect() ?? { values: {}, errors: [] }
      const result = collectFormValue(resolved, formValue)
      setErrors(result.errors)
      return result
    },
  }))

  if (!schema || !resolved) {
    return (
      <p className={cn('text-muted-foreground text-sm', className)}>
        No schema provided by the server — use Raw JSON to pass arguments.
      </p>
    )
  }
  if (isFreeform) {
    return (
      <div className={className}>
        <FreeformEditor ref={freeformRef} description={description} initialArgs={initialArgs} />
      </div>
    )
  }
  if (!propNames.length) {
    return <p className={cn('text-muted-foreground text-sm', className)}>This takes no arguments.</p>
  }

  return (
    <div className={className}>
      <FieldsLevel
        schema={resolved}
        value={formValue}
        onChange={(next) => {
          setFormValue(next)
          if (errors.length) setErrors([])
        }}
        errors={errors}
        path=""
        idPrefix={idPrefix}
      />
    </div>
  )
})
