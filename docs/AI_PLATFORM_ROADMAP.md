# Zome AI Agent Platform — Roadmap

**Date:** 5 December 2026  
**Companion document:** [`AI_PLATFORM_AUDIT.md`](./AI_PLATFORM_AUDIT.md)  
**Status:** Planning only. No application code, schema, frontend, or deployment change has been made.

---

## 1. Purpose and principles

This roadmap turns the audit into a sequence of small, reversible, measurable changes. It is deliberately **not** a rewrite plan.

Guiding principles:

1. **Preserve the product.** Keep the current frontend, API contracts, database records, email branding, sign-in, approvals, and do-not-contact behaviour.
2. **Audit before change; measure before optimise.** No performance claim without a baseline.
3. **Vertical slices over platform theatre.** Each phase must deliver a user-visible or operator-visible improvement.
4. **Additive, reversible changes.** Prefer new tables/columns/endpoints over renames or drops. Every phase must have a rollback.
5. **Deterministic where possible, model-driven where necessary.** Discovery, dedupe, validation, and scheduling are deterministic. Language, judgement, and drafting remain model work.
6. **No provider lock-in.** Keep Groq working; introduce a provider boundary and one fallback, not a provider zoo.
7. **No fake activity, no fake success.** Events must reflect real work. A tool that did nothing must say so.
8. **Security and provenance are part of the feature, not a later hardening pass.**
9. **Small reviewable commits.** One concern per change; tests with each change.

---

## 2. Target architecture (incremental, not a rewrite)

The audit found that task state, discovery, tool execution, model routing, context assembly, and observability are all collapsed into the chat loop. The target separates them behind stable interfaces while keeping the existing Worker, Neon database, and frontend.

```
┌──────────────────────────────────────────────────────────────────┐
│ Existing React dashboard (unchanged shell, additive panels)      │
└───────────────┬──────────────────────────────────────────────────┘
                │ existing REST + SSE contracts (extended, not broken)
┌───────────────▼──────────────────────────────────────────────────┐
│ Hono API (existing routes preserved)                              │
│  /agents /runs /approvals /contacts /meetings /mail ...           │
│  + /discovery/jobs  + /events (additive)                          │
└───────────────┬──────────────────────────────────────────────────┘
                │
┌───────────────▼───────────────┐   ┌──────────────────────────────┐
│ Task/run service              │   │ Discovery service             │
│ - explicit lifecycle          │   │ - query matrix                │
│ - heartbeat / lock renewal    │   │ - grid + pagination           │
│ - budgets, cancellation       │   │ - progressive persistence     │
│ - idempotent side effects     │   │ - dedupe + provenance         │
└───────────────┬───────────────┘   └──────────────┬───────────────┘
                │                                  │
┌───────────────▼───────────────┐   ┌──────────────▼───────────────┐
│ Agent runtime (existing loop) │   │ Enrichment / verification    │
│ - context assembly            │   │ - website, email, phone      │
│ - tool registry               │   │ - field-level evidence       │
│ - plan / review               │   │ - confidence + status        │
└───────────────┬───────────────┘   └──────────────┬───────────────┘
                │                                  │
┌───────────────▼──────────────────────────────────▼───────────────┐
│ Model gateway (Groq today, one fallback next)                    │
│ - capability registry, routing, fallback, cost/latency records    │
└───────────────┬──────────────────────────────────────────────────┘
                │
┌───────────────▼──────────────────────────────────────────────────┐
│ Neon Postgres (canonical)                                         │
│ existing tables + discovery_jobs, candidates, contact_evidence,   │
│ run_events, tool_calls, model_calls, job_queue                    │
└──────────────────────────────────────────────────────────────────┘
```

**Deployment posture:** stay on Cloudflare Workers + Hono + Neon. Use a **Neon-backed job table with the existing 2-minute cron as consumer** for durable work. Evaluate Cloudflare Queues/Workflows only after the job interface exists and the plan/cost is confirmed. This keeps the first phases on the current (free) platform.

---

## 3. Phase overview

