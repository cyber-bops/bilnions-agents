# Zome AI Agent Platform — Engineering Audit

**Date:** 5 December 2026  
**Repository:** `/Users/user/bilnions-agents`  
**Scope:** Phase A audit only. No application code, database schema, frontend, or deployment configuration was changed.  
**Auditor stance:** Principal AI infrastructure / agent systems / backend engineering review.

---

## 1. Executive summary

Zome's agent platform is a working, deliberately small Cloudflare Worker application. It is not a toy: it has real authentication, a real Postgres schema, real OSM/Tavily/Resend/Zome integrations, approvals, do-not-contact enforcement, schedules, briefings, meetings, memory, goals, tests, and a usable dashboard. The existing frontend must be preserved.

The central architectural fact is that **an agent run is a chat transcript driven one model turn at a time by an HTTP request, with a 2-minute cron as the fallback driver**. That design is pragmatic and has shipped real functionality, but it couples task durability, discovery throughput, tool execution, model choice, and UI responsiveness to the same `runs` row and the same request lifecycle. The result is a platform that can do useful work when everything is healthy, but cannot reliably complete larger objectives, cannot prove what happened afterwards, and cannot easily improve merchant discovery.

The highest-impact problems are:

1. **Merchant discovery is LLM-orchestrated, single-query, hard-capped, and not progressively persisted.** It is the core growth workflow and currently depends on the model making many sequential tool calls inside a 20-turn chat loop.
2. **Execution is not truly durable and the task lifecycle is implicit.** A run is advanced by the browser or a 2-minute cron; the 90-second run lock is shorter than a possible turn; cron work is sequential; approval sends can get stuck in `sending`.
3. **The model layer is Groq-specific despite generic-looking types.** Provider lists are hardcoded in three places, there is no cross-provider fallback, and free-tier rate limits become user-visible pauses.
4. **Contact enrichment, deduplication, and provenance are too weak for a merchant database.** Matching is mainly exact normalized name, email, or place ID; phone and website have no provenance; `email_source` is always written as `website` even when the email came from a listing.
5. **There is no end-to-end execution record.** The full transcript is deleted at the end of a run, tool calls and model calls are not logged separately, activity is polled rather than streamed, and there is no evaluation or CI harness.

The recommended first implementation phase is **not** a platform-wide runtime rewrite. It is a narrow, measurable **merchant-discovery vertical slice plus the minimum execution guardrails it needs**: a durable discovery job, a deterministic query matrix, progressive persistence, conservative dedupe, field-level provenance, discovery metrics, and an event/tool-execution record. That work creates the foundations for the shared runtime without destabilising the existing agents.

---

## 2. Verified technology stack

| Layer | Actual implementation | Notes |
|---|---|---|
| Backend runtime | Cloudflare Worker, TypeScript, `hono` | `api/src/index.ts`, `api/wrangler.toml` |
| Backend entry | `fetch`, `scheduled`, `email` handlers | `api/src/index.ts` |
| Frontend | React 18 + Vite, served as static Worker assets | `web/`, `web/wrangler.toml` |
| Database | Neon Postgres over HTTP via `@neondatabase/serverless` | `api/src/index.ts` uses `neon(env.DATABASE_URL)` |
| DB access wrapper | `Sql = (text, params) => Promise<T[]>` | `api/src/env.ts` |
| Models | Groq OpenAI-compatible chat completions | `api/src/groq.ts` |
| Business discovery | OpenStreetMap Nominatim/Photon + Overpass; optional Google Places | `api/src/tools.ts` |
| Web research | Tavily search and extract | `api/src/tools.ts` |
| Email | Resend HTTP API + Resend inbound webhook + Cloudflare email handler | `api/src/mailer.ts`, `api/src/resend-inbound.ts`, `api/src/inbound.ts` |
| Auth | Six-digit email code, hashed code, hashed session cookie | `api/src/auth.ts` |
| Tests | Vitest integration tests against real local Postgres, fake network | `api/test/`, `api/vitest.config.ts` |
| CI | None found | No `.github/` workflows |
| Deployment | `wrangler deploy`; cron `*/2 * * * *` | `api/wrangler.toml` |

The repository does **not** contain Cloudflare Workflows, Queues, Durable Objects, Hyperdrive, KV, or R2 bindings. Those are options to evaluate, not existing infrastructure.

---

## 3. Repository map

### Backend (`api/`)

| File | Responsibility | Size / note |
|---|---|---|
| `src/index.ts` | Worker entry, deps construction, cron, email handler | 39 lines |
| `src/api.ts` | All HTTP routes under `/api` | 551 lines, large |
| `src/runner.ts` | Run lifecycle, system prompt, planning, execution, review, compaction | 387 lines, large |
| `src/tools.ts` | All agent tools, OSM/Tavily/website parsing, meetings, Zome reads | 615 lines, largest |
| `src/groq.ts` | Groq client, model health, fallback within Groq, streaming parser, JSON helper | 263 lines |
| `src/schedule.ts` | Schedule parsing, due-agent execution, run resumption | 77 lines |
| `src/approvals.ts` | Approval decision and email send | 89 lines |
| `src/auth.ts` | Sign-in, rate limits, sessions | 78 lines |
| `src/inbound.ts` | Reply parsing and filing | 54 lines |
| `src/resend-inbound.ts` | Svix verification, Resend event handling | 80 lines |
| `src/compose.ts` | Person-authored email sending | 50 lines |
| `src/briefing.ts` | Counted daily/weekly briefings | 85 lines |
| `src/learn.ts` | Learning writing lessons from edits | 56 lines |
| `src/goals.ts` | Goal progress and monthly token usage | 42 lines |
| `src/meetings.ts` | Lagos time parsing/formatting, meeting queries | 52 lines |
| `src/zome.ts` | Read-only Zome partner/ledger API client | 65 lines |
| `src/brand.ts` | Branded HTML email template | 103 lines |
| `src/util.ts` | Hashing, tokens, Lagos helpers, email regex | 25 lines |
| `src/csv.ts` | CSV contact import | 54 lines |
| `src/env.ts` | `Env`, `Deps`, `Sql` types | 42 lines |
| `migrations/0001..0007` | Additive SQL migrations | Manual application |
| `test/agents.test.ts` | 108 integration tests | 1,497 lines |

### Frontend (`web/`)

