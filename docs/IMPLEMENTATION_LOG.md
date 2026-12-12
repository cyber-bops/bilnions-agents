# Implementation log

A short, factual record of what has been built, what it changed, and how it was
verified. It is not a changelog of every commit and it is not a runtime
instruction source. PostgreSQL remains authoritative for runtime state.

**Last updated:** 2026-12-11

---

## Milestone 1 — Phase B execution safeguards (complete)

**Goal:** make runs durable, observable, budgeted, and safe to retry before
building discovery and the ICM layer on top.

**Implemented**

- Additive migrations `0008_discovery.sql`, `0009_run_events.sql`,
  `0010_idempotency_retention.sql`, `0011_phase_b_runtime.sql`.
- Ordered `run_events` with a concurrency-safe per-run sequence
  (`runs.event_seq`), and one `tool_calls` row per tool execution.
- Attempt fencing on every run write (`runs.attempt`), heartbeat renewal, and
  stale-attempt rejection.
- Per-run budgets (`runs.budget`): turns, tool calls, tokens, wall clock.
- Deterministic contact normalisation and verification
  (`found`, `syntax_valid`, `domain_verified`, `verified`); no mailbox is
  marked `verified` without a configured provider.
- Idempotent approvals: one idempotency key per draft, delivery states
  (`unknown|sent|delivered|bounced|failed|ambiguous`), safe recovery of stuck
  `sending` rows.
- Resend sends carry an `Idempotency-Key` and a timeout; a transport failure
  after the request is recorded as `ambiguous`, not retried blindly.
- Retention cleanup driven by per-row `expires_at`; `NULL` means deliberate
  hold.
- API: `budget` and `workflow` accepted on run creation, `GET
  /api/runs/:id/events?after=`, run detail includes `workflow` and `attempt`.

**Verification**

- `cd api && npx tsc --noEmit` — pass.
- `cd api && npm test` — 120 tests pass (108 existing, 3 migration, 9 Phase B
  runtime).
- Auto-send test updated to require `email_status = 'verified'` and a known
  source, matching the code gate.

**Measured effect**

- Every tool call and status change now has a machine record.
- A stale Worker cannot finalise a newer attempt.
- A duplicate approval click does not send twice; an ambiguous send is visible.

**Known limits**

- No mailbox verification provider is configured, so email verification stops
  at `syntax_valid` or `domain_verified`.
- `delivery_state` is recorded from what the provider says; it is not an
  exactly-once delivery proof.

---

## Milestone 2 — ICM workspace and validation (complete)

**Goal:** make workflow context explicit, machine-readable, budgeted, and
testable without replacing the runtime.

**Implemented**

- `_shared/company.md`, `voice.md`, `governance.md`, `context-policy.md`,
  `model-profiles.md`.
- `_shared/tools/` (`registry.md`, `integrations.md`) and `_shared/quality/`
  (`checks.md`, `evals.md`).
- `knowledge/healthcare.md`, `knowledge/lagos-areas.md`.
- `_schemas/context-manifest.schema.json`, `execution-step.schema.json`,
  `model-profile.schema.json`.
- `_templates/manifest.json`, `model-profile.json`, plus the existing
  workflow/stage/reference starters.
- Five workflow folders: `10_merchant_discovery` (with seven stage contracts
  and four references), and contract-only `20`–`50`.
- `_tools/validate_icm.mjs`: manifests validate against the schemas; declared
  files exist; stages declare ownership, input/output, validation, failure,
  retry, side effect, approval, budget and observability; external-send or
  financial steps require approval; tool names exist in `api/src/tools.ts`;
  links resolve; no obvious secret appears; the generated registry is fresh.

**Decisions**

- Manifests are **JSON** (`manifest.json`), not YAML. JSON avoids a YAML parser
  dependency in both the Worker and the validator, and validates directly
  against JSON Schema. The proposal's target structure is updated to match.