| Phase | Theme | Primary outcome | Risk | Reversible? |
|---|---|---|---|---|
| **A** | Audit | Two documents; verified stack; ranked problems | None | N/A |
| **B** | **Merchant discovery vertical slice + execution guardrails** | Measurable discovery yield, progressive persistence, provenance, structured events, safe locks | Medium | Yes (additive) |
| C | Durable execution & explicit task lifecycle | Runs survive tab close, resume reliably, cancel truly, no stuck approvals | Medium–High | Yes (feature-flagged) |
| D | Tool registry & model gateway | Typed tools, permissions, risk, retries; provider fallback | Medium | Yes (interface + adapters) |
| E | Context, memory, observability, evaluation | Bounded relevant context, provenance-aware memory, traces, evals | Medium | Yes |
| F | Governance, scale, and operations | Roles, audit, migration runner, CI, multi-workspace readiness | Medium | Yes |

**Recommended first implementation phase: Phase B.** It targets the highest-business-impact workflow, produces immediate measurable value, and creates the minimal execution/observability primitives that Phases C–F will build on. It does not require a paid Cloudflare plan or a frontend redesign.

---

## 4. Phase A — Audit (complete)

Deliverables:

- `docs/AI_PLATFORM_AUDIT.md` — verified stack, architecture, workflow trace, tool inventory, reliability/security findings, top five problems.
- `docs/AI_PLATFORM_ROADMAP.md` — this document.

Exit criteria: both documents reviewed and the first phase approved. No code changed.

---

## 5. Phase B — Merchant discovery vertical slice + execution guardrails

### 5.1 Why this is first

Merchant discovery is the platform's core growth workflow and its weakest engineering path:

- One broad `search_places` call per model turn, capped at 50 results.
- No job record, no pagination, no grid partitioning, no progressive persistence.
- Discovered candidates live only in the model transcript, which is deleted on success and can be lost on failure/compaction.
- Dedupe is name/email/place-id only; phone/website have no provenance; `email_source` is always `website`.
- No discovery metrics, so improvement cannot be proven.
- Tool activity is not streamed; the UI polls.

Phase B fixes the discovery workflow end to end and adds the **minimum** execution guardrails it needs (lock renewal, idempotent approval recovery, structured events). It deliberately defers a full runtime rewrite.

### 5.2 Scope

**In scope**

1. Additive schema for discovery jobs, candidates, evidence, events, and idempotency.
2. A deterministic discovery service (`api/src/discovery.ts`) that:
   - resolves an area once and caches it for the job;
   - builds a query matrix from categories × sub-areas;
   - partitions dense areas into a grid;
   - paginates/limits deliberately;
   - persists every raw candidate immediately;
   - normalises and dedupes conservatively;
   - records field-level provenance and confidence;
   - emits structured progress events.
3. A new additive tool, `start_discovery`, that starts a discovery job and returns a job id, while keeping `search_places` working unchanged for existing runs.
4. New additive API routes under `/api/discovery` for job creation, status, candidates, and cancel.
5. Structured run events persisted to `run_events` and streamed over SSE **in addition to** the existing `text` events. The existing `done` event is preserved.
6. Lock heartbeat: renew `runs.lock_until` while a turn is active; add a monotonic attempt/heartbeat field so a stale worker cannot finalise a newer attempt.
7. Idempotent approval recovery: a `sending` approval older than a threshold is reclaimed safely; sends carry an idempotency key; `messages` records provider id and dedupe key.
8. Discovery metrics: unique candidates, duplicates suppressed, contacts with email, contacts with verified email, contacts with phone, per-source yield, duration, external call counts.
9. Tests for the pipeline, dedupe, provenance, idempotency, and event emission.

**Out of scope for Phase B (explicit)**

- No frontend redesign. Optional additive UI later; the existing screens keep working.
- No replacement of Groq, OSM, Tavily, Google Places, Resend, or Zome.
- No Cloudflare Queues/Workflows/Durable Objects dependency.
- No cross-provider model fallback (Phase D).
- No roles/permissions system (Phase F).
- No deletion or renaming of existing tables/columns.
- No change to email branding, sign-in, or approval-first outreach semantics.
- No automatic outreach to unverified contacts.

### 5.3 Data model (additive migrations)

All migrations follow the existing style: `create table if not exists`, `add column if not exists`, `create index if not exists`, `on conflict do nothing`. They are safe to re-run.

**`discovery_jobs`** — one row per discovery objective.

```sql
create table if not exists discovery_jobs (
  id bigserial primary key,
  workspace_id text not null,
  run_id bigint references runs(id) on delete set null,
  agent_kind text not null,
  objective text not null,
  area text not null,
  categories jsonb not null default '[]',
  status text not null default 'queued',      -- queued|running|paused|done|failed|cancelled
  query_matrix jsonb not null default '[]',
  cursor jsonb not null default '{}',
  stats jsonb not null default '{}',
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists discovery_jobs_ws_status on discovery_jobs (workspace_id, status, created_at desc);
```