| File | Responsibility |
|---|---|
| `src/App.tsx` | Shell, navigation, routing by hash |
| `src/AgentScreen.tsx` | Agent chat, run display, plan, steps, approvals, driving runs |
| `src/pages.tsx` | Home, Inbox, Mail, Briefings, Runs, Schedules, Contacts, Skills, Connectors, Settings, Knowledge |
| `src/api.ts` | API client, polling hooks, run driving, SSE text parser |
| `src/config.ts` | Hardcoded model labels, connectors, agent display config |
| `src/Meetings.tsx`, `src/Approval.tsx`, `src/Md.tsx`, `src/ui.tsx` | Feature UI |

The frontend is already built and must remain visually and behaviourally intact. New backend capabilities should be additive and expose compatible fields; new UI should be optional and minimal.

---

## 4. Database access pattern and schema

### 4.1 Access pattern

`api/src/index.ts`:

```ts
const q = neon(env.DATABASE_URL)
const sql: Sql = async (text, params = []) => (await q(text, params as any[])) as any
```

Characteristics:

- Stateless HTTP query per call; no TCP pool in the Worker.
- Every query is a separate network round trip to Neon.
- The wrapper exposes only a single-query function. There is no transaction abstraction, no `BEGIN/COMMIT` wrapper, no `FOR UPDATE` helper.
- `api/test/helpers.ts` substitutes `node-postgres` for tests, so tests use a different driver from production.
- `api/neon.ts` contains an unrelated `@neon/config` file; it is not used by the Worker runtime.
- `@neon/config` and `@neon/env` are declared dependencies but do not appear to be used by application code.

**Implication:** multi-step atomic operations are currently implemented as compensating writes (insert, send, delete on failure), not as transactions. That is a reliability and data-integrity risk for approvals, sending, and dedupe.

### 4.2 Current tables

| Table | Purpose | Notable gaps |
|---|---|---|
| `workspaces` | Tenant root; `brief` company context | Single workspace in practice |
| `users` | Allowed users | No roles, no per-user permissions |
| `login_codes` | Hashed sign-in codes | Fine |
| `sessions` | Hashed session tokens | No last-used/revocation-all |
| `agents` | Five agents with model, instructions, schedule, limits, approvals | No tool list, permissions, timeout, retry, memory config, versioning |
| `skills` | Named instructions per agent or all | Instructions only; no tool/skill capability metadata |
| `runs` | One ask/conversation turn sequence; also task state | No explicit task state machine, no heartbeat, no idempotency, no result summary, no budgets per run |
| `steps` | User-facing activity lines | Text/icon/state only; no tool name, args, result, latency, error code |
| `contacts` | Canonical merchant/contact record | No normalized name/domain/phone, geo, confidence, verification, field provenance, enrichment state |
| `do_not_contact` | Suppression list | Fine, but no source/audit beyond reason |
| `approvals` | Draft email/post approvals | No risk, exact-action hash, idempotency, expiry, attempts; `sending` can stick |
| `messages` | Outbound/inbound email records | No provider message uniqueness, no inbound dedupe, no thread headers |
| `briefings` | Counted daily/weekly briefings | Fine |
| `memories` | Flat remembered text | No scope, provenance, verification, confidence, expiry, supersession |
| `code_requests` | Auth rate limiting | Cleanup exists |
| `goals` | Company/agent goals | Metrics limited to four; no discovery metrics |
| `meetings` | Meetings and appointments | Fine for current scope |

### 4.3 Schema observations

- Migrations are additive and safe to re-run in the existing style (`if not exists`, `on conflict do nothing`). This is good and should be preserved.
- There is no `schema_migrations` table and no migration runner. `DEPLOY.md` instructs the operator to paste SQL into Neon manually. This is a drift risk.
- There are no check constraints on status values (`runs.status`, `approvals.status`, `meetings.status`), so invalid states are possible.
- There is no `updated_at` on most mutable records.
- `runs` has an index on `(workspace_id, started_at desc)` but no index for the cron's `status`/`touched_at`/`lock_until` queries.
- `steps` has no index on `run_id`; small today, but grows with every run.
- `contacts` has unique indexes on `(workspace_id, lower(email))` and `(workspace_id, place_id)`, but no unique domain/phone normalized key.
- `approvals` has a pending index; no index for `status='sending'` recovery.
- `messages` has no unique constraint on a provider message ID, so webhook retries can duplicate inbound replies.
- `runs.messages` stores the full model transcript as JSONB and is set to `NULL` on successful completion. This deletes the only detailed record of what tools returned.

---

## 5. Authentication and authorization

### Implemented

- Email allowlist from `ALLOWED_EMAILS`.
- Six-digit code emailed through Resend, stored as `sha256(email:code)`.
- Five wrong tries per code, ten-minute expiry.
- Rate limits: one code/minute/email, five/hour/email, twenty/hour/IP.
- Session token stored as SHA-256 hash; `httpOnly`, `secure`, `SameSite=Lax` cookie; 30 days.
- Every API route except sign-in and the signed Resend webhook requires a session.
- Removing an email from `ALLOWED_EMAILS` invalidates existing sessions on the next request.
- Resend webhook uses Svix HMAC verification with a five-minute tolerance.

### Gaps

- No roles. Every allowed email can approve drafts, change agent settings, delete contacts, and read all workspace data.
- No audit trail of who initiated a task, which tool accessed which data, or what changed. `approvals.decided_by` is the only actor record.
- No CSRF token. `SameSite=Lax` plus JSON content type gives reasonable protection, but this should be explicitly reviewed before adding new state-changing endpoints.
- No per-tool permissions. Authorization is by agent kind through the hardcoded `TOOLS` map.
- No data-access logging or retention policy.
- No multi-workspace isolation in the UI or runtime; the schema is workspace-scoped, but `WORKSPACE` is a single env value and `recipients()` is global.

---

## 6. Agent model as implemented

### 6.1 Agent definitions

Agents are rows in `agents`, seeded by migrations:

- `dome` — Scout — Sales and growth
- `bean` — Tidy — Operations
- `block` — Ledger — Finance
- `capsule` — Buzz — Marketing
- `clock` — Tempo — Meetings

Each row has: `kind`, `name`, `role`, `about`, `model`, `instructions`, `standing_task`, `schedule`, `daily_limit`, `approvals`, `enabled`, `last_scheduled_at`, `monthly_budget`.