- Validation runs in Node (`_tools/validate_icm.mjs`), so it uses the runtime
  already required by the repository and needs no Python package.
- The runtime registry is generated (`api/src/icm-registry.ts`) and checked for
  freshness. The Worker never reads the filesystem at request time.

**Verification**

- `node _tools/validate_icm.mjs` — 5 manifests, 31 stages, 41 declared files,
  67 internal links, 28 tools; no errors (five duplicate-guidance warnings).
- `cd api && npx tsc --noEmit` — pass.

---

## Milestone 3 — Runtime ICM loader (complete, flagged)

**Goal:** let a run load the selected workflow's declared context without
loading the whole tree, and never silently truncate governance.

**Implemented**

- `api/scripts/generate-icm-registry.mjs` compiles the manifests and their
  declared Markdown into `api/src/icm-registry.ts`.
- `api/src/icm.ts`: `listWorkflows`, `manifest`, `declaredFiles`, `readFile`
  (allowlisted to declared files), `assembleContext` (mandatory first, optional
  until the role budget, trimmed files reported), `describeWorkflow`,
  `catalogue`, and `icmEnabled`.
- `ContextBudgetExceeded` is explicit: mandatory context that does not fit the
  role budget fails the run; it is never shortened.
- `api/src/runner.ts`: when `ICM_ENABLED` is on and `runs.workflow` is set, the
  declared context is added once, before the first turn, and recorded as
  `context_loaded` / `context_trimmed` events.
- `read_workflow` tool: list workflows, read a contract, or read one declared
  reference file. It cannot read an undeclared path.
- `GET /api/workflows` returns the catalogue without file bodies.
- `api/src/model-profiles.ts`: profiles start `unmeasured`; role routing is
  gated by `ICM_MODEL_ROUTING` and has no effect until a role is approved.

**Verification**

- `api/test/discovery.test.ts` covers context assembly, allowlisting, overflow,
  the catalogue, and the API route.
- `cd api && npx tsc --noEmit` — pass.

---

## Milestone 4 — Merchant discovery engine (complete)

**Goal:** replace ad-hoc searches with a deterministic, resumable job that
persists provenance and never fabricates contact data.

**Implemented**

- `api/src/discovery.ts`:
  - area resolution once (Nominatim, then Photon) and a stable query matrix,
    including a 2×2 grid for dense areas;
  - Overpass queries with mirror fallback and a bounded timeout;
  - every raw element persisted as a `discovery_candidates` row before the next
    query (`on conflict` on the source ref), so a crash loses at most the
    current query;
  - exact-match normalisation (name, domain, phone, email) with the raw value
    kept;
  - conservative promotion: link or mark `duplicate`, never merge on name alone
    across areas, fill only missing fields, and record a `contact_evidence` row
    for every saved field;
  - bounded deterministic verification (syntax, MX, phone, reachability); never
    sets `verified` without a provider;
  - fixed-score ranking with reasons and explicit exclusion of public
    facilities;
  - `createJob`, `advanceJob`, `cancelJob`, `listJobs`, `jobDetail`, `rankJob`.
- Tools: `start_discovery` and `check_discovery` (dome only). Discovery has no
  draft or send tool.
- API: `GET/POST /api/discovery`, `GET /api/discovery/:id`,
  `POST /api/discovery/:id/advance`, `POST /api/discovery/:id/cancel`.

**Verification**

- `api/test/discovery.test.ts` (14 tests): area resolution, query matrix,
  persistence, evidence, dedupe, resume, dirty listing, cross-area name
  collision, provider outage, deterministic ranking, idempotency, API routes.
- `cd api && npm test` — 134 tests pass (108 agents, 14 discovery, 9 Phase B
  runtime, 3 migration).

**Measured effect**

- A resumed job does not duplicate a contact and does not lose a candidate.
- An invalid email is never promoted; the raw phone is kept and its normalised
  key is separate.
- Every saved email, phone, website and address has dated evidence.

