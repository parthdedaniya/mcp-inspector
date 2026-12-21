/* ============================================================================
 * JSON Schema resolution + lightweight validation.
 *
 * Real MCP servers emit schemas a naive top-level-properties read cannot
 * see: top-level $refs, allOf merges, anyOf/oneOf branches, property
 * $refs and nested objects. deepResolveSchema normalises all of those
 * into one plain schema before the form is built.
 * ========================================================================== */

import type { JsonSchema } from './mcp-client'

/** Marker for a schema node that references itself. Rendered as raw JSON. */
export const CIRCULAR_SCHEMA: JsonSchema = {
  type: 'object',
  __circular: true,
  description: 'Circular reference — enter as JSON.',
}

/** Follow a local JSON Pointer ("#/$defs/Foo", "#/definitions/Bar"). */
export function lookupJsonPointer(root: JsonSchema, ref: string): JsonSchema | null {
  if (typeof ref !== 'string' || ref.charAt(0) !== '#') return null
  if (ref === '#') return root
  if (ref.charAt(1) !== '/') return null
  const parts = ref.slice(2).split('/')
  let cur: unknown = root
  for (const part of parts) {
    const key = decodeURIComponent(part.replace(/~1/g, '/').replace(/~0/g, '~'))
    if (!cur || typeof cur !== 'object' || (cur as Record<string, unknown>)[key] === undefined) {
      return null
    }
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur as JsonSchema
}

interface AllOfAccumulator {
  base: JsonSchema
  props: Record<string, JsonSchema> | null
  required: string[]
}

function mergeAllOfInto(acc: AllOfAccumulator, sub: JsonSchema): void {
  if (!sub || typeof sub !== 'object') return
  for (const k of Object.keys(sub)) {
    if (k === '__circular') continue // a circular branch must not poison the merge
    if (k === 'properties') {
      acc.props = acc.props || {}
      Object.assign(acc.props, sub.properties)
    } else if (k === 'required' && Array.isArray(sub.required)) {
      for (const n of sub.required) if (!acc.required.includes(n)) acc.required.push(n)
    } else if (acc.base[k] === undefined) {
      acc.base[k] = sub[k]
    }
  }
}

/**
 * Resolve ONE schema node: follow $ref chains, merge allOf, unwrap
 * anyOf/oneOf to the first branch that is an object with properties
 * (else the first branch). `stack` holds schema objects on the current
 * resolution path; a repeat means a cycle → CIRCULAR_SCHEMA.
 * Does NOT recurse into properties — deepResolveSchema does that.
 */
export function resolveNode(schema: JsonSchema, root: JsonSchema, stack: JsonSchema[]): JsonSchema {
  if (!schema || typeof schema !== 'object') return schema || {}
  if (stack.includes(schema)) return CIRCULAR_SCHEMA
  if (typeof schema.$ref === 'string') {
    const target = lookupJsonPointer(root, schema.$ref)
    if (!target || typeof target !== 'object') {
      return {
        type: 'object',
        __circular: true,
        description: `Unresolved reference ${schema.$ref} — enter as JSON.`,
      }
    }
    if (stack.includes(target)) return CIRCULAR_SCHEMA
    // Push only the referrer, not the target — pushing the target would
    // falsely report every $ref as circular.
    const resolved = resolveNode(target, root, [...stack, schema])
    const merged: JsonSchema = { ...resolved }
    for (const k of Object.keys(schema)) if (k !== '$ref') merged[k] = schema[k]
    return merged
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length) {
    const acc: AllOfAccumulator = { base: {}, props: null, required: [] }
    const stack2 = [...stack, schema]
    for (const sub of schema.allOf) mergeAllOfInto(acc, resolveNode(sub, root, stack2))
    for (const k of Object.keys(schema)) {
      if (k === 'allOf') continue
      if (k === 'properties') {
        acc.props = acc.props || {}
        Object.assign(acc.props, schema.properties)
      } else if (k === 'required' && Array.isArray(schema.required)) {
        for (const n of schema.required) if (!acc.required.includes(n)) acc.required.push(n)
      } else if (acc.base[k] === undefined) {
        acc.base[k] = schema[k]
      }
    }
    if (acc.props) acc.base.properties = acc.props
    if (acc.required.length) acc.base.required = acc.required
    return acc.base
  }
  const branches = schema.anyOf || schema.oneOf
  if (Array.isArray(branches) && branches.length) {
    const stack3 = [...stack, schema]
    let picked: JsonSchema | null = null
    for (const branch of branches) {
      const b = resolveNode(branch, root, stack3)
      if (b?.properties && Object.keys(b.properties).length) {
        picked = b
        break
      }
    }
    if (!picked) picked = resolveNode(branches[0], root, stack3)
    const out: JsonSchema = { ...picked }
    for (const k of Object.keys(schema)) {
      if (k !== 'anyOf' && k !== 'oneOf') out[k] = schema[k]
    }
    return out
  }
  return schema
}

/**
 * Fully resolve a schema: resolveNode at every node, recursing into
 * properties / items / additionalProperties. Returns a fresh object
 * tree — the input schema is never mutated.
 */
export function deepResolveSchema(
  schema: JsonSchema,
  root: JsonSchema = schema,
  stack: JsonSchema[] = [],
): JsonSchema {
  if (!schema || typeof schema !== 'object') return schema
  const resolved = resolveNode(schema, root, stack)
  if (!resolved || typeof resolved !== 'object' || resolved.__circular) return resolved
  const out: JsonSchema = { ...resolved }
  const stack2 = [...stack, schema]
  if (resolved.properties && typeof resolved.properties === 'object') {
    out.properties = {}
    for (const [p, def] of Object.entries(resolved.properties)) {
      out.properties[p] = deepResolveSchema(def, root, stack2)
    }
  }
  if (resolved.items && typeof resolved.items === 'object') {
    out.items = deepResolveSchema(resolved.items, root, stack2)
  }
  if (resolved.additionalProperties && typeof resolved.additionalProperties === 'object') {
    out.additionalProperties = deepResolveSchema(resolved.additionalProperties, root, stack2)
  }
  return out
}

/**
 * First non-null entry of a type that may be a string or an array
 * (servers emit e.g. type: ["string", "null"]). With no usable explicit
 * type, infer from shape: properties → object, items → array.
 */
export function schemaType(def: JsonSchema | undefined): string {
  const t = def?.type
  if (Array.isArray(t)) {
    for (const entry of t) if (entry !== 'null') return entry
  } else if (typeof t === 'string' && t) {
    return t
  }
  if (def?.properties && Object.keys(def.properties).length) return 'object'
  if (def?.items) return 'array'
  if (def?.additionalProperties && typeof def.additionalProperties === 'object') return 'object'
  return 'string'
}

/**
 * Suggested parameter names for a free-form schema, mined from the tool
 * description's quoted identifiers ('type', "visibility", `affiliation`).
 * Suggestions only — capped at 8, deduped.
 */
export function extractSuggestedParams(description: string | undefined): string[] {
  const out: string[] = []
  if (!description) return out
  const re = /['"`]([A-Za-z][A-Za-z0-9_-]{0,29})['"`]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(description)) !== null && out.length < 8) {
    if (!out.includes(m[1])) out.push(m[1])
  }
  return out
}

/** Prefill value for a field: first example, else default. */
export function prefillValue(def: JsonSchema): unknown {
  if (Array.isArray(def.examples) && def.examples.length) return def.examples[0]
  if (def.default !== undefined) return def.default
  return undefined
}

/* ------------------------------------------------------------------ */
/* Lightweight structured-output validation                            */
/*                                                                     */
/* Validates structuredContent against a tool's outputSchema. Covers   */
/* the subset servers actually emit: type, properties, required,       */
/* items, enum, additionalProperties. Not a full JSON Schema engine —  */
/* unknown keywords are ignored rather than failing valid output.     */
/* ------------------------------------------------------------------ */

export interface ValidationIssue {
  path: string
  message: string
}

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

function matchesType(value: unknown, type: string): boolean {
  if (type === 'number') return typeof value === 'number'
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  return typeOf(value) === type
}

export function validateAgainstSchema(
  value: unknown,
  schema: JsonSchema,
  path = '$',
  issues: ValidationIssue[] = [],
): ValidationIssue[] {
  const resolved = deepResolveSchema(schema, schema, [])
  if (!resolved || resolved.__circular) return issues

  if (Array.isArray(resolved.enum) && resolved.enum.length) {
    if (!resolved.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
      issues.push({ path, message: `expected one of ${JSON.stringify(resolved.enum)}` })
      return issues
    }
  }

  const type = schemaType(resolved)
  const declared = resolved.type !== undefined || resolved.properties || resolved.items
  if (declared && !matchesType(value, type)) {
    issues.push({ path, message: `expected ${type}, got ${typeOf(value)}` })
    return issues
  }

  if (type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>
    for (const req of resolved.required || []) {
      if (obj[req] === undefined) issues.push({ path: `${path}.${req}`, message: 'required property missing' })
    }
    for (const [key, def] of Object.entries(resolved.properties || {})) {
      if (obj[key] !== undefined) validateAgainstSchema(obj[key], def, `${path}.${key}`, issues)
    }
    if (resolved.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!resolved.properties?.[key]) {
          issues.push({ path: `${path}.${key}`, message: 'additional property not allowed' })
        }
      }
    } else if (resolved.additionalProperties && typeof resolved.additionalProperties === 'object') {
      for (const [key, v] of Object.entries(obj)) {
        if (!resolved.properties?.[key]) {
          validateAgainstSchema(v, resolved.additionalProperties, `${path}.${key}`, issues)
        }
      }
    }
  }

  if (type === 'array' && Array.isArray(value) && resolved.items) {
    value.forEach((item, i) => validateAgainstSchema(item, resolved.items!, `${path}[${i}]`, issues))
  }

  return issues
}

/* ------------------------------------------------------------------ */
/* URI templates (RFC 6570 subset: {var} and {+var})                  */
/* ------------------------------------------------------------------ */

export function uriTemplateVars(template: string): string[] {
  const vars: string[] = []
  const re = /\{\+?([A-Za-z0-9_]+)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(template)) !== null) {
    if (!vars.includes(m[1])) vars.push(m[1])
  }
  return vars
}

export function expandUriTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\+?([A-Za-z0-9_]+)\}/g, (whole, name: string) => {
    const v = values[name]
    if (v === undefined || v === '') return whole
    // {+var} is reserved expansion (no encoding); {var} encodes.
    return whole.startsWith('{+') ? v : encodeURIComponent(v)
  })
}

/** Read a dotted/indexed JSON path like "content[0].text" or "$.sum". */
export function getJsonPath(value: unknown, path: string): unknown {
  const clean = path.replace(/^\$\.?/, '')
  if (!clean) return value
  const parts = clean.match(/[^.[\]]+|\[(\d+)\]/g) || []
  let cur: unknown = value
  for (const part of parts) {
    const key = part.startsWith('[') ? part.slice(1, -1) : part
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}