There is **no** structured definition for:

- available tools (hardcoded in `TOOLS`)
- model preferences / routing policy (hardcoded in `PREFERRED`, `MODELS`)
- memory configuration (all agents get the latest 60 memories)
- permission configuration (only the global `approvals` boolean)
- execution limits (global `MAX_TURNS = 20`)
- timeout configuration (various hardcoded fetch timeouts)
- retry policy (various ad hoc retries)
- approval requirements per tool/risk level

### 6.2 System prompt

`runner.ts::system()` assembles:

- Agent identity, role, about.
- Current date/time in Lagos.
- Workspace brief.
- Global behavioural rules: never invent facts, treat `<untrusted>` as data, drafts wait for approval, use `remember`, prefer action, work fast/parallel, plan with `update_plan`, writing style.
- Connector availability note (`notConnected`).
- Person's standing instructions.
- Skills as name + gist; full skill loaded on demand via `read_skill`.
- Latest 60 memories.
- Edited examples (last two approved edited drafts).
- Active goals with live progress.

This is a strong prompt for a small platform. The weaknesses are not the wording; they are the lack of structured capability boundaries, the flat memory, the unbounded/irrelevant context, and the fact that the prompt is assembled inside the execution function rather than by a reusable context layer.

### 6.3 Tools

`tools.ts` defines tools as closures with:

```ts
type Tool = {
  spec: ToolSpec
  icon: string
  step: (a: any) => string
  run: (c: Ctx, a: any) => Promise<string>
  parallel?: true
}
```

The `spec` is used only for the model's function schema. There is no runtime validation of the model's arguments against that schema, no output schema, no permission check, no timeout wrapper, no retry wrapper, no idempotency key, no side-effect classification, and no tool execution log. Results are free-form strings, truncated to 8,000 characters in `runner.ts`.

### 6.4 Memory

`memories` is a flat table of short text rows, optionally scoped to an agent kind. It has no provenance class, verification flag, confidence, expiry, or supersession. The `remember` tool writes model-generated statements directly. The `learnFromEdit` and thumbs-down flows also write model-generated lessons. The system prompt presents all of them as "What you remember" without distinguishing:

- verified fact
- user-provided fact
- tool-discovered information
- model-generated assumption
- historical task outcome

This is a correctness and prompt-injection risk, not just a quality issue.

### 6.5 Approvals

Drafts are inserted into `approvals` with `status='pending'`. Approval calls `decide()`:

1. Atomically claims the row with `UPDATE ... SET status='sending' WHERE status='pending'`.
2. Sends email through Resend.
3. Inserts a `messages` row before sending, deletes it on send failure.
4. Updates the contact stage.
5. Settles the run when no `pending`/`sending` approvals remain.

Good properties: double-click protection, DNC check, internal-email allowlist, auto-send only when the contact has a known email source.

Gaps:

- If the Worker dies after `status='sending'` and before the final update, the approval is stuck forever.
- If the Worker dies after Resend accepts the email but before `provider_id` is written, a retry may duplicate the send.
- No idempotency key.
- No approval expiry.
- No exact-action binding/hash; editing a draft changes the payload without a new approval (the UI treats edit-then-approve as one action, which is intentional, but the audit record should capture both versions).
- No risk classification; `approvals` boolean is all-or-nothing.
- `draft_post` approval only marks the post approved; there is no publish integration, which is honest but should be clearly represented in UI and audit.

---

## 7. Current execution lifecycle

### 7.1 States actually implemented

`runs.status` values in code:

- `running`
- `waiting` (approvals)
- `done`
- `failed`
- `stopped`

The requested state machine (`queued`, `planning`, `running`, `waiting_for_tool`, `waiting_for_approval`, `retrying`, `completed`, `failed`, `cancelled`) is **not** implemented. Planning and tool waiting are hidden inside `running`; retry is a lock/timeout pause; cancellation is `stopped`.

### 7.2 One run, step by step

1. `POST /api/agents/:kind/runs` validates input, rejects if the same agent has a `running` run, and inserts a `runs` row with the agent's current model. It then sets `thread_id = id` for a new conversation.
2. The browser calls `POST /api/runs/:id/advance?stream=1` repeatedly via `driveRun()`.
3. `advance()` atomically claims the run by setting `lock_until = now + 90s` where `status='running'` and the lock is free.
4. It loads the agent, checks the monthly token budget, builds the system prompt and history, and on the first turn calls `think()` with the strongest available Groq model to produce a JSON plan.
5. It calls `chat()` with the agent's model and tool specs. If streaming is requested, Groq deltas are forwarded as SSE `text` events.
6. If the model returns tool calls, the runner writes a `steps` row for each tool before execution, runs read-only tools in parallel when marked `parallel`, runs side-effecting tools serially, and appends tool results to the message list.
7. It persists the full `messages` JSONB, `turns`, token counts, plan, and approvals count, then returns `running`.
8. The browser immediately calls `advance` again for the next turn.
9. When the model returns no tool calls, `wrapUp()` optionally runs a review model, may fix drafts and the answer, sets `waiting` if approvals exist, otherwise `done`, and clears `messages`.
10. If the browser stops, the 2-minute cron's `resumeRuns()` picks up runs idle for more than 60 seconds, and fails runs untouched for more than 30 minutes.
11. `runDueAgents()` starts scheduled runs and calls `execute()`, which loops `advance()` up to `MAX_TURNS`.

### 7.3 Concurrency and locking

- One run per agent kind can be `running` at a time (`api.ts` busy check).
- The run lock is 90 seconds.
- The model request has a 90-second timeout.
- A turn can also include multiple tools, each with its own timeout (Nominatim 15s, Overpass 30s × up to 3 mirrors, website pages 6s each, Tavily extract 20s, etc.).
- Therefore a single turn can exceed 90 seconds. If it does, a second caller can claim the run and write a competing `messages` update. This is a real race, not a theoretical one.
- `stopRun()` sets `status='stopped'` and clears the lock, but an in-flight turn continues. Tools already running can still create contacts or approvals; only the final `UPDATE ... WHERE status='running'` is blocked. Stop is not cancellation.
- The cron processes `resumeRuns()` and `runDueAgents()` sequentially. A long scheduled run delays briefings and other agents.

### 7.4 Recovery