**Known limits**

- No end-to-end evaluation on a real area has been recorded yet, so the
  workflow is `implemented`, not `verified`.
- Google Places is still an alternative source for the manual `search_places`
  tool; the discovery engine currently uses OSM only.
- Enrichment from a candidate's own website is described in stage 04 but is not
  yet run automatically inside the job; the existing `read_website` /
  `find_email` tools cover it when a model asks.

---

## Milestone 5 — Model efficiency and product readiness (in progress)

**Implemented**

- `api/scripts/benchmark-models.mjs`: a fixed, deterministic task set for
  `plan`, `act`, `review`, `extract` and `write`; measures success, unsupported
  claims, tool-arg validity, JSON validity, latency and estimated cost. It is
  manual and live; CI does not call a provider.
- `_shared/model-profiles.md` and `api/src/model-profiles.ts` record the
  policy: no role is approved until a benchmark result is reviewed.
- `docs/OPERATIONS.md`: deploy order, additive-migration rules, environment
  flags, what to watch, run recovery, ICM regeneration, retention, rollback.
- `api/src/icm.ts` adds deterministic workflow selection (`selectWorkflow`):
  an obvious ask maps to one workflow; anything else has no workflow. A run
  accepts an explicit `workflow` only when the manifest declares it. Selection
  happens only when `ICM_ENABLED` is on, so default behaviour is unchanged.
- Tenant isolation: `api/test/discovery.test.ts` proves a job is not visible,
  readable, advanceable, or cancellable from another workspace.
- `api/test/discovery.test.ts` covers workflow selection and the recorded
  `runs.workflow` through the API.

- `api/test/live-discovery.test.ts` runs the real engine against live
  Nominatim/Overpass and the throwaway test database when `LIVE_DISCOVERY=1`.
  It is skipped by default; the normal suite never calls a provider.
- `OVERPASS_URL` lets an operator point discovery at a working Overpass mirror
  without a deploy (tried before the built-in list).
- Retention pruning is bounded per table (`cleanupExpired(d, ws, batch)`), so a
  backlog does not hold one long transaction on Neon's HTTP driver.

**Verification**

- `cd api && npx tsc --noEmit` — pass.
- `cd api && npm test` — 140 tests pass (108 agents, 19 discovery, 10 Phase B
  runtime, 3 migration); the live evaluation test is skipped by default.
- `node _tools/validate_icm.mjs` — no errors.

**Live evaluation attempt (2026-12-06)**

- Nominatim resolved `Lekki Phase 1, Lagos` to a real bounding box.
- Every public Overpass mirror then failed from this network: the main host
  timed out, one returned an empty/broken database, one was at capacity (502),
  one refused non-whitelisted use (403), and others were unreachable.
- The engine behaved correctly: it paused the job, kept the cursor, and
  recorded the failed query instead of inventing results.
- No end-to-end result is recorded, so `10_merchant_discovery` stays
  `implemented`, not `verified`. Re-run with a working mirror or
  `OVERPASS_URL` when the provider recovers.

**Remaining**

- Run the benchmark against the models on the account and record the result.
  The key exists only as a write-only Cloudflare secret, so it cannot be read
  back by the CLI; export it locally or authorize a one-off run in the Worker.
- End-to-end evaluation of `10_merchant_discovery` on a fixed real area.
- Alerting is documented but not yet wired to a pager or inbox.

---

## Phase 2: discovery coverage (branch `discovery-coverage`)

**Verified baseline first.** The ZIP was byte-identical to GitHub `main` at
`eaed484`; `70c092d` is an ancestor of `main`. 140 tests, typecheck, web build
and ICM validation all passed before any change.

**Problems found in the code (beyond the two the audit named)**

- `buildQueryMatrix` ended in `slice(0, 12)` with tiles outermost, so a 4-tile
  grid with 4+ categories silently lost the last tiles.
