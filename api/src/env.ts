// What the Worker is given. Secrets are set with `wrangler secret put`.
export type Env = {
  DATABASE_URL: string
  GROQ_API_KEY?: string
  RESEND_API_KEY?: string
  PLACES_API_KEY?: string
  // who may sign in, comma separated (the owner's addresses)
  ALLOWED_EMAILS: string
  // outreach sends from here; replies come back to replies+<id>@REPLY_DOMAIN
  FROM_ADDRESS: string        // e.g. "Bops at Zome <bops@usezome.com>"
  REPLY_DOMAIN: string        // e.g. reply.usezome.com
  FORWARD_TO: string          // where a copy of every reply goes, e.g. bops@usezome.com
  LOGIN_FROM: string          // sender of sign-in codes, e.g. "Zome Agents <agents@usezome.com>"
  WORKSPACE: string           // 'zome'
}

// Parameterised SQL: text with $1, $2…, rows back. Neon over HTTP in the
// Worker; node-postgres in tests.
export type Sql = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>

// Everything a handler needs, so tests can swap the network and the clock.
export type Deps = {
  env: Env
  sql: Sql
  fetch: typeof fetch
  now: () => Date
}
