// Strict validation of the arguments a model sends to a tool.
//
// The model is untrusted. Its arguments are parsed and checked against the
// tool's own declared schema before the tool runs: bad JSON, a missing
// required field, a wrong type, a value outside an enum or a field the tool
// does not declare all reject the call, and a rejected call has no side effect.
// Nothing is coerced (a string is not turned into a number).

type Schema = { type?: string | string[]; properties?: Record<string, any>; required?: string[]; enum?: unknown[]; items?: any }
export type ArgsResult = { ok: true; args: Record<string, unknown> } | { ok: false; error: string }

const MAX_STRING = 20_000
const MAX_ITEMS = 100

function typeOk(v: unknown, t: string): boolean {
  switch (t) {
    case 'string': return typeof v === 'string'
    case 'number': return typeof v === 'number' && Number.isFinite(v)
    case 'integer': return typeof v === 'number' && Number.isInteger(v)
    case 'boolean': return typeof v === 'boolean'
    case 'array': return Array.isArray(v)
    case 'object': return typeof v === 'object' && v !== null && !Array.isArray(v)
    case 'null': return v === null
    default: return false
  }
}

function check(v: unknown, s: Schema, path: string): string | null {
  const types = s.type === undefined ? null : Array.isArray(s.type) ? s.type : [s.type]
  if (types && !types.some((t) => typeOk(v, t))) return `${path} must be ${types.join(' or ')}`
  if (s.enum && !s.enum.includes(v as never)) return `${path} must be one of ${s.enum.map((x) => String(x)).join(', ')}`
  if (typeof v === 'string' && v.length > MAX_STRING) return `${path} is too long`
  if (Array.isArray(v)) {
    if (v.length > MAX_ITEMS) return `${path} has too many items`
    if (s.items) for (let i = 0; i < v.length; i++) { const e = check(v[i], s.items, `${path}[${i}]`); if (e) return e }
  }
  return null
}

export function parseToolArgs(rawJson: string | null | undefined, schema: Schema): ArgsResult {
  const raw = String(rawJson ?? '')
  let parsed: unknown
  if (!raw.trim()) {
    // some models send nothing for a tool with no arguments; that is only fine when none are required
    if ((schema.required ?? []).length) return { ok: false, error: 'The arguments were empty, but this tool needs some.' }
    parsed = {}
  } else {
    try { parsed = JSON.parse(raw) } catch { return { ok: false, error: 'The arguments were not valid JSON.' } }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { ok: false, error: 'The arguments must be a JSON object.' }
  const args = parsed as Record<string, unknown>
  const props = schema.properties ?? {}
  for (const k of schema.required ?? []) {
    if (!(k in args) || args[k] === undefined) return { ok: false, error: `Missing required argument: ${k}.` }
  }
  for (const [k, v] of Object.entries(args)) {
    if (!(k in props)) return { ok: false, error: `Unexpected argument: ${k.slice(0, 40)}.` }
    const e = check(v, props[k] ?? {}, k)
    if (e) return { ok: false, error: `Invalid argument: ${e}.` }
  }
  return { ok: true, args }
}