- Each Overpass query ended `out ... 120`: a dense tile was silently cut at 120.
- A failed query left the cursor on itself, so one failing query blocked the job.
- Reaching `max_total` ended the job with later queries unreported; promotion
  was limited per call and a job could be marked `done` with candidates still `new`.
- No lease: two callers could advance one job and overwrite each other.
- `normaliseDomain` makes every Facebook/Instagram page `facebook.com` and every
  Gmail address `gmail.com`; domain matching would merge unrelated clinics.
- `search_places` deduplicated by lower-cased name only, merging same-name
  businesses in different places, and capped at 50 without saying so.

**Changes**

- Complete, persisted, fairly ordered plan with per-entry status; request
  budget; adaptive splitting of full tiles (depth 2, 400-entry ceiling);
  explicit `deferred`/`failed`/`truncated` reporting; `coverage` in job stats.
- Retries behind untried queries, 3 attempts, stop after two failures in a row.
- Lease with fencing and heartbeat on every write; cancel is respected mid-call.
- Rate limit (`DISCOVERY_MIN_INTERVAL_MS`) and bounded concurrency (default 1, max 3).
- The cron resumes idle paused jobs (`resumeDiscoveryJobs`), oldest first.
- One matcher (`sameBusiness`) and one dedupe for discovery and `search_places`;
  shared hosts and free mailboxes are never identities; same-name needs the same
  area or nearby coordinates.
- `search_places` now calls `resolveAreaBox` / `overpassSearch` / `dedupeFound` /
  `knownContacts`. Name, schema and result fields are unchanged; it now reports
  merged duplicates, the 50-result cap and provider truncation (notes come first,
  because older tool results are shortened from the end). It stays a separate
  tool because it is an unsaved, single-call preview, and because the Google
  Places path has no job equivalent.
- Candidate rows are inserted in one statement per query (Worker subrequests).
- Migration `0012_discovery_plan.sql` (additive): lease columns, `query_id`.
- API: `POST /discovery` and `/advance` accept `max_queries`; `/advance` accepts
  `concurrency`; job detail adds `plan`. Existing fields are unchanged.

**Evidence.** 179 API tests pass (140 existing, 39 new in
`api/test/discovery-plan.test.ts`), all against a simulated provider. No live
provider was used. See the regression list in that file.

**Not done / remaining risk**

- Name+area matching is still weak for chains with identically named branches in
  one suburb and no coordinates; they stay separate by design.
- A job's `max_total` counts saved contacts, not candidates.
- `verifyNew` still limits verification per call; website enrichment is Phase 3.
- Plan sizes assume the Worker paid plan for subrequest allowance; the per-call
  limit of 12 requests keeps a free-plan call near the limit but is not proven.

---

## Phase C, increment 1: durable job queue (VERIFIED)

Roadmap §6 item 2. Migration `0013_job_queue.sql` (additive; apply before deploying the code),
`src/queue.ts` (enqueue, claim with lease and `skip locked`, complete, release, fail with backoff,
dead-letter), `processQueue` in `src/schedule.ts`. `startRun` and `resumeRun` enqueue a job due in 60s
as a safety net; the 2-minute cron consumes a bounded batch (5) and never executes a finished run or
one whose lock or heartbeat is live. Runs without a job (from before this change) are enqueued by
`resumeRuns`. Enqueue failure in `startRun` is logged, not fatal. Tests: `api/test/job-queue.test.ts` (11).

Verified by the project owner on a local machine (not by the author, who had no runtime):
TypeScript typecheck passed; full suite 326 passed, 2 skipped, 0 failed; all 11 job-queue tests
passed; local PostgreSQL start and stop succeeded. Not applied to production; not deployed.

---

## Phase C items 3 and 4: heartbeat recovery and true cancellation (UNVERIFIED: not yet run)

No migration. Tests: `api/test/cancel-recovery.test.ts`. The author had no runtime: typecheck and
tests have NOT been run.