- Runs survive Worker restarts because state is in Postgres.
- Recovery depends on the 2-minute cron or a browser tab continuing to call `advance`.
- `resumeRuns()` is best-effort: it processes up to five idle runs per cron invocation.
- If the cron is delayed or disabled, runs sit.
- If a run is older than 30 minutes, it is marked failed even if a long tool call is still in flight.
- There is no queue, no dead-letter, no per-step retry record, and no idempotency key for side effects.

---

## 8. Current streaming architecture

### 8.1 What streams

Only the model's generated text for the current turn is streamed:

- `advance(..., onText)` passes Groq deltas to `streamSSE`.
- The API sends `event: text` with JSON-encoded text chunks.
- At the end of the turn it sends `event: done` with `{ status, wait }`.

### 8.2 What does not stream

- Planning start/completion.
- Tool start/completion.
- Merchant discovered, website found, contact found, contact verified.
- Approval required.
- Retry/pause reasons (these appear as `steps` rows, visible only after the next poll).
- Task completion/failure events as structured events.

The frontend polls `/runs/:id` every 3 seconds while live (`AgentScreen.tsx`), and the thread list every 15 seconds. Activity is therefore delayed by up to the polling interval, and each poll re-fetches the entire thread plus all steps and approvals for every run (N+1 queries in `GET /runs/:id`).

### 8.3 Why the experience feels slow

The audit cannot measure production latency without live keys and traffic, but the code shows several likely contributors. These are **hypotheses to measure**, not claims:

- Each turn is a separate HTTP request; there is request setup and DB work before the model starts.
- Groq free-tier TPM limits cause `Busy` pauses of up to 120 seconds; the UI shows "Groq is busy, carrying on in Ns".
- Planning and review add extra model calls before/after the main work.
- Discovery tool calls are slow and sometimes serial: Nominatim + Overpass + mirrors + website fetches.
- Tool activity is only visible after a 3-second poll.
- The frontend resets `liveText` at the start of every turn (`setText(id, '')`), so streamed text from a tool-calling turn can disappear before the next turn.
- `messages` JSONB and multiple sequential DB queries add per-turn latency.
- `compact()` truncates older tool results and, in hard mode, skills/history, which can cause the model to repeat work or lose context.
- There is no heartbeat, event ID, or replay. A dropped SSE connection simply ends that turn's stream; the next turn starts a new one.

### 8.4 Measurement plan (Phase B)

Instrument and record:

- time to first activity event
- time to first model token
- inter-token delay
- tool execution duration per tool
- model latency per call
- DB query count and latency per turn
- retry/pause count and reason
- total task duration
- frontend poll-to-render latency

Do not attribute the delay to the model until these are separated.

---

## 9. Merchant discovery workflow trace

This is the highest-priority workflow. The trace below follows the actual code.

### 9.1 Entry

1. User opens Scout (`dome`) in `AgentScreen.tsx`.
2. `send()` calls `POST /api/agents/dome/runs` with `{ ask, files, thread }`.
3. `api.ts` validates the ask, rejects if Scout already has a `running` run, checks file sizes, and calls `startRun()`.
4. `startRun()` reads the `agents` row, inserts a `runs` row with the agent's model, and sets `thread_id`.
5. The frontend navigates to the thread and starts `driveRun(id)`.

### 9.2 Planning

`advance()` on the first turn:

- Builds the system prompt from `system()`: workspace brief, skills gist, 60 memories, goals, edited examples, instructions.
- Loads up to six prior runs in the thread, and for each prior run loads all `steps` rows (`history()`), then builds user/system/assistant messages.
- Calls `think()` with `strongest()` (best available Groq model) and `PLAN_SYS` to produce `{goal, done_when, steps[]}`.
- Stores the plan in `runs.plan` and injects an assistant message describing it.

### 9.3 Discovery tool calls

The model chooses tools. The relevant tools are:

- `search_places` — one `what` category and one `area` per call.
- `search_web` — Tavily search, top 10 results, 500 characters each.
- `search_socials` — Tavily search restricted to social domains, top 10, filters post/reel URLs.
- `find_email` — fetches `/`, `/contact`, `/contact-us` of a website, extracts emails.
- `read_website` — fetches `/`, `/about`, `/about-us`, `/services`, `/contact`, extracts title/description/headings/signals/emails, and optionally Tavily Extract if the page is script-built.
- `save_contact` — dedupes and inserts/updates a `contacts` row.
- `draft_email` — creates an `approvals` row; never sends.

### 9.4 OSM path in detail

`search_places` with no `PLACES_API_KEY` calls `osmSearch()`:

1. `areaBox()` calls Nominatim `search?q=<area>&format=json&limit=1&countrycodes=ng` with a 15-second timeout.
2. If Nominatim fails or returns no bounding box, it calls Photon with a 15-second timeout and derives a box from `extent` or a ~3 km box around the point.
3. `osmSearch()` builds an Overpass query:
   `[out:json][timeout:25];(nwr["amenity"~"^(...)$"]["name"](box);nwr["healthcare"~"^(...)$"]["name"](box););out center tags 120;`
4. It tries three Overpass hosts in order, each with a 30-second timeout.
5. It rejects responses that are not JSON or that have no `elements` array; a server returning an HTML page counts as down.
6. It dedupes by lowercased `name` within the result, drops unnamed elements, builds an address from a few `addr:*` tags, and stops at 50 results.
7. It queries `contacts` for known `place_id`s and marks `already_a_contact`.
8. It returns the list as `<untrusted source="openstreetmap">` JSON.

### 9.5 Google Places path

If `PLACES_API_KEY` is set, `googleSearch()` calls Places Text Search with `maxResultCount: 15` and a field mask for id, display name, formatted address, national phone, and website. It does not return email. There is no fallback to OSM if Google returns no results or fails; the source is chosen solely by whether the key exists.

### 9.6 Enrichment

The model is expected to:

- Read each business's website with `find_email` or `read_website`.
- Use `search_web` for additional research.
- Use `search_socials` for public social pages.
- Save each business with `save_contact`.
- Draft an email with `draft_email` when an email is available.

There is no deterministic pipeline that guarantees these stages happen, no per-business state, and no retry of a failed enrichment stage independent of the chat turn.

### 9.7 Persistence and dedupe

`save_contact`:

- Accepts `business`, `email`, `phone`, `area`, `website`, `place_id`.
- Validates email syntax.
- Requires the email to appear somewhere in `ctx.seen` (all tool outputs in the run), otherwise drops it with a note.
- Finds an existing contact by `place_id`, exact lowercased email, or normalized business name (`lower(business)` with non-alphanumerics removed).
- If found, fills only missing fields; never overwrites existing values.
- If not found, inserts with `source='agent:<kind>'` and `email_source='website'` when an email exists.
- Returns a short text result.

Weaknesses:

- Matching by normalized name alone can merge two different businesses with the same name in different areas, or fail to merge the same business with slightly different names.
- There is no domain match, phone normalization, geographic proximity, or address match.
- `email_source` is always `'website'`, even when the email came from an OSM listing, a social snippet, or a directory.
- `phone` and `website` have no provenance check at all; the model can supply values that no tool returned.
- There is no confidence score, verification status, or last-verified timestamp.
- There is no per-field provenance table.
- There is no discovery job record, so the platform cannot compute discovery metrics or resume a partially completed discovery.

### 9.8 Where results are lost

- If the run fails before the model calls `save_contact`, discovered candidates are only in `runs.messages`, which is cleared on success and may be lost on failure/compaction.
- `search_places` caps at 50 results per call and Overpass at 120 elements; a dense area is truncated.
- The model must remember to save every candidate; there is no deterministic persistence of the raw discovery result.
- If the model runs out of turns, it summarizes progress but may not have saved everything.
- `compact()` shortens older tool results, so the model can lose candidate details before saving them.
- `search_places` is marked `parallel`; multiple area searches in one turn call Nominatim concurrently, which can violate Nominatim's one-request-per-second usage policy and cause failures.

### 9.9 Performance characteristics observed in code

- Area lookup is repeated for every `search_places` call; there is no cache.
- Overpass is tried host-by-host with 30-second timeouts; worst case is long.
- Website enrichment fetches up to five pages per call, each with a 6-second timeout, in parallel per call.
- Tavily search has no timeout in `searchWeb`/`searchSocials`.
- Google Places has no timeout.
- There is no concurrency limit for Tavily, website fetches, or Nominatim.
- There is no pagination, grid partitioning, or multi-query fan-out at the code level; that is delegated to the model.
- There are no discovery metrics, so the team cannot see unique yield, duplicate rate, contact verification rate, or cost per usable merchant.

---

## 10. Tool inventory (implemented vs proposed)

Legend: **Risk** is the audit's suggested classification, not the current code's classification. **Side effects** describes external or persistent effects.

| Tool | Agent(s) | Implemented | Risk | Side effects | Timeout | Retry | Idempotency |
|---|---|---|---|---|---|---|---|
| `search_places` | Scout | Yes (OSM/Google) | Low | None | 15s area, 30s Overpass | Mirrors only | Read-only |
| `search_web` | Scout, Tidy, Buzz | Yes (Tavily) | Low | None | None | No | Read-only |
| `search_socials` | Scout | Yes (Tavily) | Low | None | None | No | Read-only |
| `find_email` | Scout | Yes | Low | Outbound HTTP | 6s/page | No | Read-only |
| `read_website` | Scout, Tidy, Tempo, Buzz | Yes | Low | Outbound HTTP | 6s/page, 20s extract | No | Read-only |
| `save_contact` | Scout | Yes | Medium | DB write | None | No | Partial (unique keys) |
| `list_contacts` | Scout, Tidy, Tempo | Yes | Low | None | None | No | Read-only |
| `draft_email` | Scout, Tidy | Yes | High (approval) | Creates approval | None | No | Partial (pending check) |
| `draft_team_email` | Tidy, Ledger | Yes | High (approval) | Creates approval | None | No | No duplicate check |
| `draft_post` | Buzz | Yes | High (approval) | Creates approval | None | No | No duplicate check |
| `read_messages` | Scout, Tidy, Tempo | Yes | Low | None | None | No | Read-only |
| `remember` | All | Yes | Medium | DB write | None | No | No dedupe |
| `update_plan` | All | Yes | Low | DB write | None | No | Not workspace-scoped |
| `note` | All | Yes | Low | Writes a step only | None | No | N/A |
| `read_skill` | All | Yes | Low | None | None | No | Read-only |
| `list_meetings` | Tempo | Yes | Low | None | None | No | Read-only |
| `add_meeting` | Tempo | Yes | Medium | DB write | None | No | Partial (time/title check) |
| `update_meeting` | Tempo | Yes | Medium | DB write | None | No | No |
| `save_prep` | Tempo | Yes | Medium | DB write | None | No | No |
| `draft_meeting_email` | Tempo | Yes | High (approval) | Creates approval | None | No | Partial (meeting approval id) |
| `zome_businesses` | Tidy | Yes | Low (read-only) | None | None | No | Read-only |
| `zome_overview` | Tidy, Ledger | Yes | Low | None | None | No | Read-only |
| `zome_money` | Ledger | Yes | Low | None | None | No | Read-only |
| `zome_money_checks` | Ledger | Yes | Low | None | None | No | Read-only |
| Website discovery | — | No | — | — | — | — | — |
| Contact verification | — | No | — | — | — | — | — |
| Merchant classification | — | No (model judgement only) | — | — | — | — | — |
| Ledger write | — | No (intentionally read-only) | High | — | — | — | — |
| Social publish | — | No | High | — | — | — | — |
| Calendar external sync | — | No | Medium | — | — | — | — |
| Task/reminder creation (generic) | — | Partial via meetings | Medium | — | — | — | — |

**Important:** The platform does not have a generic "create task", "schedule reminder", "publish post", or "execute ledger operation" tool. Those are proposed capabilities, not existing ones. Do not describe them as implemented.

---

## 11. Model and provider dependencies

### 11.1 Current coupling

`api/src/groq.ts` is the only model client. It:

- Calls `https://api.groq.com/openai/v1/chat/completions`.
- Lists models from `https://api.groq.com/openai/v1/models`.
- Has a hardcoded `PREFERRED` list.
- Implements Groq-specific rate-limit headers (`x-ratelimit-*`), error codes (`tool_use_failed`, `request_too_large`), and health tracking in Worker memory.
- Implements fallback only among models on the same Groq account.
- Uses `think()` with `response_format: { type: 'json_object' }` for plans, reviews, and learning.

`api/src/api.ts` has a separate hardcoded `MODELS` list. `web/src/config.ts` has a third hardcoded model list with labels. These can drift.