**`discovery_candidates`** — every raw result, persisted before the model sees it.

```sql
create table if not exists discovery_candidates (
  id bigserial primary key,
  workspace_id text not null,
  job_id bigint not null references discovery_jobs(id) on delete cascade,
  source text not null,                        -- osm|google|tavily|website|social|manual
  source_ref text,                             -- place id, URL, or provider id
  raw jsonb not null,
  name text,
  address text,
  area text,
  phone text,
  website text,
  email text,
  lat double precision,
  lng double precision,
  normalised_name text,
  normalised_domain text,
  normalised_phone text,
  dedupe_key text,
  contact_id bigint references contacts(id) on delete set null,
  status text not null default 'new',          -- new|duplicate|saved|rejected
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists discovery_candidates_job on discovery_candidates (job_id, status);
create index if not exists discovery_candidates_dedupe on discovery_candidates (workspace_id, dedupe_key);
```

**`contact_evidence`** — field-level provenance, additive to `contacts`.

```sql
create table if not exists contact_evidence (
  id bigserial primary key,
  workspace_id text not null,
  contact_id bigint not null references contacts(id) on delete cascade,
  field text not null,                         -- business|email|phone|website|address
  value text not null,
  source text not null,                        -- osm|google|website|tavily|social|manual|import
  source_url text,
  method text,                                 -- listing|page_extract|search_snippet|model_inference
  confidence numeric(3,2) not null default 0.50,
  verified boolean not null default false,
  verified_at timestamptz,
  observed_at timestamptz not null default now()
);
create index if not exists contact_evidence_contact on contact_evidence (contact_id, field);
```

Also add to `contacts` (all nullable/defaulted, so existing rows remain valid):

```sql
alter table contacts add column if not exists normalised_name text;
alter table contacts add column if not exists normalised_domain text;
alter table contacts add column if not exists normalised_phone text;
alter table contacts add column if not exists email_status text;      -- unknown|found|verified|bounced
alter table contacts add column if not exists email_confidence numeric(3,2);
alter table contacts add column if not exists last_verified_at timestamptz;
alter table contacts add column if not exists discovery_job_id bigint;
```

Backfill is best-effort and non-destructive: populate normalised fields from existing values; leave new status fields `unknown`.

**`run_events`** — structured activity, append-only.

```sql
create table if not exists run_events (
  id bigserial primary key,
  workspace_id text not null,
  run_id bigint not null references runs(id) on delete cascade,
  seq integer not null,
  type text not null,                          -- plan|tool_start|tool_end|discovery|candidate|approval|status|error
  payload jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (run_id, seq)
);
create index if not exists run_events_run on run_events (run_id, seq);
```

**`tool_calls`** — one row per tool execution (the audit found `steps` is text-only).

```sql
create table if not exists tool_calls (
  id bigserial primary key,
  workspace_id text not null,
  run_id bigint not null references runs(id) on delete cascade,
  turn integer not null,
  tool text not null,
  args jsonb not null default '{}',
  result jsonb,
  ok boolean,
  error_code text,
  duration_ms integer,
  idempotency_key text,
  created_at timestamptz not null default now()
);
create index if not exists tool_calls_run on tool_calls (run_id, turn);
```

**Idempotency and recovery fields**

```sql
alter table approvals add column if not exists idempotency_key text;
alter table approvals add column if not exists attempts integer not null default 0;
alter table approvals add column if not exists last_attempt_at timestamptz;
alter table approvals add column if not exists sending_since timestamptz;
create unique index if not exists approvals_idempotency on approvals (idempotency_key) where idempotency_key is not null;
create index if not exists approvals_sending on approvals (status, sending_since) where status = 'sending';

alter table messages add column if not exists provider_message_id text;
alter table messages add column if not exists dedupe_key text;
create unique index if not exists messages_dedupe on messages (workspace_id, dedupe_key) where dedupe_key is not null;

alter table runs add column if not exists attempt integer not null default 0;
alter table runs add column if not exists heartbeat_at timestamptz;
alter table runs add column if not exists budget jsonb not null default '{}';
```

**Migration order**

1. `0008_discovery.sql` — jobs, candidates, contact columns, evidence.
2. `0009_run_events.sql` — events, tool_calls, run heartbeat/attempt/budget.
3. `0010_idempotency.sql` — approval/message idempotency fields and indexes.