**Item 4, cancellation.** A turn is *active* only while the run is `running` and still on the attempt
that turn claimed (`src/cancel.ts`). Stop, a failure by recovery, or a newer Worker each end that.
Three layers use it. (1) Before every real tool, `renewLease` renews the lock and heartbeat and says
whether the turn is still active; if not, the tool and the rest of the turn are skipped.
(2) Every write that creates an approval (4 tools, via `insertApproval`), a contact (`save_contact`) or
a memory is one statement gated on the same condition, so a Stop landing between check and write
cannot be overtaken; the tool then reports a cancel, not "already drafted". (3) Each turn has an
`AbortSignal` (`Ctx.signal`) driven by a 2s watch; `abortable` stops waiting for a slow tool at once.
The tool itself is not killed: only its gated writes are prevented. `stopRun` also cancels the run's
discovery jobs, and the cron sweeps jobs of stopped runs created after the stop.
Not gated: updates to contacts that already exist (`save_contact` filling a field), and `start_discovery`
creating a job (swept by the cron within one cycle). Say so before relying on either.

**Item 3, recovery.** A run is *live* while its lock is held or its heartbeat is newer than
`RUN_STALE_SECONDS` (default 60); live runs are never resumed or failed by the cron. A run that is not
live is failed past its wall-clock budget (its own `budget.max_wall_seconds`, else
`RUN_MAX_WALL_SECONDS`, default 1800; 0 = no cap), failed as abandoned after `RUN_ABANDON_SECONDS`
(default 1800, never below twice the stale threshold), otherwise resumed through the queue. Failing
bumps the attempt, is fenced by the attempt the cron saw, and records a `budget`/`status` event with
the reason. All defaults reproduce the previous behaviour. A long turn now keeps its lock by renewing
it between tools.

Behaviour change to check: the old 30-minute rule failed runs with no heartbeat for 30 minutes; the
new rule also fails a non-live run that has exceeded its wall-clock budget since it started.

First local run (project owner): typecheck passed; 343 passed, 1 failed, 2 skipped. The one failure was the
test 'two crons at once', which counted the planning call as a second execution; the test now counts the
planning call, the agent call and the claimed attempt separately. Still UNVERIFIED until the full suite passes.

Not done: items 1, 5, 6, 7, 8 of §6.

---

## How to verify the current state

```sh
cd api
npx tsc --noEmit
npm run db:up
npm test
npm run db:down

cd ../web
npm run build

cd ..
node _tools/validate_icm.mjs
node api/scripts/generate-icm-registry.mjs --stdout > /dev/null
```

---

## Stage 0: security hotfix (not deployed)

Safe fetcher for every model- or record-supplied URL, strict tool arguments, evidence-gated phone and
website, fail-closed auto-approval. No migration. See `docs/STAGE0_SECURITY_HOTFIX.md` and
`docs/SECURITY_SSRF.md`. 129 DB-free tests passed locally under a vitest-API shim; the DB-backed tests
were written but not run (no PostgreSQL in the authoring sandbox).

## Platform intelligence upgrade — Stage 1 (tool registry)

Status: **Implemented. Locally tested only in the authoring sandbox (pure logic, vitest shim). Not yet verified on the maintainer machine.**

- Phase C evidence unchanged (345 passed / 2 skipped, migration 0013 applied, Worker 1f317265). **Production queue execution has not been verified end-to-end.**
- `api/src/tool-registry.ts`: policy (risk, side effect, approval gate, timeout, retry) for all 28 tools; `gateTool` refuses unregistered, non-allowlisted, financial and administrative tools.
- Timeout/retry safety: a timeout does not prove work stopped. Each attempt gets an AbortSignal that is aborted at the deadline; a short grace period reports whether it settled; late results are discarded. Side-effect tools get one attempt and a timeout is reported as UNKNOWN outcome (error code `tool_timeout_unknown_outcome`, model told to check state, not repeat). Read tools are retried once only if the first attempt is confirmed stopped, so two attempts never overlap. Most existing tools ignore the signal, so in practice a hung read is not retried. Outer cancellation stops retries.
- `runner.ts`: gate evaluated once per call before execution; tools run through `runPolicy` with a derived `signal`.
- Known limit: tools that ignore `ctx.signal` may keep running after a timeout (result discarded). Making them honour it is follow-up work.
- Not done: Stages 2–9.