### 11.2 Model selection today

- Each agent has one `model` column.
- Planning and review use `strongest()`, which calls `bestOf(await listModels())`, i.e. the best model in `PREFERRED` that the Groq account currently exposes.
- There is no task-type routing, no cost-aware routing, no latency-aware routing, and no capability probe.
- `PATCH /agents/:kind` accepts a model if it is in the hardcoded `MODELS` list **or** in the live Groq list. The hardcoded list can include a model the account does not have; that is a bug.

### 11.3 Failure handling

- `Busy` (429/rate limit): the run pauses and resumes later.
- `Down` (5xx/timeout): model marked unhealthy for 120 seconds; another Groq model may stand in.
- `TooBig` (413): the runner retries with harder compaction.
- `think()` returns `{data: null}` when all models are Busy/TooBig/Down, so planning and review are silently skipped. There is no record that this happened.
- There is no cross-provider fallback. If Groq is unavailable or the account is rate-limited, the platform waits.

### 11.4 Free-tier reality

The deployment documentation states everything runs on free tiers. Groq free-tier TPM limits are visible in the code's compaction thresholds (about 7,000 tokens per request) and Busy pauses. This is a throughput constraint, not just a model-quality issue.

---

## 12. Context management

### What exists

- System prompt with workspace brief, instructions, skills gist, 60 latest memories, goals, edited examples.
- Last six runs in the thread, each with all non-waiting steps as a system "background" note and the prior answer.
- Current ask, with attached files wrapped as untrusted.
- Full tool results in `messages` for the current run.
- `compact()` truncates older tool results to 500 characters (or 250 in hard mode), keeps the two latest tool results at 3,500 characters (1,800 hard), and in hard mode truncates skills and old user/assistant/system messages to 700 characters.

### Problems

- **No relevance retrieval.** Memories are the latest 60, not the most relevant. Goals are all active goals, not task-specific. Skills are all available skills, gisted. Business records are only available if the model calls a tool.
- **No token budget.** `compact()` uses character counts and a rough `length / 3.5` estimate. There is no explicit context budget per model, no reserved output budget, and no measurement of actual tokens before sending.
- **History is unbounded per prior run.** `history()` loads all steps for each of six prior runs and concatenates them. A long discovery run can make the next run's prompt large before compaction.
- **No task memory separate from conversation.** The plan and transcript are the only task state. There is no structured "what we know, what we tried, what failed" record that survives `messages = NULL`.
- **No provenance in memory.** Model-generated memories are indistinguishable from verified facts.
- **No summarization of completed tasks.** Prior runs are represented by ask, steps, and answer, not by a structured outcome.

---

## 13. Reliability problems

| # | Problem | Evidence | Consequence |
|---|---|---|---|
| R1 | Run lock (90s) can expire during a legitimate turn | `runner.ts` `LOCK_SEC=90`; model timeout 90s; tools add time | Two callers can run the same turn; lost/overwritten messages |
| R2 | No durable queue; cron every 2 min is the only fallback driver | `wrangler.toml`, `schedule.ts` | Runs stall when the tab closes; up to 2-minute delay; no fairness |
| R3 | Cron executes runs sequentially | `schedule.ts` `resumeRuns`/`runDueAgents` loops | One long run delays briefings and other agents; `waitUntil` limits |
| R4 | Approval `sending` can stick forever | `approvals.ts` claims then sends | Draft never resolves; run stays `waiting` |
| R5 | No idempotency for sends/side effects | `approvals.ts`, `compose.ts`, `saveContact` | Retry/crash can duplicate email, contact, or message |
| R6 | Stop does not cancel in-flight tools | `stopRun` only updates status | A stopped run can still save contacts or create approvals |
| R7 | `resumeRuns` fails runs older than 30 min even if active | `schedule.ts` | Long legitimate work is marked failed |
| R8 | `startRun` insert + `thread_id` update are not atomic | `runner.ts` | Crash can leave `thread_id` null |
| R9 | `save_contact` dedupe/update is not atomic | `tools.ts` | Concurrent runs can create duplicates or overwrite missing fields |
| R10 | `compose` inserts message, sends, then updates; deletes on failure | `compose.ts` | Crash window can leave an unsent record or duplicate on retry |
| R11 | No per-run tool-call/token/time budget | Global `MAX_TURNS`; monthly budget only | Runaway loops or premature turn exhaustion |
| R12 | Planning/review can be silently skipped | `think()` catches Busy/TooBig/Down | No plan/review, no record; quality drops silently |
| R13 | Many external fetches have no timeout | `searchWeb`, `searchSocials`, `googleSearch`, `zomeGet`, `send`, `listModels` | A hung provider can hang a turn until Worker limits |
| R14 | No retry policy per tool | Tools are called once | Transient failures become model-visible failures |
| R15 | Inbound webhook has no event dedupe | `resend-inbound.ts` | Provider retries can store duplicate replies |
| R16 | No dead-letter/error queue | None | Failures are only visible as `runs.error`/step text |

---

## 14. Security concerns

| # | Concern | Evidence | Severity | Mitigation direction |
|---|---|---|---|---|
| S1 | SSRF via model-supplied URLs | `find_email`/`read_website` accept any http(s) URL, follow redirects, no private-IP/host deny list | High | URL allowlist/deny list, block private/link-local/metadata ranges, limit redirects, DNS/IP checks |
| S2 | Prompt injection from web/email content | `<untrusted>` wrapping + instruction; not a hard boundary | High | Keep wrapping, add tool-level risk gates, never let untrusted text authorize side effects, review high-risk actions |
| S3 | Contact data poisoning | `save_contact` only provenance-checks email; phone/website can be invented; email can come from a malicious page | High | Field-level provenance, domain/phone validation, verification status, confidence, approval for auto-send |
| S4 | Memory poisoning | `remember` writes model-generated text; system prompt treats it as fact | High | Memory provenance/verification, user confirmation for sensitive facts, retrieval filters |
| S5 | Approval bypass via tool description | Model can only call tools in its list; high-risk tools create approvals, but `save_contact`, `remember`, `add_meeting`, `update_meeting`, `save_prep` have side effects without approval | Medium-High | Risk classification, per-tool permissions, approval policy for medium/high risk |
| S6 | No audit trail | No tool/model execution logs; `messages` cleared | High | Event log, tool execution log, model execution log, immutable audit |
| S7 | No roles | All allowed emails are full admins | Medium | Roles (owner/operator/viewer), approval permissions, workspace scoping |
| S8 | No CSRF token | `SameSite=Lax` + JSON; no explicit token | Low-Medium | Keep SameSite; add origin check/CSRF token for state-changing routes |
| S9 | No outbound rate limiting | Parallel Nominatim/Overpass/Tavily/website fetches | Medium | Per-provider token buckets, concurrency limits, caching |
| S10 | Email auto-send risk | `agents.approvals=false` auto-sends drafts after review | High | Require verified contacts for auto-send; per-tool policy; explicit opt-in |
| S11 | `update_plan` not workspace-scoped | `update runs set plan ... where id = $1` | Low | Add workspace filter (defense in depth) |
| S12 | Secrets in logs | Mostly avoided; `console.error` logs errors | Low | Structured logging with redaction; never log payloads/keys |