Each is additive. Rollback = leave tables in place (unused) or drop the new tables/columns after confirming no code references them. Existing data is untouched.

### 5.4 Discovery service design

`api/src/discovery.ts` exposes a small, testable interface. It does not call the model.

```ts
export type DiscoveryRequest = {
  objective: string
  area: string
  categories: string[]          // e.g. ['dental clinic', 'physiotherapy']
  maxPerQuery?: number          // default 50
  maxTotal?: number             // default 500
  grid?: boolean                // partition dense areas
}

export type DiscoveryProgress = {
  jobId: number
  queriesDone: number
  queriesTotal: number
  candidatesFound: number
  duplicates: number
  saved: number
}

export async function startDiscovery(d: Deps, ws: string, req: DiscoveryRequest, runId?: number): Promise<number>
export async function runDiscoveryStep(d: Deps, ws: string, jobId: number): Promise<DiscoveryProgress | null>
export async function cancelDiscovery(d: Deps, ws: string, jobId: number): Promise<void>
export async function discoveryStatus(d: Deps, ws: string, jobId: number): Promise<DiscoveryJobView>
```

**Pipeline stages (deterministic, resumable via `cursor`)**

1. **Resolve area** once per job; store the bounding box/point in `cursor`. Cache in-process for the job's duration; optionally a short-lived `area_cache` table later.
2. **Build query matrix**: `categories × sub-areas`. If `grid` is true, split the bounding box into tiles (e.g. 3×3) and cap queries by `maxTotal`.
3. **Fetch** each query from the configured source:
   - OSM primary (Nominatim area lookup once, Overpass per tile/query with bounded timeout and mirror fallback).
   - Google Places optional, only if configured; results merged, not silently substituted.
   - Respect provider rate limits with a per-provider token bucket and a concurrency cap.
4. **Persist raw candidate immediately** into `discovery_candidates` with `source`, `source_ref`, `raw`, and normalised fields. This happens before any model involvement.
5. **Normalise**: trim, case-fold, collapse whitespace; extract domain from website; normalise phone to E.164 where possible; compute `normalised_name`, `normalised_domain`, `normalised_phone`, `dedupe_key`.
6. **Dedupe conservatively**:
   - exact `source_ref` match within workspace → duplicate;
   - exact normalised email → duplicate;
   - exact normalised domain → duplicate;
   - exact normalised phone → duplicate;
   - normalised name **plus** same area or within a small geo radius → duplicate;
   - name-only match in a different area → **not** automatically merged; flag for review.
7. **Link or create contact**: if a confident match exists, link the candidate to the existing contact and fill only missing fields. If not, create a contact with `source='discovery'`, `discovery_job_id`, and field-level evidence rows. Never overwrite an existing non-empty value without recording evidence and a conflict.
8. **Emit events**: `discovery_started`, `discovery_query`, `candidate_found`, `candidate_deduplicated`, `contact_saved`, `discovery_done`.
9. **Update stats** after each query so progress is visible and the job is resumable.
10. **Stop conditions**: query matrix exhausted, `maxTotal` reached, cancelled, or error budget exceeded. Mark `done`/`failed`/`cancelled` explicitly.

**Enrichment** remains a separate concern. Phase B does **not** auto-call the model. It may call deterministic website/email extraction for candidates that have a website, with a bounded concurrency and explicit evidence. Model-driven enrichment stays available through existing tools.

### 5.5 Tool and API additions (additive only)

**Tool:** `start_discovery` (Scout only in Phase B)

```
args: { objective: string, area: string, categories: string[], max_total?: number }
returns: JSON string { job_id, status, queries_total }
```

- Creates a job and runs the first step synchronously (bounded), returning a job id.
- Subsequent steps are advanced by the runner/cron (see 5.6) or by a `check_discovery` tool.
- `search_places` stays unchanged so existing runs and tests keep working.

**Optional tool:** `check_discovery` — returns current stats and the top newly saved contacts, so the model can report progress without re-fetching raw data.