## Platform intelligence upgrade — Stage 2 (model gateway)

Status: **Implemented. Locally tested in the authoring sandbox only for pure logic (vitest shim). Not yet verified on the maintainer machine.** Stage 1 was reported verified by the maintainer (vitest passing).

- `api/src/model-registry.ts`: the single registry (capabilities, tier, known prices, preference order), `routeModel` (task needs, availability, budget, cost/quality policy, escalation; returns an auditable decision and never throws), cost estimation, and the provider-independent `ModelRequest/ModelResult/Provider` types. Unknown prices are `null`, never guessed, and a budget cap rejects a model whose price is unknown.
- Duplicate model lists removed: `groq.ts` PREFERRED, `api.ts` MODELS, `learn.ts` default and `model-profiles.ts` PROFILES now read the registry. Measured quality still lives in `model-profiles.ts`; every profile remains `unmeasured`.
- Migration `0014_model_calls.sql` (additive, idempotent, rollback noted). `api/src/model-calls.ts` records each model call (tokens, estimated cost, latency, outcome, stand-in) and `costForRun` reports per-run cost. `runner.ts` meters the acting, summarisation, planning and review calls. A failure to record is logged and never fails a run.
- `api/src/benchmark.ts`: deterministic scorer over any `Provider`, tested with mock providers. **No live benchmark has been run; live results are pending** (needs GROQ_API_KEY; the existing `scripts/benchmark-models.mjs` remains the live harness).
- Behaviour unchanged by design: model selection in the runner is still governed by `pickModel` and the agent's own model; `routeModel` is available and tested but is not yet driving live selection. Fallback/stand-in handling remains in `groq.ts` (already tested by existing tests).
- Known limits: `groq.ts` is the Groq adapter but does not yet implement `Provider`; `decision` is not yet populated by the runner; `model_calls` is not yet covered by retention settings; tool-call-level streaming usage is as reported by Groq.

## Stage 2 integration (follow-up)

Status: **Implemented and verified on the maintainer machine.** The maintainer subsequently ran the complete test suite successfully.

- Runner selection: `api/src/model-select.ts` (`selectModel`) replaces `pickModel` and the old `strongest()`. Order: benchmark-approved profile (only with ICM_MODEL_ROUTING; none approved today) → `routeModel` over the models the account offers, skipping any set aside (busy/failing) → best model on the account → the agent's own model. `pickModel` was removed; `approvedFor` and `routingEnabled` remain. The agent's configured model still drives acting and summarisation (recorded as a `pinned` decision), so agent behaviour is unchanged.
- `groqProvider(d)` in `groq.ts` implements the shared `Provider`, with the same stand-in and rate-limit handling; Busy/TooBig/Down/missing key/404/empty reply return explicit `errorCode`s, and unexpected errors still throw.
- Every metered call (planning, acting, summarisation, review) stores its full decision in `model_calls.decision`.
- Retention: migration `0015_model_calls_retention.sql` adds `expires_at` (default 30 days) and `retention_settings.model_calls_days`; `retention.ts` prunes `model_calls` in bounded batches. As with other tables, changing `model_calls_days` does not yet drive `expires_at` (column default is authoritative; same as existing tables).
- Tests: `api/test/model-integration.test.ts` (DB). Typechecks: runner.ts, groq.ts, model-select.ts, model-calls.ts, retention.ts, benchmark.ts pass strict `tsc` in the authoring sandbox with only missing-external-module errors filtered (zero errors reported).
- Not done / limits: `MODEL_ROUTING_POLICY=cost` is untested against a live account; the live benchmark is still pending; `routeModel` selects among models but does not itself retry; reviewing/planning use a fixed token estimate (2500) when checking which models are set aside.