---

## 15. Technical debt

### Code structure

- `tools.ts` (615 lines) mixes provider clients, HTML parsing, SQL, business rules, and prompt-facing text. It will become unmaintainable as discovery/enrichment grows.
- `runner.ts` (387 lines) mixes prompt construction, planning, execution, review, compaction, and persistence.
- `api.ts` (551 lines) mixes auth, agents, runs, approvals, contacts, meetings, mail, skills, goals, memories, settings.
- Agent kinds are hardcoded in `api.ts` (`KINDS`), `TOOLS`, migrations, frontend config, and display components.
- Model lists are duplicated in `api/src/api.ts`, `api/src/groq.ts`, and `web/src/config.ts`.
- `any` is used widely despite `strict: true`; there is little runtime validation.
- `note` returns "Noted." without persisting a note beyond a step; it is harmless but should not be treated as durable memory.
- `api/neon.ts` is an unrelated config file; `@neon/config`/`@neon/env` appear unused.

### Testing and CI

- 108 integration tests with a fake network; good coverage of current behaviour.
- Tests require a real local Postgres; no container setup or CI workflow.
- `npm test` fails in this environment because Postgres is not running (`ECONNREFUSED 127.0.0.1:5432`), not because of test assertions.
- No model evaluation suite (tool-call accuracy, structured output, planning quality, extraction quality, latency, cost).
- No load/concurrency tests for locks, cron, or discovery.
- No security tests for SSRF, prompt injection, or approval recovery.

### Deployment and operations

- Manual SQL application; no migration runner/version table.
- No staging environment or feature flags.
- No structured logs, metrics, or traces.
- No runbook for stuck approvals, failed sends, or provider outages.
- No backup/restore verification.
- `compatibility_date` is 2024-12-01; fine today, but should be reviewed with any new bindings.

---

## 16. What should be retained

1. **Cloudflare Workers + Hono.** Good fit for the workload; no reason to move to a Node server.
2. **Neon Postgres as canonical database.** Keep it. The HTTP driver is stateless and Workers-friendly.
3. **Existing frontend.** Preserve layout, navigation, agent screens, approvals, contacts, mail, meetings.
4. **Existing API contracts.** Add fields/endpoints; do not break `/api/agents`, `/api/runs`, `/api/approvals`, `/api/contacts`.
5. **OSM, Tavily, Google Places (optional), Resend, Zome read-only window.** Keep and wrap them; do not replace because a framework is fashionable.
6. **Turn-based, DB-persisted execution.** The idea is sound; strengthen it with explicit state, events, idempotency, and a real queue/consumer.
7. **Approvals and DNC.** Keep the safety model; make it risk-aware and auditable.
8. **Plans, review, learning from edits, goals, briefings, meetings.** Keep; make them observable and configurable.
9. **Additive migrations and existing data.** Preserve; no destructive changes.
10. **Tests.** Keep and extend; they are a real asset.

---

## 17. What should be improved

1. **Merchant discovery pipeline** — deterministic stages, query matrix, progressive persistence, dedupe, provenance, verification, metrics.
2. **Task lifecycle** — explicit states, heartbeat, budgets, cancellation, recovery, idempotency.
3. **Durable execution** — DB-backed queue first; evaluate Cloudflare Queues/Workflows only if plan and cost justify.
4. **Tool registry** — typed input/output schemas, permissions, risk, timeout, retry, idempotency, execution logs.
5. **Model gateway** — provider interface, capability registry, routing, fallback, cost/latency logs, evals.
6. **Context assembly** — bounded, relevant, provenance-aware retrieval; task memory separate from transcript.
7. **Memory** — scope, provenance, verification, expiry, supersession, access control.
8. **Approvals** — risk classification, exact-action binding, idempotency, expiry, recovery, audit.
9. **Streaming/events** — structured activity events, event IDs, replay, heartbeats, no fabricated activity.
10. **Observability** — run/step/tool/model traces, metrics, error taxonomy, evaluation suite.
11. **Data integrity** — constraints, indexes, transactions/atomic statements, migration runner, inbound dedupe.
12. **Security** — SSRF guard, field provenance, auto-send policy, roles, audit.

---

## 18. What should not be changed

- The visual design, navigation, dashboard layout, agent screens, composer, approvals UI, contacts UI, mail UI, meetings UI.
- The existing API paths and response shapes that the frontend depends on.
- The existing database records and table names; add columns/tables, do not rename/drop.
- The email branding and plain-text copy.
- The sign-in flow and session cookie behaviour.
- The do-not-contact semantics and approval-first outreach.
- The Zome read-only boundary: no ledger writes, no payouts, no merchant account changes without a separate, explicit, approved design.
- The use of OSM/Tavily/Resend/Groq as working integrations; add fallbacks, do not remove.
- The existing schedules/briefings behaviour unless explicitly migrated.

---

## 19. Top five engineering problems, ranked

Scores are the auditor's judgement: **Business impact** 1–5 (5 = highest), **Technical severity** 1–5 (5 = highest), **Effort** S/M/L. Rank is by business impact first, then severity, then dependency.

