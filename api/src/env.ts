// What the Worker is given. Secrets are set with `wrangler secret put`.
export type Env = {
  DATABASE_URL: string
  GROQ_API_KEY?: string
  RESEND_API_KEY?: string
  PLACES_API_KEY?: string
  // optional Overpass mirror, tried before the built-in list
  OVERPASS_URL?: string
  // minimum gap between Overpass requests inside one discovery run, in ms
  // (default 1000: the public servers ask for fair use)
  DISCOVERY_MIN_INTERVAL_MS?: string
  RUN_STALE_SECONDS?: string
  RUN_ABANDON_SECONDS?: string
  RUN_MAX_WALL_SECONDS?: string
  // Stage 3: token budget for the extra (memory/task) context, and for one model input. Defaults 1200 and 5000.
  CONTEXT_EXTRA_TOKENS?: string
  CONTEXT_INPUT_TOKENS?: string
  // '1' re-reads every multi-step answer with a second model call. Off by default: the check
  // is on for runs that leave drafts, which is where a wrong fact does harm, and it costs tokens.
  REVIEW_ALL?: string
  // signing secret of the Resend webhook that delivers replies (whsec_…)
  RESEND_WEBHOOK_SECRET?: string
  // a Full access Resend key, used only to read received replies (a Sending
  // access key cannot); falls back to RESEND_API_KEY
  RESEND_READ_KEY?: string
  // Zome's read-only window for agents (Zome ADR-0072)
  ZOME_API_KEY?: string
  TAVILY_API_KEY?: string
  // optional mailbox verification provider; without it, an email can reach
  // syntax_valid or domain_verified but never verified
  EMAIL_VERIFY_API_KEY?: string
  // Sending an email without a person approving it is OFF unless this is exactly
  // 'true'. An agent's own approvals setting alone never lets an external email go.
  AUTO_SEND_ENABLED?: string
  // ICM: load the selected workflow's declared context. Off by default.
  ICM_ENABLED?: string
  // ICM: route plan/act/review by measured model profiles. Off by default.
  ICM_MODEL_ROUTING?: string
  // Model routing policy: 'quality' (default, most preferred acceptable model) or 'cost' (cheapest acceptable by known price).
  MODEL_ROUTING_POLICY?: string
  APP_URL?: string
  WEBSITE_URL?: string         // the website in every email's footer
  SOCIAL_LINKEDIN?: string
  SOCIAL_X?: string
  SOCIAL_INSTAGRAM?: string
  SOCIAL_FACEBOOK?: string            // defaults to https://agents.usezome.com
  ZOME_API_URL?: string
  // who may sign in, comma separated (the owner's addresses)
  ALLOWED_EMAILS: string
  // outreach sends from here; replies come back to replies+<id>@REPLY_DOMAIN
  FROM_ADDRESS: string        // e.g. "Bops from Zome <bops@usezome.com>"
  REPLY_DOMAIN: string        // e.g. reply.usezome.com
  FORWARD_TO: string          // where a copy of every reply goes, e.g. bops@usezome.com
  LOGIN_FROM: string          // sender of sign-in codes, e.g. "Bilnions <agents@usezome.com>"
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
  close?: () => Promise<void>
}