### Stage 2 integration — test correction (after maintainer run: 10/12 passed)

Both failures were test-fixture errors, not gate or adapter bugs. (1) An approved profile is honoured only if the account offers the model; the fake account did not list qwen, so the gate correctly refused it. The fixture now lists it and additional cases prove the gate (flag off, model not offered, other roles). (2) `fakeNet` is scripted and an empty script returns 400; the test supplied no turns. It now scripts turns and the benchmark scorer is asserted end-to-end against the real adapter. One genuine adapter fix: 401/403 now map to `unavailable` instead of `invalid_response`. Status: implemented and verified; the maintainer subsequently reported that the complete test suite passed.

## Stage 3 — context, memory, orchestration (integrated)

Status: **Implemented, integrated and locally verified by the maintainer.** Verification: strict TypeScript check passed; Stage 3 unit tests passed (31/31); Stage 3 database tests passed (18/18); the maintainer also reported that the complete `npm test` suite passed. Production migration 0016 and Worker deployment have not been performed.

Architecture decisions
- The runner stays model-driven (one turn per call, state in `runs.messages`). Task state *mirrors* that loop instead of replacing it: the plan becomes a task with sequential dependent steps, `update_plan` progress is synced, Stop/fail/stale-run cancel it, a deadline comes from the run's wall-clock budget, and completion writes a structured summary. The handler-driven executor `runTask` (same state machine, in-memory and SQL stores) is kept for background jobs and is what Stage 4 discovery will use.
- Duplicate side effects are blocked by a *claim*, not by hoping the model does not repeat itself. Before a side-effect tool runs, a `tool_calls` row with a deterministic idempotency key (run, turn, tool, canonical args) is inserted under a unique index. A retried turn or duplicate job that hits the same key does not run the tool: a finished success is replayed, a known failure may be taken over by exactly one retrier, and an unfinished or unknown claim is reported to the model as UNKNOWN, recorded as a run fact, and ends the task as `needs_review`. `update_plan` is exempt (it only changes in-memory run state).
- Context: the agent's system prompt is unchanged. On the first turn `run-context.ts` adds one bounded block (workspace memory ranked by relevance, plus the previous run's unresolved task state) via `context.ts`, records `context_loaded` / `context_trimmed` events containing ids and reasons only, and wraps external-source items as untrusted. Every acting input is checked against `CONTEXT_INPUT_TOKENS` (default 6500); over budget it uses the existing hard compaction and records counts.
- Memory: `agent_memory` is separate from legacy `memories` (which keeps working). The `remember` tool now also writes structured memory, always as model-sourced, unverified. Verification needs a named `human:`, `system:` or `tool:` verifier (code and DB CHECK); a model-sourced claim needs `human:`. No runner, tool or API file calls `verifyMemory` (a test enforces this). Runs record a runtime-written `execution_history` memory.
- Workspace isolation: every query is workspace-scoped; composite foreign keys tie `task_state`, `task_steps` and `run_facts` to their run and task workspace; memory writes check run and task ownership inside the insert.
- Everything new fails open (try/catch with a log) so a missing table never fails a run.

Behaviour changes to be aware of: an extra context block appears only when memories or unresolved task state exist; an input estimated over 6500 tokens is compacted before the call instead of after a TooBig error; side-effect tool calls now insert their `tool_calls` row at claim time with a key; identical side-effect calls in the same turn are deduplicated.

Known limits: a replayed `draft_*` call does not re-increment the in-memory `approvalsMade` counter; memory conflict detection is per key, and the `remember` key is a slug of the first words, so paraphrases of one fact do not conflict; `queue.ts` itself is unchanged (recovery is called from `processQueue` in `schedule.ts`, duplicate protection is the claim plus the existing run lock); `verifyMemory` has no HTTP endpoint (a reviewed workflow must add one); no heartbeat renewal for long handler steps.