**Routes (new, under existing auth):**

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/discovery/jobs` | Create a job (also used by the tool) |
| `GET` | `/api/discovery/jobs` | List jobs for the workspace |
| `GET` | `/api/discovery/jobs/:id` | Status, stats, cursor |
| `GET` | `/api/discovery/jobs/:id/candidates` | Paginated candidates with status |
| `POST` | `/api/discovery/jobs/:id/cancel` | Cancel |

Response shapes are new, so no existing contract changes. `GET /api/runs/:id` continues to return `steps` and `approvals` as before; it gains an optional `events` array.

### 5.6 Execution guardrails (minimum, in Phase B)

These are small changes to `runner.ts`, `schedule.ts`, `approvals.ts`, and `api.ts`. They do not change the run model.

1. **Lock heartbeat**
   - While a turn runs, renew `lock_until` every ~30 seconds (best effort) and set `heartbeat_at`.
   - On finalise, require the same `attempt` value that claimed the run; increment `attempt` on claim. A stale worker cannot overwrite a newer attempt.
   - This removes the 90-second lock vs long-tool race without introducing a queue.

2. **Run heartbeat visibility**
   - `GET /api/runs/:id` exposes `heartbeat_at`, `attempt`, and `status` so the UI can show "still working" without guessing.
   - The cron only resumes runs whose lock is free **and** whose heartbeat is older than the threshold.

3. **Idempotent approval recovery**
   - `decide()` writes an `idempotency_key` before sending; `messages` gets a `dedupe_key`.
   - A `sending` approval older than a threshold (e.g. 5 minutes) can be reclaimed: check for an existing message with the dedupe key; if present, mark approved and do not resend; if absent, allow one retry.
   - `attempts` and `last_attempt_at` are recorded. After N attempts, mark `failed` with a clear error.
   - No silent duplicate sends.

4. **Structured events over SSE**
   - Keep `event: text` and `event: done` exactly as they are.
   - Add `event: activity` with `{ seq, type, payload }` for tool start/end, discovery progress, candidate saved, approval required, status changes.
   - Persist the same events to `run_events` so a reconnect can replay from `Last-Event-ID` or `?after=seq`.
   - The frontend can adopt this later; Phase B only needs the backend to emit and persist. The existing UI remains functional because `text`/`done` are unchanged.

5. **Structured tool-call records**
   - Wrap tool execution in the runner to write `tool_calls` with args, result, ok, duration, error code, and idempotency key.
   - `steps` remains the user-facing activity line.

6. **Budgets**
   - Add a per-run budget object (turns, tool calls, wall clock, tokens) with defaults that preserve current behaviour (`MAX_TURNS = 20`).
   - Exceeding a budget produces an explicit `failed`/`done` reason, not a silent stop.

### 5.7 Metrics and success criteria

Phase B is successful only if these are measurable. Instrument before/after on a fixed set of areas and categories.

**Discovery metrics**

| Metric | Definition | Baseline | Phase B target |
|---|---|---|---|
| Unique candidates per job | distinct deduped businesses persisted | measure | ≥ 3× current per-run yield on the same area/category |
| Duplicate suppression rate | duplicates / raw candidates | measure | reported, not guessed |
| Contacts with email | saved contacts with a syntactically valid email | measure | ≥ current, with accurate `email_source` |
| Contacts with provenance | fields backed by `contact_evidence` | ~0 | 100% of newly discovered email/phone/website fields |
| Job resumability | jobs resumed after worker restart | 0 | 100% of interrupted jobs resume from `cursor` |
| Time to first persisted candidate | job start → first `discovery_candidates` row | measure | < 10s (excluding provider outage) |
| External call count per job | provider calls | measure | bounded and reported |

**Execution metrics**

| Metric | Target |
|---|---|
| Lost/overwritten turns due to lock expiry | 0 in tests and staging |
| Duplicate sends on retry | 0 in tests |
| Stuck `sending` approvals | recoverable automatically; 0 permanently stuck |
| Structured events per run | present for every tool call and status change |
| Existing test suite | passes unchanged (with a local Postgres) |

**Guardrails**

- No existing route's response shape removed or renamed.
- No existing table/column dropped or renamed.
- Frontend builds and existing screens work without modification.
- `search_places` behaviour unchanged for existing runs.
- All new writes are workspace-scoped.

### 5.8 Implementation sequence (small, reviewable commits)

1. **Docs + schema** — add migrations 0008–0010; no runtime use yet. Verify additive/idempotent SQL.
2. **Event + tool-call plumbing** — `run_events`, `tool_calls`, SSE `activity`, heartbeat/attempt. Tests for ordering and replay.
3. **Discovery service skeleton** — area resolution, query matrix, persistence, dedupe, stats. Unit/integration tests with fake network.
4. **Discovery tool + routes** — `start_discovery`, `check_discovery`, `/api/discovery/*`. Tests.
5. **Provenance + contact linking** — evidence rows, conservative matching, conflict handling. Tests.
6. **Idempotent approvals** — keys, reclaim, retry limits. Tests.
7. **Metrics** — compute and expose job/run stats. Tests.
8. **Hardening** — timeouts, concurrency caps, provider rate limits, error taxonomy. Tests.
9. **Verification** — full test suite, typecheck, frontend build, staging run on a fixed area set.

Each commit should be deployable on its own; later commits must not be required to keep earlier ones safe.

### 5.9 Risks and mitigations

| Risk | Mitigation |
|---|---|
| Duplicate contacts created by new pipeline | Conservative matching; link-before-create; unique keys; dry-run on existing data; report conflicts instead of merging |
| Provider rate limits / blocking | Per-provider token bucket, concurrency caps, caching of area resolution, backoff, clear errors |
| Migration drift | Additive `if not exists`; apply manually as today; Phase F adds a migration runner |
| Lock heartbeat adds DB load | Renew every 30s only while a turn is active; single-row update; measure |
| SSE changes break the UI | Keep `text`/`done` untouched; `activity` is additive and ignored by the current client |
| Idempotency key collisions | Keys derived from approval id + content hash; unique index; explicit conflict handling |
| Scope creep into a runtime rewrite | Phase B guardrails are limited to heartbeat, attempt, idempotency, events; no queue, no new state machine |
| Model ignores `start_discovery` | Keep `search_places` working; add prompt guidance and a deterministic scheduled path; measure adoption |

### 5.10 Rollback plan

- **Code:** revert the Phase B commits. New tables/columns remain but are unused; this is safe.
- **Migrations:** do not drop in production during rollback. If a full removal is required, drop only the new tables (`discovery_candidates`, `contact_evidence`, `run_events`, `tool_calls`, `discovery_jobs`) and the new nullable columns after confirming no references.
- **Feature flags:** gate `start_discovery` and the `activity` SSE behind env flags so it can be disabled without a deploy.
- **Data:** existing contacts/runs are never overwritten destructively; new evidence rows are additive.

### 5.11 Explicitly deferred to later phases

- Durable queue/consumer and explicit task state machine (Phase C).
- Tool registry with schemas/permissions/risk (Phase D).
- Model gateway and cross-provider fallback (Phase D).
- Context retrieval, memory provenance/expiry, evaluation suite (Phase E).
- Roles, audit, migration runner, CI, multi-workspace (Phase F).

---

## 6. Phase C — Durable execution and explicit task lifecycle

**Goal:** runs complete reliably without a browser tab, with truthful states, real cancellation, and bounded concurrency.

**Changes**

1. **Explicit states** (additive; map to existing values where possible):
   `queued → planning → running → waiting_for_tool → waiting_for_approval → retrying → completed | failed | cancelled`.
   Keep `done`/`waiting`/`stopped` as aliases in the API for compatibility, or map them in a view. Do not break the frontend.
2. **Job queue table** (`job_queue`): `id`, `workspace_id`, `run_id`, `kind`, `available_at`, `attempts`, `locked_until`, `last_error`. The existing 2-minute cron becomes a consumer that claims a bounded batch and processes with `waitUntil`. This is the durable primitive; Cloudflare Queues can replace the consumer later behind the same interface.
3. **Heartbeat-based recovery**: resume only runs with a free lock and stale heartbeat; fail only after an explicit, configurable wall-clock budget.
4. **True cancellation**: a cancellation flag checked between tools and before side effects; tools receive an abort signal where possible. A cancelled run cannot create new contacts/approvals.
5. **Idempotency everywhere**: side-effecting tools accept an idempotency key derived from run + turn + tool + args hash.
6. **Per-run budgets**: turns, tool calls, tokens, wall clock; explicit failure reasons.
7. **Approval recovery**: scheduled sweep for `sending` rows; no permanent stuck state.
8. **Inbound dedupe**: unique provider message id; webhook replay safe.

**Exit criteria:** a run continues to completion with the tab closed; a cancelled run stops before its next side effect; no duplicate sends under retry; all states are observable and tested.

**Dependencies:** Phase B events/tool_calls and idempotency fields.

---

## 7. Phase D — Tool registry and model gateway

**Goal:** make capabilities explicit and providers replaceable without touching the runtime.

### 7.1 Tool registry

Replace the plain `TOOLS` object with a registry entry per tool:

```ts
type ToolDef = {
  name: string
  description: string
  input: JSONSchema
  output: JSONSchema
  risk: 'read' | 'write' | 'external' | 'financial' | 'communication'
  sideEffects: boolean
  approval: 'never' | 'conditional' | 'always'
  timeoutMs: number
  retries: { attempts: number; backoffMs: number }
  idempotent: boolean
  agents: Kind[]
  validate?: (args: unknown) => unknown
  run: (ctx: Ctx, args: unknown) => Promise<ToolResult>
}
```

- Runtime validation of model args; structured `ToolResult` (`ok`, `data`, `summary`, `error`).
- Per-agent allowlists replace the hardcoded map (same behaviour, explicit metadata).
- Risk/approval policy enforced in the executor, not in prompts.
- Tool execution records already exist from Phase B.

### 7.2 Model gateway

```ts
type ModelRequest = {
  messages: Msg[]
  tools?: ToolSpec[]
  json?: boolean
  stream?: boolean
  task: 'plan' | 'act' | 'review' | 'extract' | 'write'
  budget?: { maxTokens?: number; maxCost?: number }
}

type ModelResult = {
  text: string
  toolCalls: ToolCall[]
  usage: { input: number; output: number }
  provider: string
  model: string
  latencyMs: number
  cost?: number
}
```

- `Provider` interface with `GroqProvider` first; add **one** fallback (OpenRouter or a direct provider) after a capability/cost probe.
- Capability registry: context window, tool support, JSON mode, streaming, cost, rate limits.
- Routing by task, budget, health, and latency; deterministic fallback order; explicit failure reasons.
- Remove duplicated model lists; one source of truth exposed to the API and frontend.
- Record `model_calls` (provider, model, tokens, latency, cost, error) for cost and quality analysis.

**Exit criteria:** the platform runs on Groq with a tested fallback; model choice is data-driven; no hardcoded list drift; tool args are validated; risk policy is enforced.

---

## 8. Phase E — Context, memory, observability, evaluation

**Goal:** make the platform debuggable, measurable, and context-efficient.

1. **Context assembly layer**: explicit budget per model; reserved output; relevance-ranked memories; task-scoped facts; structured prior-run summaries instead of raw step dumps.
2. **Memory model**: `scope`, `kind` (fact/preference/outcome/assumption), `source`, `confidence`, `verified`, `expires_at`, `superseded_by`. Retrieval filters by scope and provenance. Model-generated assumptions are labelled.
3. **Task memory**: a structured `run_facts`/`task_state` record (what we know, tried, failed, produced) that survives transcript deletion.
4. **Observability**: traces for run/turn/tool/model; latency and cost dashboards; error taxonomy; retention policy; redaction.
5. **Evaluation**: a small golden set for discovery extraction, dedupe, tool-call accuracy, plan quality, and email quality; run in CI; track regressions.
6. **CI**: local Postgres service (Docker or documented script), typecheck, tests, frontend build, migration check.

**Exit criteria:** every run has a trace; context stays within budget; memory is provenance-aware; evals run on every change.

---

## 9. Phase F — Governance, scale, operations

**Goal:** safe operation for a larger team and, if desired, multiple workspaces.

1. **Roles/permissions**: owner/operator/viewer; approval permissions; workspace scoping enforced in every query.
2. **Audit trail**: immutable records for approvals, sends, settings changes, contact edits, tool side effects.
3. **Approval policy**: risk-based; exact-action binding/hash; expiry; attempts; clear UI states.
4. **Migration runner + schema version table**; staging environment; feature flags.
5. **Operations**: runbooks for stuck approvals, provider outages, failed sends; backup/restore verification; alerting.
6. **Multi-workspace readiness**: workspace-scoped runtime, per-workspace provider keys/limits, data isolation tests.
7. **Security hardening**: SSRF allow/deny rules, DNS/IP checks, redirect limits, CSRF/origin checks, secret redaction, dependency review.

**Exit criteria:** least-privilege access, auditable actions, repeatable deploys, tested recovery, and isolation.

---

## 10. Cross-phase engineering standards

- **API compatibility:** additive fields/endpoints only; deprecate explicitly with a version or a documented window.
- **Schema:** additive migrations; `if not exists`; no destructive change without a separate approved plan and backup.
- **Types:** no new `any` in core paths; validate at boundaries (HTTP, model args, provider responses).
- **Timeouts:** every external call has one; no unbounded fetch.
- **Retries:** only for idempotent operations or with an idempotency key; bounded with backoff.
- **Errors:** typed taxonomy (`provider_down`, `rate_limited`, `invalid_args`, `not_found`, `forbidden`, `timeout`, `budget_exceeded`); user-facing text stays plain.
- **Logging:** structured, redacted; never log secrets, full email bodies, or auth tokens.
- **Tests:** each behaviour change gets a test; integration tests use the fake network; no live provider calls in CI.
- **Measurements:** record before/after for any performance or yield claim.
- **Reversibility:** each phase can be disabled by flag or reverted without data loss.

---

## 11. What must not change

- The visual design, navigation, dashboard layout, and existing screens.
- Existing API paths and response shapes the frontend depends on.
- Existing table names and data; no destructive migration.
- Email branding, plain-text copy, and the approval-first outreach model.
- Sign-in flow, session cookie behaviour, and allowlist semantics.
- Do-not-contact semantics.
- The Zome read-only boundary: no ledger writes, payouts, or merchant account changes without a separate approved design.
- OSM/Tavily/Google Places/Resend/Groq as working integrations; add fallbacks, do not remove.

---

## 12. Top five problems and how the roadmap addresses them

| Rank | Problem | Addressed in |
|---|---|---|
| 1 | Merchant discovery is slow, capped, non-progressive, LLM-orchestrated | **Phase B** |
| 2 | Execution is not durable; lifecycle implicit | Phase B (guardrails) + **Phase C** (queue/state machine) |
| 3 | Contact enrichment, dedupe, provenance too weak | **Phase B** |
| 4 | Groq-only model layer; hardcoded lists; no fallback | Phase D |
| 5 | No end-to-end observability, context assembly, streaming | **Phase B** (events/tool_calls) + Phase E |

Phase B intentionally touches problems 1, 2, 3, and 5 at the minimum level needed to make discovery trustworthy and measurable, without committing to the larger runtime and provider work.

---

## 13. Recommended first implementation phase

**Proceed with Phase B: Merchant discovery vertical slice + execution guardrails.**

Rationale:

- It is the highest business impact and the clearest measurable outcome.
- It is additive and reversible; it does not require a frontend redesign or a paid platform tier.
- It creates the data (events, tool calls, evidence, idempotency) that Phases C–E depend on.
- It reduces the biggest correctness risks (lost candidates, duplicate/invented contact data, stuck sends) while improving yield.
- It keeps every existing workflow working: `search_places`, approvals, schedules, briefings, meetings, and the current UI.

**Before starting Phase B, confirm:**

1. Cloudflare plan (to know whether a queue is available later). Phase B assumes no queue.
2. Discovery source policy: OSM primary, Google optional; merge vs substitute.
3. Definition of "verified" for email/phone, and whether auto-send requires it.
4. Retention policy for candidates, evidence, events, and tool results.
5. Whether a second model provider is desired in Phase D and which one.

**First three commits:**

1. `docs` + additive migrations 0008–0010 (no runtime use).
2. `run_events` + `tool_calls` + SSE `activity` + lock heartbeat/attempt (tests).
3. `discovery.ts` skeleton: area resolution, query matrix, raw persistence, conservative dedupe (tests).

---

## 14. Verification checklist for Phase B completion

- [ ] `cd api && npx tsc --noEmit` passes.
- [ ] `cd web && npm run build` passes.
- [ ] `cd api && npm test` passes with a provisioned local Postgres (documented setup).
- [ ] New migrations apply cleanly and are re-runnable.
- [ ] Existing routes return their previous shapes; new fields are additive.
- [ ] `search_places` behaviour is unchanged for existing runs.
- [ ] A fixed area/category discovery run shows measured improvement in unique candidates and duplicate suppression.
- [ ] Every newly discovered email/phone/website has `contact_evidence`.
- [ ] Interrupted discovery resumes from `cursor` without duplicating contacts.
- [ ] Retried approval does not duplicate a send.
- [ ] `run_events` and `tool_calls` are present for every tool call and status change.
- [ ] Cancellation prevents new side effects (if included in the Phase B guardrail scope).
- [ ] No secrets in logs; no destructive schema change.

---

## 15. Conclusion

The platform does not need a rewrite. It needs its core growth workflow to become a durable, observable, deterministic pipeline, and its execution loop to become honest about state and failure. Phase B delivers both at the smallest useful scope, proves the improvement with metrics, and lays the foundation for the later phases without breaking the product.
