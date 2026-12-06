#!/usr/bin/env node
// ICM documentation and contract validation.
//
// This is deliberately dependency-free: it runs with the Node already required
// by the repository. It validates documentation and manifests; it never proves
// a workflow is verified and never grants a tool permission.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..')
const errors = []
const warnings = []
const checked = { manifests: 0, files: 0, links: 0, stages: 0, tools: 0 }

const rel = (p) => relative(ROOT, p).split(sep).join('/')
const fail = (msg) => errors.push(msg)
const warn = (msg) => warnings.push(msg)
const read = (p) => readFileSync(p, 'utf8')
const exists = (p) => existsSync(p)

function walk(dir, out = []) {
  if (!exists(dir)) return out
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === '.wrangler' || name === 'dist') continue
    const p = join(dir, name)
    const s = statSync(p)
    if (s.isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

// --- a small JSON Schema subset -------------------------------------------
function loadSchema(path) {
  return JSON.parse(read(path))
}
const manifestSchema = loadSchema(join(ROOT, '_schemas/context-manifest.schema.json'))
const stepSchema = loadSchema(join(ROOT, '_schemas/execution-step.schema.json'))
const profileSchema = loadSchema(join(ROOT, '_schemas/model-profile.schema.json'))

function resolveRef(ref, root) {
  if (ref.startsWith('#/')) {
    let cur = root
    for (const part of ref.slice(2).split('/')) cur = cur?.[part.replace(/~1/g, '/').replace(/~0/g, '~')]
    return cur
  }
  if (ref.endsWith('execution-step.schema.json')) return stepSchema
  if (ref.endsWith('context-manifest.schema.json')) return manifestSchema
  if (ref.endsWith('model-profile.schema.json')) return profileSchema
  return null
}

function typeOf(v) {
  if (Array.isArray(v)) return 'array'
  if (v === null) return 'null'
  if (Number.isInteger(v)) return 'integer'
  return typeof v
}

function validate(value, schema, root, path, out) {
  if (!schema || typeof schema !== 'object') return
  if (schema.$ref) {
    const target = resolveRef(schema.$ref, root)
    if (!target) out.push(`${path}: unresolved $ref ${schema.$ref}`)
    else validate(value, target, root, path, out)
    return
  }
  for (const sub of schema.allOf ?? []) validate(value, sub, root, path, out)
  if (schema.if) {
    const cond = []
    validate(value, schema.if, root, path, cond)
    if (cond.length === 0 && schema.then) validate(value, schema.then, root, path, out)
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    const actual = typeOf(value)
    const ok = types.some((t) => (t === 'number' ? actual === 'number' || actual === 'integer' : t === actual))
    if (!ok) { out.push(`${path}: expected ${types.join('|')}, got ${actual}`); return }
  }
  if (schema.enum && !schema.enum.includes(value)) out.push(`${path}: ${JSON.stringify(value)} is not one of ${schema.enum.join(', ')}`)
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) out.push(`${path}: shorter than ${schema.minLength}`)
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) out.push(`${path}: does not match ${schema.pattern}`)
    if (schema.format === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) out.push(`${path}: not a date`)
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) out.push(`${path}: below minimum ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) out.push(`${path}: above maximum ${schema.maximum}`)
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) out.push(`${path}: needs at least ${schema.minItems} items`)
    if (schema.items) value.forEach((v, i) => validate(v, schema.items, root, `${path}[${i}]`, out))
    if (schema.uniqueItems) {
      const seen = new Set()
      for (const v of value) { const k = JSON.stringify(v); if (seen.has(k)) out.push(`${path}: duplicate item ${k}`); seen.add(k) }
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required ?? []) if (!(key in value)) out.push(`${path}: missing required "${key}"`)
    const props = schema.properties ?? {}
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!(key in props)) out.push(`${path}: unexpected "${key}"`)
    }
    for (const [key, sub] of Object.entries(props)) if (key in value) validate(value[key], sub, root, `${path}.${key}`, out)
  }
}

// --- manifests -------------------------------------------------------------
const manifestPaths = walk(join(ROOT, 'workflows')).filter((p) => p.endsWith('/manifest.json'))
if (!manifestPaths.length) fail('no workflow manifests found')

const toolSource = read(join(ROOT, 'api/src/tools.ts'))
const toolNames = new Set([...toolSource.matchAll(/fn\('([a-z0-9_]+)'/g)].map((m) => m[1]))
checked.tools = toolNames.size

for (const mp of manifestPaths.sort()) {
  const name = rel(mp)
  checked.manifests++
  let m
  try { m = JSON.parse(read(mp)) } catch (e) { fail(`${name}: invalid JSON (${e.message})`); continue }
  const out = []
  validate(m, manifestSchema, manifestSchema, name, out)
  for (const e of out) fail(e)
  if (out.length) continue

  // files exist and are inside the repository
  for (const f of [...m.required_files, ...m.optional_references]) {
    const abs = resolve(ROOT, f.path)
    if (!abs.startsWith(ROOT + sep)) { fail(`${name}: path escapes the repository: ${f.path}`); continue }
    if (!exists(abs)) fail(`${name}: missing file ${f.path}`)
    else checked.files++
  }
  const mandatory = m.required_files.filter((f) => f.mandatory)
  if (!mandatory.some((f) => f.role === 'governance')) fail(`${name}: no mandatory governance file`)
  if (!mandatory.some((f) => f.role === 'contract')) fail(`${name}: no mandatory contract file`)

  // stages
  for (const s of m.stages) {
    checked.stages++
    if (s.side_effect === 'external_send' || s.side_effect === 'financial') {
      if (s.approval === 'none') fail(`${name}: stage ${s.id} has ${s.side_effect} without approval`)
    }
    if (s.execution === 'HUMAN_APPROVAL' && s.approval === 'none') fail(`${name}: stage ${s.id} is human approval but approval is none`)
    if (s.execution === 'DETERMINISTIC' && s.budget.tokens > 0) warn(`${name}: stage ${s.id} is deterministic but has a token budget`)
  }
  const ids = m.stages.map((s) => s.id)
  if (new Set(ids).size !== ids.length) fail(`${name}: duplicate stage ids`)

  // budgets
  const b = m.context_budget
  for (const [role, n] of Object.entries(b.role_budgets)) {
    if (n > b.max_input_tokens) fail(`${name}: role budget ${role} exceeds max_input_tokens`)
  }
  if (b.mandatory_overflow !== 'fail') fail(`${name}: mandatory_overflow must be fail`)

  // tools
  for (const t of m.dependencies.tools) {
    if (!toolNames.has(t)) fail(`${name}: tool "${t}" is not defined in api/src/tools.ts`)
  }

  // status evidence
  if (m.status === 'verified') {
    if (!m.runtime_evidence?.length) fail(`${name}: verified without runtime evidence`)
    if (!m.evaluation_evidence?.length) fail(`${name}: verified without evaluation evidence`)
  }
  if (m.status === 'implemented' && !m.runtime_evidence?.length) {
    fail(`${name}: implemented without runtime evidence`)
  }

  // workflow dependency cycles
  const deps = m.dependencies.workflows ?? []
  if (deps.includes(m.id)) fail(`${name}: workflow depends on itself`)
}

// dependency graph cycles across manifests
{
  const graph = new Map()
  for (const mp of manifestPaths) {
    try {
      const m = JSON.parse(read(mp))
      graph.set(m.id, m.dependencies?.workflows ?? [])
    } catch { /* already reported */ }
  }
  const visiting = new Set(), done = new Set()
  const visit = (id, trail) => {
    if (done.has(id)) return
    if (visiting.has(id)) { fail(`workflow dependency cycle: ${[...trail, id].join(' -> ')}`); return }
    visiting.add(id)
    for (const d of graph.get(id) ?? []) if (graph.has(d)) visit(d, [...trail, id])
    visiting.delete(id)
    done.add(id)
  }
  for (const id of graph.keys()) visit(id, [])
}

// --- links -----------------------------------------------------------------
const markdown = walk(ROOT).filter((p) => p.endsWith('.md'))
for (const p of markdown) {
  // Drop fenced code blocks and inline code: query syntax there is not a link.
  const text = read(p).replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '')
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    let target = m[1]
    if (/^(https?:|mailto:|tel:|#)/i.test(target) || target.includes('{')) continue
    target = target.split('#')[0]
    if (!target) continue
    const abs = resolve(dirname(p), decodeURIComponent(target))
    checked.links++
    if (!abs.startsWith(ROOT + sep)) { fail(`${rel(p)}: link escapes the repository: ${m[1]}`); continue }
    if (!exists(abs)) fail(`${rel(p)}: broken link ${m[1]}`)
  }
}

// --- secrets ---------------------------------------------------------------
const secretPatterns = [
  /(?:^|[^A-Za-z0-9])(?:sk|gsk|re|whsec)_[A-Za-z0-9]{20,}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /Bearer\s+[A-Za-z0-9._-]{20,}/g,
]
for (const p of markdown) {
  const text = read(p)
  for (const re of secretPatterns) {
    for (const m of text.matchAll(re)) fail(`${rel(p)}: possible secret ${m[0].slice(0, 12)}…`)
  }
}

// --- duplicate guidance (warning) -----------------------------------------
{
  const seen = new Map()
  for (const p of markdown.filter((x) => /(^|\/)(_shared|workflows)\//.test(rel(x)))) {
    for (const line of read(p).split('\n')) {
      const t = line.trim()
      if (!t.startsWith('- ') || t.length < 60) continue
      const key = t.toLowerCase().replace(/\s+/g, ' ')
      const prev = seen.get(key)
      if (prev && prev !== rel(p)) warn(`duplicate guidance in ${prev} and ${rel(p)}: ${t.slice(0, 70)}…`)
      else seen.set(key, rel(p))
    }
  }
}

// --- model profiles --------------------------------------------------------
for (const p of [join(ROOT, '_templates/model-profile.json')]) {
  if (!exists(p)) continue
  const out = []
  try { validate(JSON.parse(read(p)), profileSchema, profileSchema, rel(p), out) } catch (e) { fail(`${rel(p)}: ${e.message}`) }
  for (const e of out) fail(e)
}

// --- generated registry freshness -----------------------------------------
{
  const registry = join(ROOT, 'api/src/icm-registry.ts')
  const gen = join(ROOT, 'api/scripts/generate-icm-registry.mjs')
  if (exists(registry)) {
    if (!exists(gen)) fail('api/src/icm-registry.ts exists but its generator is missing')
    else {
      // The generator prints the registry to stdout with --stdout. Compare.
      const { execFileSync } = await import('node:child_process')
      try {
        const fresh = execFileSync(process.execPath, [gen, '--stdout'], { cwd: ROOT, encoding: 'utf8' })
        const current = read(registry)
        const hash = (s) => createHash('sha256').update(s).digest('hex')
        if (hash(fresh) !== hash(current)) fail('api/src/icm-registry.ts is stale; run node api/scripts/generate-icm-registry.mjs')
      } catch (e) {
        fail(`could not regenerate the ICM registry: ${e.message}`)
      }
    }
  }
}

// --- report ----------------------------------------------------------------
console.log(`ICM validation: ${checked.manifests} manifests, ${checked.stages} stages, ${checked.files} files, ${checked.links} links, ${checked.tools} tools`)
if (warnings.length) {
  console.log(`\n${warnings.length} warning(s):`)
  for (const w of warnings) console.log(`  ! ${w}`)
}
if (errors.length) {
  console.error(`\n${errors.length} error(s):`)
  for (const e of errors) console.error(`  x ${e}`)
  process.exit(1)
}
console.log('\nOK: documentation and manifests validate.')