---

## Overture places and faster, cleaner discovery (2026-12-11)

**Why:** Scout's Surulere and Yaba runs crawled at two or three searches a turn
because OpenStreetMap kept timing out; it started a new job for the same area
on every turn, saved page titles ("Driving directions to…", "Best labs in
Nigeria") and regulators as contacts, then spent its turns searching for
details one business at a time and ran out.

**Implemented**

- `0024_overture_places.sql`: a `places` table of Overture Maps listings
  (Nigerian health businesses, phones in local format) and `places_imports`.
  `api/scripts/import-overture.py` loads the newest release, reading only the
  row groups that cover Nigeria; `.github/workflows/overture-places.yml` runs
  it monthly. A run that finds under half of what is loaded changes nothing.
- Discovery asks Overture first; where Overture lists the area it skips
  OpenStreetMap. The local table does not count against the request budget.
  Saved contacts keep `place_id = overture:<id>`.
- `search_places` answers from Overture when it has at least five listings.
- A provider failure no longer stops a job's in-call loop while other sources
  make progress.
- `start_discovery` continues any unfinished job for the same area from the
  last week ("Surulere", "Surulere, Lagos" are one area) and reports one
  finished today, instead of starting another.
- `fill_missing_details`: one call fills missing phones, emails and websites
  for many contacts (the same Overture listing, matched by id, phone or name
  with the location agreeing; their own pages; up to six targeted searches),
  with evidence for every value.
- `list_contacts` filters by area and by what is missing, and lists in the
  order contacts were added (it read newest first, so lists counted down).
- `looksLikeBusinessName` drops directions pages, headlines, statistics,
  regulators and generic words in web results and in `save_contact`.
- The default run budget is 30 turns; out of turns, the agent reports what it
  finished and what is left, without "if I could continue".

**Verified:** `npm test` (499 passed, including `test/overture.test.ts`),
`npx tsc --noEmit`, the ICM validator, and the importer against a scratch
database (375 businesses in the Yaba–Surulere box; a dry run over Nigeria
found 5,814 in 17 s).

**Follow-up, the same day.** In production the Surulere and Yaba jobs saved
contacts but reported 0, then stalled. Causes and fixes:

- Saving listings one by one used six to ten SQL statements each (each a Worker
  subrequest, about a thousand per invocation). Listings are now saved in bulk,
  about eight statements per batch of up to 250.
- A discovery call looped through rounds until the invocation ran out of
  subrequests and failed, losing its counts. Calls now meter their own
  subrequests (`SUBREQUEST_BUDGET`, shared fairly between jobs) and stop short.
- "Saved" is counted from the contacts and recorded right after saving; page
  reading and checks that fail are noted in `stats.extras_error`, not lost work.
- The cron also starts queued jobs.
- The default limit per area is 300 (it was 60, sized for OpenStreetMap); a
  job continued under the old limit gets the new one.

## Discovery as an ICM workflow (2026-12-12)

- `workflows/10_merchant_discovery` v2, status `implemented`: five stages that
  match the runtime (`01_scope`, `02_find`, `03_finish`, `04_fill`,
  `05_report`), each with its own contract; the engine's internals
  (deduplication, verification, ranking) are references. New
  `references/overture.md`.
- Stages declare `runtime` (tools, the step shown, and text a result must
  contain); `_schemas/execution-step.schema.json` allows it.
- `ICM_ENABLED` is on in production. Only `implemented`/`verified` workflows
  are chosen by themselves; the others stay documentation.
- With a workflow chosen, the run's steps are the stages (no planning model
  call), the contract and stage files are in the prompt, and each step is
  ticked off when its tool succeeds.

**Verified:** `api/test/icm-stages.test.ts` (a Scout run end to end), the full
suite, and `node _tools/validate_icm.mjs`.