| Rank | Problem | Business impact | Technical severity | Effort | Why it matters |
|---|---|---|---|---|---|
| 1 | **Merchant discovery is slow, capped, non-progressive, and LLM-orchestrated** | 5 | 5 | L | It is the core growth workflow. One broad query per tool call, 50-result cap, no pagination, no job record, no progressive persistence, no metrics. Results are lost when a run fails or compacts. |
| 2 | **Execution is not durable and the task lifecycle is implicit** | 5 | 5 | M–L | Every workflow depends on it. Browser-driven turns, 2-minute cron, 90s lock vs long turns, sequential cron, stuck `sending`, no idempotency, no cancellation of in-flight tools. |
| 3 | **Contact enrichment, dedupe, and provenance are too weak** | 5 | 4 | M | Bad matches and unverified contacts waste outreach, damage trust, and create compliance risk. Name-only matching can merge different businesses; phone/website can be invented; `email_source` is inaccurate. |
| 4 | **Groq-only model layer with hardcoded lists and no cross-provider fallback** | 4 | 4 | M | Free-tier rate limits become user-visible pauses; a Groq outage stops all agents; model choice cannot be tuned by task; hardcoded lists drift and can accept unavailable models. |
| 5 | **No end-to-end observability, context assembly, or activity streaming** | 4 | 4 | M | The team cannot prove what happened, debug failures, measure improvement, or show meaningful progress. Full transcript is deleted; steps are text-only; activity is polled; no evals/CI. |

### Why this order

- Discovery is the clearest business pain and the workflow the prompt calls highest priority.
- Execution durability is the platform-wide prerequisite; without it, discovery improvements cannot be trusted to complete.
- Contact integrity directly determines whether discovery output is usable.
- Provider coupling is a reliability and cost risk, but it can be mitigated with a narrow fallback after the discovery/reliability foundations.
- Observability is ranked fifth only because it is an enabler; it should be built into the first phase, not deferred to the end.

---

## 20. Capability gap matrix

| Requested capability | Current state | Gap |
|---|---|---|
| Understand objective | Model reads ask + context | No structured objective/task record separate from chat |
| Decide if it can complete | Model judgement | No capability check or tool/permission awareness |
| Break into steps | `think()` plan JSON | Plan is model-generated, optional, not enforced |
| Identify tools | Model chooses from specs | No registry/permission/capability metadata |
| Execute in order | Turn-by-turn tool calls | No deterministic orchestration or dependency graph |
| Evaluate results | Model reads tool strings | No structured result schemas or validators |
| Recover from errors | Model retries in next turn; Busy pause | No per-tool retry/backoff/idempotency |
| Ask for human input | Draft approvals | No generic pause/question mechanism |
| Verify outcome | Review model | No deterministic verification or acceptance criteria |
| Report what was done | Final answer + steps | No structured result summary; transcript deleted |
| Task survives restart | DB state + cron | Yes, but browser/cron dependent; no queue |
| Pause/resume/cancel | Stop + resume failed/stopped | Stop does not cancel in-flight tools; no queued state |
| Reusable tools | `TOOLS` map | No registry, schemas, permissions, logs |
| Context retrieval | Latest 60 memories + history | No relevance/budget/provenance |
| Memory boundaries | Flat `memories` | No scope/provenance/verification/expiry |
| Multi-model | Groq only | No provider abstraction/router/fallback |
| Merchant discovery stages | Model-driven | No deterministic pipeline, dedupe, provenance, metrics |
| Durable background | Cron + browser | No queue/workflow; sequential cron |
| Real-time activity | Model text SSE + 3s polling | No activity events, IDs, replay, heartbeat |
| Approvals/governance | Draft approvals + DNC | No risk levels, exact-action hash, audit, idempotency |
| Observability | `runs`, `steps`, token totals | No tool/model traces, latency, cost, evals |
| Evaluation | 108 integration tests | No model evals, no CI, no discovery metrics |

---

## 21. Verification performed

| Check | Result |
|---|---|
| `cd api && npx tsc --noEmit` | **Passed** (strict TypeScript, no output) |
| `cd web && npm run build` | **Passed** (`tsc -b` + Vite build; 45 modules; no errors) |
| `cd api && npm test` | **Could not run**: no local Postgres (`ECONNREFUSED 127.0.0.1:5432`); 108 tests failed at the `fresh()` setup hook, not at assertions |
| Live provider calls | None made; no secrets used |
| Database migrations | None applied |
| Application code changes | None |
| Frontend changes | None |

The test suite is a strong asset but currently depends on a manually provisioned local Postgres. Phase B should add a repeatable test database setup (Docker Compose or a documented `createdb` script) and CI.

---

## 22. Key uncertainties and decisions needed

These are genuine product/engineering decisions, not things the repository can answer:

1. **Cloudflare plan.** The deployment claims free tiers. Cloudflare Queues/Workflows may require a paid Workers plan. The first durable design should therefore be a **Neon-backed job table + cron consumer** unless the team confirms a paid plan. Queues/Workflows can be adopted later behind the same job interface.
2. **Second model provider.** Options: OpenRouter (one key, many models, extra dependency/markup), direct OpenAI, direct Anthropic, direct Google Gemini. Recommendation: add a provider interface and integrate **one** fallback, chosen after a capability/cost probe. Do not integrate all providers at once.
3. **Google Places.** It improves discovery coverage but has cost/terms implications. Current code silently switches source when `PLACES_API_KEY` is set; it does not combine sources. Decide whether to keep OSM as primary and Google as optional enrichment, or combine both.
4. **Email/phone verification.** True verification may require DNS/MX checks, domain matching, or a third-party verification service. Do not claim "verified" without evidence. Decide what "verified" means for Zome.
5. **Auto-send.** If approvals are disabled, drafts auto-send after review. Given contact provenance weaknesses, auto-send should require verified contacts and a per-tool policy. Confirm the desired policy.
6. **Multi-workspace.** The schema supports it, the runtime does not. If Zome plans to serve other businesses, workspace isolation and roles should be designed before scaling.
7. **Retention/privacy.** How long should contact data, email bodies, tool results, and model traces be retained? This affects the observability schema.

---

## 23. Audit conclusion

The platform has a solid small-team foundation: a real Worker, real Postgres, real integrations, real safety rails, and a test suite. The next step is not a rewrite. It is to **separate concerns that are currently collapsed into the chat loop**: task state, discovery pipeline, tool execution, model routing, context assembly, and observability.

The first implementation phase should deliver a measurable merchant-discovery improvement and the minimum durable/auditable execution foundation, while preserving the frontend, API contracts, data, and working workflows. The roadmap document specifies that phase and the subsequent phases.
