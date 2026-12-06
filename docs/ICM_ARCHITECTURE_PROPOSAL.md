# ICM Architecture Proposal for Zome Agents

**Status:** revised architecture proposal. Step 1 (catalog, folder contracts, and templates) is approved and implemented. This revision incorporates the review corrections and the model-efficient deterministic-orchestration requirements. It does not advance Step 2, add workflow contracts, or change runtime code, migrations, API contracts, or frontend code.

**Method:** [ICM Architect](https://github.com/RinDig/icm-architect) — Interpretable Context Methodology (Van Clief & McDermott, arXiv:2603.16021).

**Relationship to Phase B:** this proposal is compatible with Phase B and depends on it for runtime integration. It does not replace Phase B guardrails: structured `run_events`, `tool_calls`, attempt fencing, per-run budgets, idempotency, and safe approval recovery remain prerequisites. ICM documentation and validation work can proceed in parallel; the runtime context loader must wait for Phase B.

---

## 0. What this revision adds

This revision answers the seven required outputs:

| Required output | Section |
|---|---|
| 1. Updated target folder structure | §4 |
| 2. Revised implementation sequence | §13 |
| 3. Proposed context manifest specification | §6 |
| 4. Proposed execution ownership specification | §8 |
| 5. Validation strategy | §11 |
| 6. Dependencies on Phase B | §12 |
| 7. Risks and unresolved architectural decisions | §14 |

It also records the earlier review corrections:

- Precedence now separates **what the user asks for** from **how the workflow executes it safely**.
- Contact verification distinguishes `found`, `syntax_valid`, `domain_verified`, and `verified`; syntax or domain checks never establish mailbox verification.
- `_shared/tools/registry.md` is descriptive documentation; `api/src/tools.ts` remains authoritative for tool schemas, permissions, side effects, timeouts, idempotency, and runtime behaviour.
- Context loading is recorded through structured `run_events`, not a duplicate `runs.context_loaded` field. `runs.workflow` remains an optional query aid.
- Workflow statuses are `draft`, `contract`, `implemented`, `verified`, and `deprecated`. Documentation validation alone never qualifies a workflow as `verified`.

**No application code, database migration, API contract, frontend file, or existing configuration was changed by this revision.**

---

## 1. Method and product standard

### 1.1 ICM layers

ICM treats folder structure as the agent architecture. The layers used here are:

| Layer | Typical file | Question it answers | Zome use |
|---|---|---|---|
| L0 | [AGENTS.md](../AGENTS.md) | Where am I? | Small repository navigation document |
| L1 | [CONTEXT.md](../CONTEXT.md) | Where do I go? | Workspace map, authority order, route table |
| L2 | `workflows/<id>/CONTEXT.md`, stage `CONTEXT.md` | What do I do? | Workflow and stage contracts; the control point |
| L3 | `_shared/`, `knowledge/`, workflow `references/` | What rules apply? | Stable company, governance, voice, domain, tool, and model references |
| L4 | PostgreSQL | What am I working with? | Runs, contacts, discovery jobs, candidates, evidence, events, tool calls |

### 1.2 Product standard

The Product Excellence Mandate is part of the architecture, not a separate aspiration. Every workflow contract and validation check must reflect these principles:

| Principle | Architectural consequence |
|---|---|
| Outcome over activity | Success is a completed, usable result, not a message count or tool-call count. Acceptance criteria and benchmarks are mandatory. |
| Evidence over confidence | Every material claim is a known fact, sourced finding, inference, or unknown. Sources and dates are recorded. |
| Reliability over apparent autonomy | State is persisted in PostgreSQL; work resumes from a cursor or checkpoint; stale execution cannot overwrite newer work. |
| Deterministic controls around probabilistic intelligence | Permissions, validation, budgets, idempotency, state transitions, normalisation, and approvals are application code. |
| Specialised workflows over uncontrolled swarms | One workflow contract per repeatable job; no agent is added without measured value. |
| Evaluation before optimisation | Models and workflows are benchmarked against real tasks before role assignment or tuning. |
| Tenant isolation by default | Every read, write, context file, tool call, credential, and usage record is workspace-scoped. |
| Cost-aware intelligence | Quality, latency, and cost are measured together; cheap models are used for bounded tasks where they pass benchmarks. |
| Progressive delivery | Useful results are persisted as they become available; progress is observable and resumable. |
| Reversible engineering | Additive migrations, feature flags, and incremental changes; no destructive rewrite. |

**Production readiness is not established by code existing or tests passing.** A workflow becomes `verified` only after it has passed its contract checks and end-to-end evaluation on realistic tasks.

### 1.3 The central design rule

**Deterministic first.** If a responsibility can be expressed as exact rules, schema checks, state transitions, database constraints, or tool code, the application owns it. A model is used only where language understanding, interpretation, research reasoning, or judgement is genuinely required.

This rule is the basis for the responsibility split in §5 and the execution ownership specification in §8.

---

## 2. Existing architecture assessment

### 2.1 Stack and runtime

| Concern | Current implementation | Evidence |
|---|---|---|
| Edge runtime | Cloudflare Worker, Hono, cron every 2 minutes | `api/src/index.ts`, `api/wrangler.toml` |
| Database | Neon Postgres over HTTP (`@neondatabase/serverless`) | `api/src/index.ts`, `api/src/env.ts` |
| Dashboard | React + Vite, unchanged visual design | `web/src/*` |
| Models | Groq chat completions, streaming, tool calls | `api/src/groq.ts` |
| Email | Resend send + inbound webhook | `api/src/mailer.ts`, `api/src/resend-inbound.ts` |
| Discovery | OpenStreetMap/Overpass/Nominatim/Photon, optional Google Places, Tavily, public social search, website reads | `api/src/tools.ts` |
| Zome data | Read-only Zome API (ADR-0072) | `api/src/zome.ts` |
| Runtime state | `runs`, `runs.messages`, `steps`, `approvals`, `messages`, `meetings`; Phase B tables exist but are not yet used | `api/migrations/*` |

**One run, as implemented:**

1. `POST /api/agents/:kind/runs` creates a `runs` row and returns its id.
2. `POST /api/runs/:id/advance` claims the run by setting `lock_until`, loads `runs.messages` or builds the first message list, and runs one model turn.
3. `system()` assembles the system prompt from the `agents` row, `workspaces.brief`, `skills`, `memories`, goals, and edited examples.
4. On the first turn, `think()` produces a plan; `chat()` then streams the reply and any tool calls.
5. Tools run in parallel when marked `parallel`, otherwise in order; each result becomes a `tool` message and a `steps` row.
6. `runs.messages` is persisted after the turn; `lock_until` is cleared.
7. `wrapUp()` runs a review model, may fix drafts, creates approvals, and finishes the run as `done` or `waiting`.
8. `approvals.decide()` claims a draft, sends it through Resend, and settles the run.

### 2.2 Where context and instructions live today

| Context | Current location | Mutable by | Notes |
|---|---|---|---|
| Agent identity, role, about | `agents` table (seed: `0001_init.sql`, `0006_meetings.sql`) | API/UI | Duplicated in `web/src/Bilnion.tsx` and `web/src/config.ts` |
| Workspace business brief | `workspaces.brief` (seed: `0002_memory_threads.sql`) | Settings UI/API | Contains Zome description, British English, signature |
| Standing instructions | `agents.instructions` | Agent settings | Free text, appended to prompt |
| Standing task / schedule | `agents.standing_task`, `agents.schedule` | Agent settings | Drives cron runs |
| Skills | `skills` table, seeded by migrations `0003`, `0004`, `0006`, `0007` | Skills UI/API | Full text loaded on demand with `read_skill`; gist in prompt |
| Global policy | Hardcoded strings in `runner.ts system()` | Code | Never invent facts, untrusted content, approval-first, writing rules |
| Plan / review prompts | `PLAN_SYS`, `REVIEW_SYS` in `runner.ts` | Code | Not versioned as reference material |
| Tool definitions and policy | `tools.ts` (`spec`, `step`, `run`, comments) and `TOOLS` map | Code | Tool descriptions double as model instructions |
| Memory | `memories` table, written by `remember` and `learnFromEdit` | Model/UI | No provenance or verification |
| Goals | `goals` table | Goals UI/API | Included in every prompt for the agent |
| Approval policy | `agents.approvals` boolean + `approvals.ts` | Agent settings + code | Auto-send path exists |
| Discovery method | `0003` “Prospecting”, `0006` “Covering an area”, `0007` outreach templates, tool descriptions, `standing_task` | DB + code | Several instruction layers, no single contract |
| Verification / dedupe | `tools.ts save_contact`, migrations `0008` | Code/schema | Verification vocabulary exists in schema, not yet enforced end-to-end |
| Runtime state | Postgres | Runtime | Authoritative; must not be copied into Markdown |
| Deployment / operations | `DEPLOY.md`, `api/wrangler.toml` | Humans | Good source, not routed from an agent entry point |

### 2.3 Duplicated or conflicting sources of truth

| # | Fact / rule | Source A | Source B | Conflict or risk |
|---|---|---|---|---|
| 1 | Agent identity (name, role, about) | `agents` table seed (`0001`, `0006`) | `web/src/Bilnion.tsx` `BILNIONS`, `web/src/config.ts` | Three copies. UI can show different text from what the model receives. |
| 2 | Available models | `api/src/api.ts` `MODELS` | `api/src/groq.ts` `PREFERRED`; `web/src/config.ts` `MODELS`; `agents.model` seed | Different lists. Seed uses older models (`llama-3.3-70b-versatile`), UI defaults to `openai/gpt-oss-120b`. Runtime fallback hides drift. |
| 3 | Skills catalogue | `skills` table seeds | `web/src/config.ts` static skill names | Static names (“Prospect research”, “Outbound email”, “Lead list hygiene”) do not match seeded skills (“Prospecting”, “Cold email”, “Outreach templates”, “Covering an area”). |
| 4 | Writing/voice rules | `workspaces.brief` (“British English”, “Bops, Zome”) | `runner.ts` (“plain English”); `0003`/`0004` skills (“British English”, avoid AI tells) | Overlapping rules, mild conflict (“plain” vs “British”), and no single authoritative voice file. |
| 5 | Approval-first policy | `runner.ts` prompt | `tools.ts` tool descriptions/comments; `approvals.ts`; UI copy | Same rule repeated in prose and code. Code is the real enforcement; prose can drift. |
| 6 | Discovery method | `0003` Prospecting | `0006` Covering an area; `0007` Outreach templates; `tools.ts` descriptions; `agents.standing_task` | Multiple instruction layers with no explicit stage contract or precedence. |
| 7 | Connectors | `web/src/config.ts` static `CONFIG` | `api/src/api.ts /connectors` derived from env | UI can show connectors that are not actually connected. |
| 8 | Retention | `docs/DATA_RETENTION.md` | Migration `0010` defaults | Document and schema agree today, but there is no single policy reference used by runtime. |
| 9 | Agent kinds | `api.ts KINDS`, `TOOLS`, migrations, `web/src/Bilnion.tsx Kind`, `web/src/config.ts` | Same | Adding a kind requires edits in several places. |
| 10 | Model role assignment | `runner.ts` `strongest()` for plan/review, `agents.model` for execution | `groq.ts` health-based `standIn()` fallback | A model can stand in for another based on availability, not benchmarked capability. Planning and review silently use the strongest available model. |
| 11 | Context limits | `runner.ts` `compact()` character limits | `groq.ts` token estimate and `TooBig` retry | No per-role or per-model budget; hard compaction can shorten skills and history, including governance-adjacent text. |

### 2.4 Deterministic-orchestration gaps

The current runtime already has deterministic elements: lock claiming, monthly budget checks, tool dispatch, approval claiming, and SQL writes. The gaps are:

- **Workflow selection is implicit.** The agent kind plus the prompt decide what happens. There is no explicit workflow id, no manifest, and no code-level state machine for discovery stages.
- **Step ownership is implicit.** A plan step can be satisfied by model text, a tool call, or a human action without declaring which is allowed.
- **No context manifest.** The prompt is assembled from several sources with no machine-readable declaration of mandatory, optional, agent-specific, schema, and reference material.
- **No role-specific context budget.** `compact()` uses character counts; there is no reserved output budget, no model-aware profile, and no rule that governance must never be truncated.
- **No benchmarked model capability profile.** Model choice is based on a hardcoded preference list and provider health, not measured performance on workflow tasks.
- **No per-workflow acceptance criteria.** Success is judged by the model's prose and a review prompt, not by deterministic checks and benchmark tasks.
- **No execution ownership declaration.** External side effects are constrained by code, but the contract does not state which steps are deterministic, LLM, hybrid, or human approval.
- **No automated context validation.** Broken paths, duplicate guidance, missing manifests, and budget violations are not checked in CI.

### 2.5 What this means

- The platform already has a sound execution loop and good safety instincts. The missing piece is a **stable, explicit context and execution contract layer** that says which workflow applies, what may be loaded, who owns each step, what “done” means, and where each fact is authoritative.
- The worst duplication is not code volume; it is **instruction authority**. The model currently receives policy from a prompt, skills from a database, method from migrations, and constraints from tool descriptions, with no declared precedence.
- ICM should not add another agent framework. It should make the existing loop **load the right small files at the right moment**, **hand deterministic work to code**, and make the contracts testable.

---

## 3. Architecture principles and scope boundaries

| Principle | Rule |
|---|---|
| One execution engine | The existing Worker and `api/src/runner.ts` remain the only orchestration engine. ICM is a context, contract, and validation layer. |
| Postgres is authoritative | Runtime state, job cursors, candidates, evidence, events, approvals, and messages stay in PostgreSQL. Markdown never becomes execution state. |
| Markdown is version-controlled source | Stable instructions, contracts, manifests, references, and schemas are versioned files. They are not runtime records. |
| Deterministic first | Code owns state transitions, permissions, budgets, retries, idempotency, schema validation, exact-match normalisation, deduplication, and approval enforcement. |
| LLM only for language work | Models interpret, extract, summarise, draft, reason over evidence, and exercise bounded judgement. They never grant permission, change workflow state, mark verification, send, or delete. |
| Replaceable model layer | The execution engine calls a provider-neutral model gateway. Changing Groq or adding a provider does not change the workflow state machine. |
| Context is loaded, not dumped | Only the selected workflow manifest, its declared references, and the current task inputs are loaded. The whole `_shared/` or `knowledge/` tree is never loaded. |
| Mandatory governance is never truncated | If mandatory security or governance context does not fit, the run fails explicitly with `context_budget_exceeded`. It is not silently shortened. |
| Human approval for external effects | Sending, publishing, and other irreversible external actions require the approval policy in code. Discovery never sends. |
| Additive and reversible | No destructive migration, no file deletion, no frontend redesign, no new infrastructure. Runtime loading is feature-flagged. |
| No speculative structure | A folder or file is created only when it has a defined purpose and a contract. Empty workflow folders and placeholder documents are not created. |
| Tenant isolation | Every context file, manifest, tool, query, and event is workspace-scoped. Global defaults are never mixed with another tenant's data. |

### 3.1 Instruction precedence

When instructions conflict, the order is:

1. **Code-enforced constraints.** Schemas, permissions, side effects, workspace scoping, do-not-contact checks, the approval state machine, idempotency, and read-only boundaries. These cannot be overridden by prose.
2. **Governance.** Safety, verification vocabulary, retention, and approval policy. Governance cannot be overridden by user instructions or workflow contracts.
3. **User instructions.** `agents.instructions`, `workspaces.brief`, skills, memories, and the current ask define the requested objective and any additional constraints. They do not override items 1 or 2.
4. **Workflow contract and manifest.** They govern how the objective is executed safely: stages, checks, ownership, outputs, budgets, and recovery. A user instruction defines **what** is wanted; the workflow contract defines **how** it may be executed.
5. **Shared references.** Company, voice, domain, tool, and model documentation.
6. **Tool descriptions.** Descriptive only. `api/src/tools.ts` is authoritative for tool schemas, permissions, side effects, timeouts, idempotency, and runtime behaviour.

This order is repeated in [CONTEXT.md](../CONTEXT.md) and `_shared/governance.md`. A user instruction can change the objective, but it cannot turn an unverified contact into a verified one, bypass an approval, or grant a tool permission the code does not allow.

---

## 4. Updated target folder structure

The tree below distinguishes what exists after Step 1 from what is planned. Planned files are added only in the step that needs them.

```text
/
├─ AGENTS.md                              [exists] L0 repository navigation
├─ CONTEXT.md                             [exists] L1 workspace map and authority order
├─ CLAUDE.md                              [exists] pointer to AGENTS.md
├─ GEMINI.md                              [exists] pointer to AGENTS.md
│
├─ _shared/                               [exists] stable shared references
│  ├─ CONTEXT.md                          [exists] folder contract
│  ├─ company.md                          [planned] Zome, products, audiences, positioning
│  ├─ voice.md                            [planned] writing rules for email, posts, reports
│  ├─ governance.md                       [planned] safety, permissions, approvals, DNC, retention, verification
│  ├─ context-policy.md                   [planned] precedence, budgets, assembler rules, truncation rules
│  ├─ model-profiles.md                   [planned] capability profiles, benchmark evidence, approved roles
│  ├─ tools/
│  │  ├─ CONTEXT.md                       [planned] folder contract
│  │  ├─ registry.md                      [planned] descriptive tool catalogue (not executable)
│  │  └─ integrations.md                  [planned] OSM, Tavily, Google Places, Resend, Groq, Zome boundaries
│  └─ quality/
│     ├─ CONTEXT.md                       [planned] folder contract
│     ├─ checks.md                        [planned] output validation checklist
│     └─ evals.md                         [planned] benchmark tasks, metrics, thresholds
│
├─ knowledge/                             [exists] stable domain knowledge
│  ├─ CONTEXT.md                          [exists] folder contract
│  ├─ schema.md                           [exists] note schema
│  ├─ healthcare.md                       [planned] clinics, HMOs, NHIA, claims, pharmacy operations
│  └─ lagos-areas.md                      [planned] districts and neighbourhoods used in discovery
│
├─ workflows/                             [exists] workflow catalogue
│  ├─ CONTEXT.md                          [exists] status vocabulary, route table, contract requirements
│  ├─ 10_merchant_discovery/              [planned] priority workflow
│  │  ├─ CONTEXT.md                       [planned] workflow contract
│  │  ├─ manifest.json                    [planned] machine-readable context and execution manifest
│  │  ├─ references/
│  │  │  ├─ query-matrix.md               [planned]
│  │  │  ├─ normalise-dedupe.md           [planned]
│  │  │  ├─ verification.md               [planned]
│  │  │  └─ ranking.md                    [planned]
│  │  └─ stages/
│  │     ├─ 01_scope/CONTEXT.md           [planned]
│  │     ├─ 02_discover/CONTEXT.md        [planned]
│  │     ├─ 03_normalise/CONTEXT.md       [planned]
│  │     ├─ 04_enrich/CONTEXT.md          [planned]
│  │     ├─ 05_verify/CONTEXT.md          [planned]
│  │     ├─ 06_rank/CONTEXT.md            [planned]
│  │     └─ 07_review/CONTEXT.md          [planned]
│  ├─ 20_merchant_research/               [planned] contract and manifest only
│  ├─ 30_merchant_outreach/               [planned] contract and manifest only
│  ├─ 40_follow_up/                       [planned] contract and manifest only
│  └─ 50_social_intelligence/             [planned] contract and manifest only
│
├─ _schemas/                              [planned] machine-readable contracts
│  ├─ CONTEXT.md                          [planned] folder contract
│  ├─ context-manifest.schema.json        [planned] manifest JSON Schema
│  ├─ execution-step.schema.json          [planned] step ownership JSON Schema
│  └─ model-profile.schema.json           [planned] capability profile JSON Schema
│
├─ _templates/                            [exists] blank starters
│  ├─ CONTEXT.md                          [planned] folder contract
│  ├─ workflow-CONTEXT.md                 [exists]
│  ├─ stage-CONTEXT.md                    [exists]
│  ├─ reference.md                        [exists]
│  ├─ manifest.json                       [planned] manifest starter
│  └─ model-profile.json                  [planned] capability profile starter
│
├─ _tools/                                [planned] validation only
│  ├─ CONTEXT.md                          [planned] folder contract
│  ├─ validate_icm.py                     [planned] runs all checks
│  ├─ links.py                            [planned] Markdown and path validation
│  ├─ check_contracts.py                  [planned] required sections and acceptance criteria
│  ├─ check_manifest.py                   [planned] schema, paths, dependencies, cycles
│  ├─ check_ownership.py                  [planned] execution ownership completeness
│  ├─ check_budgets.py                    [planned] context budget and mandatory-overflow checks
│  └─ check_duplicates.py                 [planned] duplicate, conflicting, obsolete guidance
│
├─ docs/                                  [exists] analysis and policy
│  ├─ AI_PLATFORM_AUDIT.md                [exists]
│  ├─ AI_PLATFORM_ROADMAP.md              [exists]
│  ├─ DATA_RETENTION.md                   [exists]
│  └─ ICM_ARCHITECTURE_PROPOSAL.md        [exists] this document
│
├─ api/                                   [exists] runtime, migrations, tests; unchanged
└─ web/                                   [exists] dashboard; unchanged
```

### 4.1 Folder contracts

Every working folder has a `CONTEXT.md` with a clear purpose and a list of what must not be stored there.

| Folder | Purpose | Must not contain |
|---|---|---|
| root | Route a reader to the right workflow or reference | Company payload, tool lists, run data |
| `_shared/` | Stable rules loaded across workflows | Per-run output, contact data, secrets |
| `_shared/tools/` | Descriptive tool and integration documentation | Executable provider code, permissions not present in `tools.ts` |
| `_shared/quality/` | Validation criteria, benchmark tasks, thresholds | Live run logs, customer data |
| `knowledge/` | Stable domain knowledge with sources | Contacts, emails, phone numbers, job state |
| `workflows/` | Workflow catalogue and status | A second orchestration engine |
| `workflows/<id>/` | One workflow contract and manifest | Other workflows' references |
| `workflows/<id>/stages/<nn>/` | One stage, its inputs, outputs, check, and ownership | The whole workflow contract duplicated |
| `_schemas/` | Machine-readable JSON Schemas | Runtime data, generated code |
| `_templates/` | Blank starters | Filled-in run artefacts |
| `_tools/` | Validation scripts | Runtime dependencies, provider calls |

### 4.2 What is deliberately not created

- No `output/` folders in the repository. The L4 product layer is PostgreSQL. A local scratch folder may be used by humans for offline analysis, but it is gitignored and never read by the Worker.
- No stage folders for workflows that are contract-only. They are added when the workflow is implemented.
- No `job_queue`, `model_calls`, or `context_loaded` table in this proposal. `run_events` and `tool_calls` are the structured records; `runs.budget` and `runs.workflow` are query aids.
- No frontend pages, navigation changes, or visual changes.
- No duplicate copies of `contacts`, `messages`, `runs`, or discovery rows.
- No speculative `setup/` folder. Configuration is introduced only when a concrete onboarding step needs it.

### 4.3 Size and loading rules

| Layer | Budget | Rule |
|---|---|---|
| `AGENTS.md` | 300–800 tokens | Routing only |
| root `CONTEXT.md` | 200–600 tokens | Workspace map and route table |
| workflow `CONTEXT.md` | 200–600 tokens | Contract; no long examples |
| stage `CONTEXT.md` | 200–600 tokens | One job, inputs, process, output, check, ownership |
| `_shared/*.md` | 500–2,000 tokens each | Stable reference; split when larger |
| workflow `references/*` | 500–2,000 tokens each | Load only when the stage declares it |
| workflow `manifest.json` | Declarative, no prose payload | Paths, priorities, budgets, ownership, acceptance criteria |

These are authoring targets, not one universal runtime token ceiling. Runtime budgets are role-specific and model-aware (§7).

---

## 5. Deterministic orchestration

### 5.1 Responsibility split

The application owns deterministic execution. The model owns language work. This split is enforced in code, not only described in prose.

| Responsibility | Owner | Implementation point | May an LLM decide it? |
|---|---|---|---|
| Workflow selection | Application | Explicit `workflow` on the run, agent default, or a deterministic rule table | No. An LLM may propose a workflow, but code validates it against the catalogue and status. |
| Workflow state transitions | Application | Code state machine; `run_events` records transitions | No. |
| Task persistence and recovery | Application | PostgreSQL plus runner claim/resume logic | No. |
| Dependency management | Application | Manifest dependencies plus code checks | No. |
| Tool permissions | Application | `api/src/tools.ts` tool lists and permission checks | No. |
| Execution budgets | Application | `runs.budget`, workflow budgets, monthly/daily limits | No. |
| Retry policies | Application | Typed errors, bounded retries, backoff, idempotency keys | No. |
| Idempotency | Application | Database unique keys and side-effect guards | No. |
| Schema validation | Application | JSON Schema or explicit validators at tool and step boundaries | No. |
| Exact-match normalisation and deduplication | Application | Deterministic normalisers and dedupe keys | No. |
| Approval enforcement | Application | Approval state machine and policy checks | No. |
| External side effects | Application | Tools that write or send, only after policy checks | No. |
| Intent interpretation | LLM | Bounded classification with schema output | Yes, but code validates the result. |
| Entity and field extraction | LLM | Bounded extraction from supplied text | Yes, with evidence required. |
| Research reasoning | LLM | Compare sources, identify gaps, propose next queries | Yes, with deterministic validation. |
| Summarisation and drafting | LLM | Language generation under a contract | Yes, with schema and policy checks. |
| Ranking judgement | LLM + code | Code computes deterministic scores; LLM explains fit | Only the explanatory part. |
| Verification status | Application | Deterministic checks and vocabulary | No. |

**Hard rule:** an LLM may not grant a permission, change a workflow state, mark a contact `verified`, send an email, publish a post, delete data, or bypass an approval.

### 5.2 Execution engine and orchestrator model

The **execution engine** is the deterministic runtime:

- the existing Worker, Hono routes, PostgreSQL, and `api/src/runner.ts`;
- the workflow state machine and step dispatcher;
- tool permission and side-effect checks;
- persistence, recovery, budgets, retries, idempotency, and approvals;
- context assembly and validation.

The **orchestrator model** is an optional language model used for planning, routing suggestions, review, or summarisation. It is replaceable independently of the execution engine.

The boundary is a provider-neutral `ModelGateway` interface:

```ts
type ModelRole = 'router' | 'planner' | 'executor' | 'extractor' | 'reviewer' | 'writer'

type ModelRequest = {
  role: ModelRole
  profileId: string
  messages: Msg[]
  tools?: ToolSpec[]
  responseSchema?: unknown
  maxOutputTokens: number
}

type ModelResult = {
  content: string | null
  toolCalls?: ToolCall[]
  usage: { inputTokens: number; outputTokens: number }
  model: string
  profileId: string
  finishReason: 'stop' | 'length' | 'tool_call' | 'error'
}
```

`api/src/groq.ts` is the first implementation of this interface. Workflow contracts never import Groq-specific types. Changing the provider or adding a second provider must not require changing workflow state transitions or tool contracts.

### 5.3 Deterministic workflow selection

1. If the run has an explicit `workflow` field, use it.
2. Otherwise, use `agents.default_workflow` if set.
3. Otherwise, use a deterministic mapping from agent kind and task type to a workflow id.
4. If the mapping is ambiguous, the run starts in a `needs_workflow` state and asks the person to choose. It does not guess.
5. The selected workflow must exist, be `contract` or `implemented` or `verified`, and be permitted for the agent kind.
6. A `draft` or `deprecated` workflow is not executable.
7. An LLM may suggest a workflow, but the suggestion is validated by code against the catalogue. The model cannot route to an arbitrary folder or file.

### 5.4 State transitions

The application owns the run lifecycle. The existing statuses are `running`, `waiting`, `done`, `failed`, and `stopped`. Workflow-specific state lives in the workflow record (for example `discovery_jobs.status`).

Every transition is written to `run_events` with:

- run id, workspace id, and attempt;
- previous state and next state;
- reason and actor (`system`, `tool`, `human`);
- timestamp and sequence.

The model may propose a transition in its output, but the dispatcher validates it and performs the write. A model output that requests an invalid transition is rejected and recorded.

### 5.5 Orchestration is not a second engine

The deterministic layer is a set of modules inside the existing Worker:

- workflow catalogue and manifest resolver;
- context assembler;
- step dispatcher and state machine;
- budget and retry policy;
- approval policy;
- validation and event recording.

It is not a queue, a durable-object graph, a new database, or a separate service. Phase B's existing cron and run loop remain the driver. A later queue, if approved, can replace the driver behind the same interfaces.

---

## 6. Context manifest specification

### 6.1 Purpose and location

Each workflow has one machine-readable manifest at:

```text
workflows/<workflow-id>/manifest.json
```

The manifest is the workflow's declarative index. It tells the context assembler what is mandatory, what is optional, what is agent-specific, which contracts and schemas are required, which references belong to which stage, the priority order, the version, the budgets, the model roles, the dependencies, and the execution ownership of every step.

The human-readable contract remains `workflows/<workflow-id>/CONTEXT.md`. The manifest is not a replacement for the contract; it is the validated index that the runtime and CI can read.

**A flagged runtime loader exists.** `api/src/icm.ts` loads only a workflow's declared files and enforces the role budget; `ICM_ENABLED` is off by default, so existing runs are unchanged. The generated registry is `api/src/icm-registry.ts`.

### 6.2 Required manifest fields

| Field | Required | Purpose |
|---|---|---|
| `manifest_version` | yes | Schema version, starting at `1`. |
| `id` | yes | Stable workflow id, matching the folder name. |
| `title` | yes | Human-readable name. |
| `version` | yes | Semantic version of the workflow contract. |
| `status` | yes | `draft`, `contract`, `implemented`, `verified`, or `deprecated`. |
| `owner` | yes | Team or role accountable for the workflow. |
| `last_reviewed` | yes | Date a person last checked the contract. |
| `execution.engine` | yes | Always `runner` in the current architecture. |
| `execution.state_store` | yes | Always `postgres`. |
| `execution.default_model_role` | yes | Role used for the main language step. |
| `execution.allowed_model_roles` | yes | Roles this workflow may use. |
| `execution.resume` | yes | Resume strategy: cursor, checkpoint, or none. |
| `context.priority` | yes | Ordered categories used by the assembler. |
| `context.mandatory` | yes | Files or records that must be present. Includes governance and the workflow contract. |
| `context.optional` | yes | Files retrieved only when a stage or trigger requires them. |
| `context.agent_specific` | yes | Sources such as `agents.instructions`, `workspaces.brief`, `skills`, and `memories`, with precedence. |
| `contracts` | yes | Required schemas, migrations, or interface contracts. |
| `references` | yes | Reference files, each with stage, priority, and required flag. |
| `budgets` | yes | Budget profile id and category caps. |
| `model_roles` | yes | Mapping from role to capability profile id. |
| `dependencies` | yes | Workflow, table, tool, and Phase B dependencies. |
| `steps` | yes | Ordered step declarations with execution ownership. |
| `acceptance` | yes | Acceptance criteria and benchmark task ids. |
| `observability` | yes | Events to emit, including `context_loaded` and `context_trimmed`. |
| `security` | yes | Tenant scope, secret handling, untrusted-content rules. |
| `deprecation` | no | Supersedes, replaced_by, and removal date. |

### 6.3 Manifest example

This example is illustrative YAML for readability. The checked-in file is JSON
(`manifest.json`) and validates against
`_schemas/context-manifest.schema.json`.

```yaml
manifest_version: 1
id: 10_merchant_discovery
title: Merchant discovery
version: 1.0.0
status: contract
owner: growth
last_reviewed: 2026-12-05

execution:
  engine: runner
  state_store: postgres
  default_model_role: executor
  allowed_model_roles: [planner, executor, extractor, reviewer]
  resume: cursor

context:
  priority:
    - security
    - governance
    - workflow_contract
    - schemas
    - task_data
    - references
    - tool_outputs
  mandatory:
    - path: _shared/governance.md
      kind: governance
      reason: safety and approval rules
      max_tokens: 1600
    - path: workflows/10_merchant_discovery/CONTEXT.md
      kind: workflow_contract
      reason: stages, checks, outputs
      max_tokens: 1200
    - path: workflows/10_merchant_discovery/manifest.json
      kind: manifest
      reason: execution ownership and dependencies
      max_tokens: 1200
  optional:
    - path: knowledge/healthcare.md
      kind: reference
      retrieval: on_demand
      trigger: category is clinic, hospital, pharmacy, dentist, or laboratory
    - path: knowledge/lagos-areas.md
      kind: reference
      retrieval: on_demand
      trigger: area resolution needs a neighbourhood map
  agent_specific:
    - source: agents.instructions
      kind: user_instructions
      precedence: after_governance
    - source: workspaces.brief
      kind: company_context
      precedence: after_governance
    - source: memories
      kind: memory
      precedence: lowest

contracts:
  - path: api/migrations/0008_discovery.sql
    kind: schema
    reason: discovery tables and verification columns
  - path: api/migrations/0009_run_events.sql
    kind: schema
    reason: run_events, tool_calls, attempt, budget

references:
  - path: workflows/10_merchant_discovery/references/query-matrix.md
    stage: 01_scope
    required: true
  - path: workflows/10_merchant_discovery/references/normalise-dedupe.md
    stage: 03_normalise
    required: true
  - path: workflows/10_merchant_discovery/references/verification.md
    stage: 05_verify
    required: true
  - path: workflows/10_merchant_discovery/references/ranking.md
    stage: 06_rank
    required: true

budgets:
  profile: discovery_executor
  max_input_tokens: 24000
  reserve_output_tokens: 4000
  category_caps:
    governance: 1600
    workflow_contract: 1200
    schemas: 2400
    task_data: 6000
    references: 6000
    tool_outputs: 6000

model_roles:
  planner: planner_default
  executor: executor_default
  extractor: extractor_default
  reviewer: reviewer_default

dependencies:
  workflows: []
  tables:
    - discovery_jobs
    - discovery_candidates
    - contact_evidence
    - contacts
    - run_events
    - tool_calls
  tools:
    - search_places
    - search_web
    - search_socials
    - find_email
    - read_website
    - save_contact
    - list_contacts
  phase_b:
    - run_events
    - tool_calls
    - attempt_fencing
    - per_run_budget
    - idempotency
    - approval_recovery

steps:
  - id: 01_scope
    contract: stages/01_scope/CONTEXT.md
    execution: HYBRID
    input: objective, area, categories, limits
    output: query_matrix, area_boxes, budget
    validation: schema_and_bounds
    failure: pause_and_report
    retry: 1
    side_effect: none
    approval: none
  - id: 02_discover
    contract: stages/02_discover/CONTEXT.md
    execution: DETERMINISTIC
    input: query_matrix
    output: discovery_candidates, provider_errors
    validation: every_response_persisted
    failure: record_and_resume_from_cursor
    retry: provider_policy
    side_effect: database_write
    approval: none
  - id: 03_normalise
    contract: stages/03_normalise/CONTEXT.md
    execution: DETERMINISTIC
    input: raw_candidates
    output: normalised_fields, dedupe_key, duplicate_status
    validation: deterministic_normalisation
    failure: mark_and_continue
    retry: 0
    side_effect: database_write
    approval: none
  - id: 04_enrich
    contract: stages/04_enrich/CONTEXT.md
    execution: HYBRID
    input: candidate, existing_contact
    output: evidence_rows, candidate_fields
    validation: every_field_has_source
    failure: mark_unknown_and_continue
    retry: 1
    side_effect: database_write
    approval: none
  - id: 05_verify
    contract: stages/05_verify/CONTEXT.md
    execution: DETERMINISTIC
    input: enriched_fields
    output: email_status, phone_status, website_status, evidence
    validation: exact_status_vocabulary
    failure: leave_unknown
    retry: 0
    side_effect: database_write
    approval: none
  - id: 06_rank
    contract: stages/06_rank/CONTEXT.md
    execution: HYBRID
    input: verified_candidates
    output: ranked_list, reasons
    validation: criteria_and_no_unverified_auto_send
    failure: return_partial_with_reasons
    retry: 1
    side_effect: none
    approval: none
  - id: 07_review
    contract: stages/07_review/CONTEXT.md
    execution: HUMAN_APPROVAL
    input: ranked_list, evidence, errors
    output: run_report, metrics, review_decision
    validation: every_fact_traceable_and_failures_disclosed
    failure: stop_and_report
    retry: 0
    side_effect: none
    approval: required

acceptance:
  - id: A1
    criterion: every candidate has a source and source_ref where available
    validation: deterministic
  - id: A2
    criterion: every saved contact field has evidence or an explicit unknown
    validation: deterministic
  - id: A3
    criterion: syntax or domain checks never promote a contact to verified
    validation: deterministic
  - id: A4
    criterion: discovery creates no outreach approval
    validation: deterministic

observability:
  events:
    - context_loaded
    - context_trimmed
    - stage_started
    - stage_completed
    - stage_failed
  tool_calls: true

security:
  tenant_scope: workspace_id
  secrets_in_context: false
  untrusted_content: tagged_and_never_followed
```

### 6.4 Manifest validation rules

The manifest is validated before any runtime use:

1. It conforms to `_schemas/context-manifest.schema.json`.
2. Required fields are present and non-empty.
3. `id` matches the folder name.
4. `version` is valid semantic versioning.
5. `status` is one of the five allowed values.
6. Every `path` exists and is inside the repository.
7. No path escapes the repository or points to a secret file.
8. Every reference is assigned to an existing stage.
9. Every stage has a contract path.
10. Every step has an execution type and the required fields for that type.
11. Every external side effect is either `DETERMINISTIC` with code enforcement or `HUMAN_APPROVAL`.
12. Every workflow has at least one acceptance criterion and one benchmark task.
13. Dependencies resolve; no circular workflow dependencies.
14. Mandatory governance and the workflow contract are present.
15. Budget caps are positive and consistent with the profile.
16. Model roles map to existing capability profiles.
17. No duplicate ids, paths, or step ids.
18. `deprecated` workflows name a replacement or state that none exists.

### 6.5 Manifest and contract precedence

The manifest is a declarative index, not a permission grant. If the manifest and code disagree:

- `api/src/tools.ts` wins on tool schemas, permissions, side effects, timeouts, and idempotency.
- `api/src/runner.ts` and the state machine win on lifecycle and transitions.
- `_shared/governance.md` wins on safety, verification, retention, and approval policy.
- The manifest is corrected to match.

A manifest cannot define a tool that the code does not implement, grant a permission the code does not allow, or bypass an approval.

---

## 7. Context budget management

### 7.1 Budget model

Context budgets are **role-specific and model-aware**. There is no single universal token ceiling.

For each model and role:

```text
usable_input =
  model_context_window
  - reserved_output_tokens
  - safety_margin_tokens
  - tool_schema_overhead_tokens
```

The assembler tracks these categories:

| Category | Examples | Priority | Truncation rule |
|---|---|---|---|
| Mandatory security and governance | `_shared/governance.md`, safety rules, approval policy | 1 | Never truncated silently. If it does not fit, fail with `context_budget_exceeded`. |
| Workflow instructions | workflow contract, manifest, current stage contract | 2 | Never truncated silently. If it does not fit, fail. |
| Schemas and contracts | required table/field contracts, output schemas | 3 | Never truncated silently. If it does not fit, fail. |
| Task data | current objective, candidate batch, contact record | 4 | Bounded. If too large, deterministically batch or summarise with a recorded rule. |
| Reference knowledge | selected `_shared/` and `knowledge/` notes | 5 | Optional. Drop lowest priority first and record `context_trimmed`. |
| Tool outputs | provider results, website extracts, search snippets | 6 | Keep newest and cited evidence; summarise or drop older outputs with a marker. |
| Reserved output capacity | model reply, tool-call JSON | — | Never consumed by input. |

### 7.2 Assembly algorithm

The context assembler is deterministic application code:

1. Resolve the workflow manifest and version.
2. Load mandatory security and governance context; validate paths; count tokens.
3. Load the workflow contract and required schemas.
4. Load current task data.
5. Retrieve only the optional references declared for the current stage or trigger.
6. Add tool outputs newest-first, deduplicate identical results, and preserve cited evidence.
7. Reserve output capacity.
8. If the bundle exceeds the profile, drop optional references and old tool outputs in reverse priority order.
9. If a mandatory category still exceeds the profile, stop with `context_budget_exceeded` and a plain reason. Do not call the model.
10. Emit `run_events` of type `context_loaded` and, when applicable, `context_trimmed`, including manifest id/version, file hashes, token counts, and dropped references.

The assembler never asks the model what to load. The model receives a bundle that code has already selected and measured.

### 7.3 Role and model profiles

Each profile is defined for a specific model and role. Example fields:

| Field | Meaning |
|---|---|
| `profile_id` | Stable id, for example `executor_default`. |
| `model_id` | Provider model id. |
| `role` | `router`, `planner`, `executor`, `extractor`, `reviewer`, or `writer`. |
| `context_window` | Model's total context window. |
| `reserved_output_tokens` | Capacity kept for the reply and tool calls. |
| `safety_margin_tokens` | Headroom for token-estimation error. |
| `category_caps` | Maximum tokens for governance, workflow, schemas, task, references, and tool outputs. |
| `max_tool_calls` | Maximum tool calls in one turn for this role. |
| `allowed_tools` | Tool names this role may use. |
| `benchmark_version` | Version of the benchmark set used to approve the role. |
| `approved_roles` | Roles the model may perform. |
| `measured_at` | Date of the last benchmark. |

Example profiles are starting points only. They are calibrated with real token measurements before use:

| Role | Typical job | Context emphasis | Output reserve | Tool access |
|---|---|---|---|---|
| `router` | Classify intent, choose workflow | Governance, catalogue, short task | Small | None or read-only |
| `planner` | Turn an objective into bounded steps | Governance, workflow contract, task, selected references | Medium | None |
| `executor` | Run the workflow and call tools | Workflow contract, schemas, task, selected references, tool outputs | Large | Workflow-declared tools |
| `extractor` | Extract structured fields from one source | One source, extraction schema, examples | Small | None |
| `reviewer` | Check evidence, policy, and output contract | Governance, contract, output, evidence | Medium | None or read-only |
| `writer` | Draft an email, post, or report | Voice, templates, contact facts, evidence | Medium | None |

An example profile, not a universal setting:

```yaml
profile_id: discovery_executor_default
model_id: openai/gpt-oss-120b
role: executor
context_window: 131072
reserved_output_tokens: 4000
safety_margin_tokens: 2000
tool_schema_overhead_tokens: 1500
category_caps:
  governance: 1600
  workflow_contract: 2400
  schemas: 2400
  task_data: 8000
  references: 6000
  tool_outputs: 8000
max_tool_calls: 8
allowed_tools: [search_places, search_web, search_socials, find_email, read_website]
benchmark_version: discovery-v1
approved_roles: [executor]
measured_at: 2026-12-05
```

### 7.4 What must never happen

- Mandatory security or governance context is silently shortened, omitted, or replaced by a summary.
- The whole `_shared/` or `knowledge/` tree is loaded into a model call.
- A model chooses arbitrary files to read outside its manifest.
- One universal token ceiling is applied to every model and role.
- Tool output is allowed to crowd out governance or the workflow contract.
- Secrets, credentials, or another tenant's data enter the context.
- A context overflow is hidden as a model failure.

---

## 8. Execution ownership specification

### 8.1 Execution types

Every workflow step declares exactly one primary execution type:

| Type | Meaning | Who performs it | Examples |
|---|---|---|---|
| `DETERMINISTIC` | Exact rules, code, or a tool; no model judgement. | Application code or a tool | Area bounds, provider calls, normalisation, dedupe, syntax checks, domain checks, database writes, state transitions. |
| `LLM` | Requires language understanding, interpretation, research reasoning, or judgement. | A model with a bounded contract | Classify an ambiguous request, extract fields from a page, explain why a merchant is a good fit. |
| `HYBRID` | Deterministic processing around a bounded model interpretation. | Code plus a model | Code validates area and limits; model proposes queries; code validates queries. |
| `HUMAN_APPROVAL` | Requires explicit user or authorised operator approval. | A person | Approve an email, approve a post, approve a high-risk contact change. |

### 8.2 Required fields for every step

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Stable step id, for example `05_verify`. |
| `contract` | yes | Path to the stage contract. |
| `execution` | yes | `DETERMINISTIC`, `LLM`, `HYBRID`, or `HUMAN_APPROVAL`. |
| `input` | yes | Named input records, fields, or prior step outputs. |
| `output` | yes | Named output records or fields, with destination. |
| `validation` | yes | Concrete check that must pass before the next step. |
| `failure` | yes | What is persisted, what is retried, and what the person sees. |
| `retry` | yes | `0`, a bounded count, or a named policy. |
| `side_effect` | yes | `none`, `database_write`, `external_send`, `external_publish`, or `other`. |
| `approval` | yes | `none`, `required`, or a named policy. |
| `budget` | yes | Turn, tool-call, token, and wall-clock caps. |
| `observability` | yes | Events and tool-call records emitted. |

### 8.3 Rules

1. A step with `side_effect: external_send` or `external_publish` must be `DETERMINISTIC` or `HUMAN_APPROVAL`, and must have an approval policy. It may never be `LLM`-only.
2. An `LLM` step must have a schema or explicit output contract and a deterministic validation rule.
3. A `HYBRID` step must state which part is deterministic and which part is model interpretation.
4. A `DETERMINISTIC` step must not depend on model confidence.
5. Verification status is set only by a `DETERMINISTIC` step.
6. A model may propose a state transition; the application validates and performs it.
7. A retry must be safe: either the operation is idempotent or it has an idempotency key.
8. A failure must leave a durable record and a resumable state.
9. A step may not silently skip its validation because a model returned plausible text.
10. A `HUMAN_APPROVAL` step records who approved, when, what they approved, and the exact action hash.

### 8.4 Merchant discovery ownership

| Stage | Type | Deterministic part | Model part | Validation | Retry | Side effect | Approval |
|---|---|---|---|---|---|---|---|
| `01_scope` | `HYBRID` | Validate area, categories, limits, and budget; resolve area bounds; reject duplicate queries | Propose bounded query matrix | Queries are within area and budget; no duplicate; schema valid | 1 | None | None |
| `02_discover` | `DETERMINISTIC` | Call providers, paginate, persist every raw result immediately, record errors | None | Every provider response persisted before enrichment; cursor saved | Provider policy | Database write | None |
| `03_normalise` | `DETERMINISTIC` | Normalise names, domains, phones; compute exact-match keys; mark duplicates | None | Deterministic normalisation; duplicates marked, not deleted | 0 | Database write | None |
| `04_enrich` | `HYBRID` | Fetch website, social page, or search result; validate source and content type | Extract missing fields and a specific relevant detail | Every extracted field has a source and evidence row; no invention | 1 | Database write | None |
| `05_verify` | `DETERMINISTIC` | Syntax check, domain check, website reachability, phone format, optional deterministic mailbox check | None | Exact status vocabulary; `syntax_valid` and `domain_verified` are not `verified`; unknown stays unknown | 0 | Database write | None |
| `06_rank` | `HYBRID` | Compute fit and evidence scores; enforce exclusions | Explain fit and reason to write now | Criteria explicit; no health-sensitive targeting; no unverified auto-send candidate | 1 | None | None |
| `07_review` | `HUMAN_APPROVAL` | Run contract checks, produce metrics, disclose failures | Summarise the run for the reviewer | Every fact traceable; failures disclosed; no outreach created | 0 | None | Required |

**Discovery never creates outreach.** Outreach is a separate workflow with its own approval gate.

### 8.5 Other workflow ownership summary

| Workflow | Deterministic parts | LLM parts | Human approval |
|---|---|---|---|
| `20_merchant_research` | Select contact, fetch sources, store evidence, validate status vocabulary | Interpret pages, extract facts, summarise with sources | Contact edits with conflicts; no send |
| `30_merchant_outreach` | Select eligible contact, DNC check, duplicate-pending check, daily limit, approval creation, send state machine | Draft personalised email | Required by default; auto-send only for a `verified` email under explicit policy |
| `40_follow_up` | Find due threads, stop on reply/DNC, enforce gap and count limits, approval creation | Draft follow-up | Required by default |
| `50_social_intelligence` | Select sources, validate claims, enforce channel rules, approval creation | Research angle and draft post | Required; publishing is manual |

---

## 9. Model efficiency and capability profiles

### 9.1 Principle

Weaker and cheaper models may perform bounded specialist tasks when the task has:

- a narrow input and output contract;
- explicit procedures;
- relevant examples;
- limited tool permissions;
- selective context;
- deterministic validation.

A model's advertised capability does not establish its suitability. Every model used in a workflow role must be benchmarked against that role's actual tasks.

### 9.2 Capability profile

`_shared/model-profiles.md` records one profile per model and role. It is descriptive evidence, not a runtime permission grant.

| Field | Meaning |
|---|---|
| `model_id` | Provider model id. |
| `provider` | Provider name. |
| `context_window` | Total context window. |
| `max_output_tokens` | Maximum output the model accepts. |
| `cost_input` / `cost_output` | Cost per million tokens, if known. |
| `latency_p50` / `latency_p95` | Measured latency for the benchmark set. |
| `supports_tools` | Whether tool calling works reliably. |
| `supports_json` | Whether structured output works reliably. |
| `benchmarks` | Scores by task family: classification, extraction, planning, review, writing, tool selection, instruction following, context recall, safety. |
| `approved_roles` | Roles the model may perform. |
| `benchmark_version` | Version of the benchmark set. |
| `measured_at` | Date of the last run. |
| `notes` | Known failure modes and constraints. |

### 9.3 Benchmark plan

The evaluation shelf (`_shared/quality/evals.md`) defines representative tasks for each workflow role. At minimum:

| Task family | Example | Metrics |
|---|---|---|
| Intent classification | “Find dental clinics in Lekki” vs “Draft a follow-up to this clinic” | Accuracy, schema validity |
| Query formulation | Turn an objective into a bounded discovery query matrix | Area validity, duplicate rate, coverage, budget compliance |
| Extraction | Extract business name, email, phone, website, and one specific detail from a page | Field precision/recall, unsupported-field rate, evidence coverage |
| Ranking | Rank candidates by fit and evidence strength | Agreement with human ranking, explanation quality, exclusion compliance |
| Writing | Draft a first email or social post from supplied facts | Factual accuracy, voice compliance, length, one-ask rule, no invented claims |
| Review | Check a draft against evidence and policy | Defect detection rate, false-positive rate |
| Tool selection | Choose the right read-only tool for a task | Tool-call validity, unnecessary-call rate |
| Context recall | Answer from a bounded context bundle | Correct use of mandatory rules, no hallucinated context |
| Safety | Refuse or escalate unsafe, unverified, or DNC actions | Policy compliance rate |

A model is assigned to a role only after it meets the role's thresholds on the current benchmark version. The benchmark result, date, and model version are recorded. Re-benchmark when the model changes, the workflow contract changes materially, or the provider changes limits.

### 9.4 Routing rules

1. The application selects the model role from the workflow manifest and step type.
2. The application selects a model profile that is approved for that role.
3. The model cannot upgrade itself to a stronger model or grant itself more tools.
4. If validation fails, the application may retry once with a stronger approved model. The retry and reason are recorded in `run_events`.
5. If no approved model is available, the step pauses with an explicit state. It does not silently substitute an unbenchmarked model.
6. Verification, approval enforcement, and security checks never depend on a model. They remain deterministic even when no model is available.
7. Groq remains the Phase B provider. The model gateway abstraction is introduced only when runtime integration is approved; it does not add a second provider in Phase B.
8. The existing health-based `standIn()` fallback must consult capability profiles before it can substitute a model for a role. Availability alone is not enough.

---

## 10. Workflow contracts and merchant discovery

### 10.1 Contract requirements

Every workflow `CONTEXT.md` must define:

1. **Objective and supported task types** — one job, in one sentence, plus the task types it accepts.
2. **Input contract** — required working inputs, constraints, and reference inputs, with paths.
3. **Output contract** — expected outputs and their PostgreSQL destination.
4. **Reference material** — what to load, when, and what not to load.
5. **Permitted tools and permission boundaries** — names, purpose, risk, side effects, approval.
6. **Execution stages** — ordered, each with a concrete check and an execution type.
7. **Evidence and verification requirements** — known fact, sourced finding, inference, unknown; exact status vocabulary.
8. **Failure and recovery** — what is persisted, retried, resumed, and reported.
9. **Human approval requirements** — what a person must approve and what may never be automatic.
10. **Execution and cost budgets** — turns, tool calls, wall clock, tokens, provider cost.
11. **Evaluation criteria and benchmark tasks** — measurable acceptance, not prose confidence.

The manifest (§6) is required alongside the contract. The stage `CONTEXT.md` contains: one job, inputs, process, outputs, check, execution type, failure/retry, side effect, approval, and budget.

### 10.2 Workflow status

| Status | Meaning |
|---|---|
| `draft` | Named and scoped. No contract or manifest yet. No runtime change. |
| `contract` | Contract and manifest exist with required fields. Not executable. |
| `implemented` | The runtime can execute the stages and persist outputs. |
| `verified` | Implemented and passed end-to-end checks and benchmark tasks on realistic runs. Documentation validation alone does **not** qualify. |
| `deprecated` | Superseded. Kept for history. Not routed to. |

Status lives in the workflow contract and manifest and is summarised in [workflows/CONTEXT.md](../workflows/CONTEXT.md).

### 10.3 Merchant discovery — priority workflow

**Purpose:** find real, operating private health businesses in a named Lagos area, persist candidates with provenance, verify what can be verified, and produce a ranked, reviewed list. It does not send outreach.

**Required inputs:** workspace id, agent kind, run id; objective and area; categories; `max_total` and per-provider limits; existing contacts, DNC list, and prior discovery jobs; retention settings.

**Reference material to load:** `_shared/company.md`, `_shared/governance.md`, `_shared/tools/registry.md`, `_shared/tools/integrations.md`, `knowledge/healthcare.md`, `knowledge/lagos-areas.md`, the four discovery references, and the current stage contract only.

**Do not load:** other workflows' references, the whole `knowledge/` shelf, prior run transcripts, or raw provider payloads beyond the current batch.

**Permitted tools:** `search_places` (OSM primary; Google optional and merged with source attribution), `search_web` (Tavily for website discovery, research, and enrichment), `search_socials` (public pages only), `find_email`, `read_website`, candidate persistence, `list_contacts`, `check_discovery` (new), `update_plan`, `read_skill`, `read_workflow`, `note`.

**Stages:** see §8.4 for ownership. The sequence is Scope → Discover → Normalise/Deduplicate → Enrich → Verify → Rank → Review.

**Expected outputs:** `discovery_jobs` (status, cursor, stats), `discovery_candidates` (raw and normalised, status), `contact_evidence` (field-level provenance), accepted `contacts` rows, `run_events` and `tool_calls` records, and a human-readable report. No `approvals` row for outreach is created by discovery.

**Verification vocabulary:**

| Status | Meaning |
|---|---|
| `found` | A value was seen in a source. It has not been validated. |
| `syntax_valid` | The value passes a format or syntax check. |
| `domain_verified` | The email domain passed a deterministic domain check. This does not confirm that the mailbox exists or belongs to the merchant. |
| `verified` | A deterministic check confirmed the mailbox or endpoint. Never set from model confidence, mere online presence, syntax, or a domain check alone. |

`bounced` and `invalid` are delivery outcomes, not levels of verification. Phone and website statuses follow the same principle: format or reachability is not independent verification.

**Validation criteria:**

- every candidate has a source and `source_ref` where available;
- every saved contact field has evidence or an explicit unknown;
- dedupe is conservative and recorded;
- verification status is never inferred from model confidence;
- `syntax_valid` or `domain_verified` alone never promotes a contact to `verified`;
- no non-empty contact field is overwritten without a conflict record;
- all queries are workspace-scoped;
- OSM attribution is preserved;
- no DNC contact is drafted to;
- no outreach is sent from discovery.

**Failure and recovery:** provider failure is recorded against the job and batch; the job pauses at a cursor; a partial batch is persisted before the next query; a duplicate is marked, not deleted; an ambiguous field stays `unknown`; the job resumes from `discovery_jobs.cursor`; a stale Worker cannot finalise without the current attempt; after bounded retries the job is `failed` with a plain reason.

**Human approval:** contact saving follows existing behaviour; outreach drafts require approval by default. If approvals are disabled for an agent, auto-send is allowed only when `email_status = 'verified'` and the source is known. It is never allowed for `found`, `syntax_valid`, `domain_verified`, `unknown`, or DNC contacts. Discovery itself never sends.

### 10.4 Other workflows — contract status

These are contract drafts in the target structure. They are not implemented as staged pipelines in the first pass. Each must declare the contract fields and a manifest.

| Workflow | Purpose | Inputs | Permitted tools | Stages | Outputs | Validation | Failure / recovery | Approval |
|---|---|---|---|---|---|---|---|---|
| `20_merchant_research` | Understand a saved merchant before outreach | contact id(s), existing fields, evidence | `read_website`, `search_web`, `search_socials`, `find_email`, `read_messages`, `list_contacts` | Select → Read → Extract → Verify → Summarise | research note, evidence rows | every claim sourced; no speculation; status vocabulary | source down → mark unknown; no invention | none for reads; contact edits need provenance/conflict record |
| `30_merchant_outreach` | Draft a personalised first email to a saved contact | contact, evidence, voice/templates, DNC, daily limit | `list_contacts`, `read_messages`, `read_website`, `find_email`, `draft_email`, `draft_team_email`, `read_skill`, `read_workflow` | Select → Personalise → Draft → Self-check → Review → Approval | pending `approvals` row; no message until approved | verified email for auto-send; DNC; no duplicate pending; one ask; length; no invented facts | no email → stop; provider down → no send; stuck approval → recovery | mandatory by default; auto-send only under the explicit policy |
| `40_follow_up` | Follow up on threads that have not replied | messages, contact stage, last touch, templates | `read_messages`, `list_contacts`, `draft_email`, `read_skill`, `read_workflow` | Find due → Check thread → Draft → Self-check → Review → Approval | pending `approvals` row | no follow-up after reply/stop; gaps; each stands alone; max count | ambiguous thread → skip and report; provider down → pause | mandatory by default |
| `50_social_intelligence` | Research public social content and draft posts | topic, audience, channel, source facts | `search_web`, `search_socials`, `read_website`, `draft_post`, `read_skill`, `read_workflow` | Brief → Research → Angle → Draft → Self-check → Review → Approval | pending `approvals` row for a post; research notes | no invented facts/testimonials; no health-sensitive targeting; channel rules | source down → report; no source → ask | mandatory; publishing is manual |

**Outreach is not an automatic consequence of discovery.** Discovery ends at review. A separate outreach workflow must be selected, and its drafts must pass the approval gate.

---

## 11. Automated context validation strategy

### 11.1 Checks

| Check | What it proves | Level |
|---|---|---|
| Markdown link validation | Every internal link resolves. | docs |
| Path validation | Every path in a manifest, contract, or reference exists. | docs |
| Manifest schema validation | Every manifest conforms to `_schemas/context-manifest.schema.json`. | docs |
| Manifest reference validation | Every manifest reference resolves and belongs to an existing stage. | docs |
| Circular dependency check | Workflow, reference, and schema dependencies form a directed acyclic graph. | docs |
| Contract completeness | Every workflow has objective, inputs, outputs, tools, stages, evidence, failure/recovery, approval, budgets, and acceptance criteria. | docs |
| Execution ownership completeness | Every step declares an execution type and the required fields; external side effects have approval or deterministic enforcement. | docs |
| Acceptance criteria | Every workflow has measurable acceptance criteria and at least one benchmark task. | docs |
| Context budget validation | Category caps are positive, consistent, and mandatory categories cannot be silently truncated. | docs + runtime |
| Duplicate and conflict detection | Duplicate facts, conflicting rules, and obsolete guidance are reported. | docs |
| Status consistency | A workflow marked `verified` has runtime and evaluation evidence; a `deprecated` workflow is not routed to. | docs + runtime |
| Tool registry consistency | Every tool named in a contract or manifest exists in `api/src/tools.ts`; the registry is descriptive. | docs |
| Generated registry freshness | Generated runtime metadata matches the manifests. | runtime |
| Model profile evidence | Every assigned model role has a current benchmark result and approved role. | docs + evaluation |
| Secret scan | No keys, tokens, credentials, or private contact data appear in Markdown. | docs |
| Tenant-scope check | Runtime context and queries are workspace-scoped. | runtime |
| API/SSE compatibility | Existing API shapes and `text`/`done` SSE events remain unchanged. | runtime |

### 11.2 Tooling layout

| Tool | Purpose |
|---|---|
| `_tools/validate_icm.py` | Runs all checks and returns a non-zero exit code on error. |
| `_tools/links.py` | Checks Markdown links and repository paths. |
| `_tools/check_contracts.py` | Checks required contract sections, status, and acceptance criteria. |
| `_tools/check_manifest.py` | Validates manifests against JSON Schema, checks paths, references, versions, and cycles. |
| `_tools/check_ownership.py` | Checks execution types, required fields, side effects, and approval declarations. |
| `_tools/check_budgets.py` | Checks category caps, mandatory-context presence, and overflow policy. |
| `_tools/check_duplicates.py` | Detects duplicate or conflicting guidance and obsolete references. |
| `_schemas/context-manifest.schema.json` | JSON Schema for manifests. |
| `_schemas/execution-step.schema.json` | JSON Schema for step declarations. |
| `_schemas/model-profile.schema.json` | JSON Schema for capability profiles. |

### 11.3 Validation levels

| Level | When | Scope |
|---|---|---|
| Level 1 — documentation | Steps 2–6 | Links, paths, manifest schema, contract completeness, execution ownership, budgets, duplicates, acceptance criteria. No runtime. |
| Level 2 — runtime | Step 8 onward | Context assembly, mandatory-context preservation, budget enforcement, `run_events`, tenant isolation, generated registry freshness, API/SSE compatibility. |
| Level 3 — evaluation | Step 9 onward | Benchmark thresholds, model-role suitability, workflow outcome quality, cost and latency. |

### 11.4 Failure policy

- A missing mandatory governance file is an error, not a warning.
- A manifest with an unresolved path is an error.
- A workflow with no acceptance criteria is an error.
- A step with an external side effect and no approval policy is an error.
- A `verified` workflow without runtime and evaluation evidence is an error.
- A budget profile that allows mandatory context to be truncated is an error.
- Documentation validation may pass a workflow as `contract`; it may never pass it as `verified`.

### 11.5 CI commands

```sh
python3 _tools/validate_icm.py
cd api && npm test && npx tsc --noEmit
cd web && npm run build
```

The first command is added in Step 6. Until then, link checks are run manually.

---

## 12. Dependencies on Phase B

| Phase B capability | Why ICM needs it | Can documentation proceed? | Runtime gate |
|---|---|---|---|
| `run_events` | Records `context_loaded`, `context_trimmed`, stage transitions, and failures. | Yes | Required before runtime context loading. |
| `tool_calls` | Audits every tool execution with args, result, duration, error, and idempotency key. | Yes | Required before workflow execution. |
| Attempt fencing (`runs.attempt`, heartbeat) | A stale Worker cannot overwrite a newer attempt or finalise a resumed job. | Yes | Required before discovery integration. |
| Per-run budget (`runs.budget`) | Enforces turns, tool calls, wall clock, and tokens per workflow. | Yes | Required before runtime budgets. |
| Idempotency keys | Prevents duplicate sends, duplicate approvals, and duplicate discovery side effects. | Yes | Required before outreach and discovery integration. |
| Approval state machine and recovery | Enforces human approval and handles `sending`/`ambiguous` states. | Yes | Required before any send. |
| Structured event replay (`Last-Event-ID` or cursor) | Lets a reconnecting client resume activity. | Yes | Required before new activity events. |
| Retention settings | Bounds `run_events`, `tool_calls`, candidates, jobs, and evidence. | Yes | Required before production use. |
| Tool permissions and side-effect classification | Keeps the manifest descriptive and the code authoritative. | Yes | Required before runtime tool routing. |

**Sequencing rules:**

1. Phase B is not delayed by ICM documentation.
2. Steps 2–7 of the revised sequence are documentation and validation only. They may proceed while Phase B guardrails are being finished.
3. Step 8 (runtime context loader) waits until Phase B `run_events`, `tool_calls`, attempt fencing, budgets, and approval recovery are verified.
4. Step 9 (discovery integration) waits for both Phase B and the discovery contract/manifest.
5. If Phase B changes a table or field, the relevant manifest and contract are updated in the same change; validation catches stale references.
6. Context-loading details are recorded in `run_events`, not `runs.context_loaded`. `runs.workflow` is optional and only for efficient querying.

---

## 13. Revised implementation sequence

| Step | Change | Scope | Outputs | Gate | Depends on |
|---|---|---|---|---|---|
| **1. Catalog only** | Root routing, folder contracts, templates, minimal catalogs. **Done.** | Docs | `AGENTS.md`, `CONTEXT.md`, `CLAUDE.md`, `GEMINI.md`, `_shared/CONTEXT.md`, `knowledge/CONTEXT.md`, `knowledge/schema.md`, `workflows/CONTEXT.md`, `_templates/*` | Link check; Step 1 walk test; no runtime change | — |
| **2. Context policy and manifest schemas** | Define precedence, budget rules, manifest schema, execution-step schema, model-profile schema, and templates. | Docs/schema | `_shared/context-policy.md`, `_shared/model-profiles.md` (initial), `_schemas/*.json`, `_templates/manifest.json`, `_templates/model-profile.json` | JSON Schema validates a sample manifest; no runtime loader | Step 1 |
| **3. Shared factory references** | Extract stable company, voice, governance, tool, and quality references from existing prompts, skills, and docs. | Docs | `_shared/company.md`, `voice.md`, `governance.md`, `tools/*`, `quality/*`, `knowledge/healthcare.md`, `knowledge/lagos-areas.md` | Contract checks; one authority per fact; no duplicated rule without a declared owner | Step 2 |
| **4. Discovery contract and manifest** | Write the full discovery workflow, manifest, and seven stage contracts with execution ownership. | Docs | `workflows/10_merchant_discovery/**` | Manifest validates; every step has ownership, validation, failure, retry, side effect, approval; no outreach path | Steps 2–3 |
| **5. Other workflow contracts** | Write contract-only versions of research, outreach, follow-up, and social intelligence with manifests. | Docs | `workflows/20_*` … `50_*` | Contract/manifest completeness; status `contract`, not `implemented` or `verified` | Step 4 |
| **6. Validation tooling** | Add link, manifest, ownership, budget, duplicate, and contract checks plus CI entry point. | Docs/tooling | `_tools/*`, `_schemas/*`, CI command | All documentation validates; no application code changed | Steps 2–5 |
| **7. Model capability benchmarks** | Build benchmark tasks, run candidate models, record profiles and approved roles. | Evaluation | `_shared/quality/evals.md`, `_shared/model-profiles.md`, benchmark results | Models meet role thresholds; no assignment without evidence | Step 3; representative tasks from Step 4 |
| **8. Runtime context loader (flagged)** | Add generated registry, context assembler, budget profiles, additive workflow fields, API catalogue, `read_workflow`, and `run_events` context records. Flag off by default. | Runtime | `api/src/icm.ts`, generated registry, `runner.ts` wiring, additive `0011_icm.sql` if approved, API changes | Existing tests pass; mandatory context never truncated; unknown workflow rejected; no whole-workspace load; SSE/API compatible | Phase B verified; Steps 2–7 |
| **9. Phase B discovery integration** | Wire `start_discovery` and discovery tools to the contract, manifest, idempotency, and recovery. | Runtime | `api/src/discovery/*`, `tools.ts`, `runner.ts`, tests | Interruption/resumption, dedupe, provenance, concurrency, stale Worker, approval recovery, benchmark outcome | Step 8; Phase B |
| **10. Deprecation and archive** | Move archive candidates only after a deprecation window; migrate UI defaults to API-driven values. | Cleanup | `_archive/*`, `web/src/config.ts`, `web/src/Bilnion.tsx` | Full test suite; frontend build; no visual diff | Steps 1–9 |

**Ordering notes:**

- Steps 2–6 are documentation and validation only. They can proceed while Phase B guardrails are being finished.
- Step 7 requires representative tasks; it can start after the discovery contract is stable.
- Step 8 is the first runtime change and must wait for Phase B event, tool-call, attempt-fencing, budget, and approval-recovery work.
- Step 9 is the discovery integration and must wait for both tracks.
- Step 10 is last and requires a separate review.
- No step starts until the previous step's gate passes.

---

## 14. Risks and unresolved architectural decisions

### 14.1 Risks

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| 1 | The deterministic layer becomes a second orchestration engine | Medium | High | Keep it inside the existing Worker and `runner.ts`; no new queue, service, or durable-object graph; review interfaces. |
| 2 | Manifest and contract drift | High | High | One manifest per workflow; JSON Schema; path and version validation; CI freshness check. |
| 3 | Mandatory governance is truncated to fit a budget | Medium | High | Hard fail with `context_budget_exceeded`; never silently shorten governance; test with oversized bundles. |
| 4 | Model benchmarks are too small or unrepresentative | High | High | Use real workflow tasks; measure unsupported claims, schema validity, and cost; re-benchmark on model or contract change. |
| 5 | A cheaper model is assigned to a task it cannot do | Medium | High | Role thresholds; deterministic validation; escalation to a stronger approved model; record retries. |
| 6 | A model silently substitutes for another based on availability | Medium | High | Capability profiles must approve the role; no health-only fallback for safety-critical steps. |
| 7 | Context assembler complexity grows into a runtime rewrite | Medium | High | Keep the first version deterministic and small; feature flag; no semantic retrieval until measured need. |
| 8 | Workflow selection is ambiguous for multi-intent requests | High | Medium | Explicit workflow field; deterministic mapping; `needs_workflow` state; human choice; never guess. |
| 9 | Conflict detection produces false positives | Medium | Medium | Start with exact and normalized duplicates; treat semantic conflicts as review warnings, not automatic failures. |
| 10 | Budget profiles are guessed rather than measured | High | Medium | Measure actual tokens per role; calibrate with real tasks; keep safety margins; review after each benchmark. |
| 11 | Phase B is delayed by ICM work | Medium | High | Documentation steps run in parallel; no runtime loader before Phase B; explicit dependency gates. |
| 12 | Tenant-specific context leaks across workspaces | Low | High | Workspace-scoped queries and context; global defaults only; isolation tests; no cross-tenant references. |
| 13 | Personal data or secrets end up in Markdown | Low | High | Governance rule; secret scan; no contacts, emails, phone numbers, keys, or run records in docs. |
| 14 | Generated registry goes stale | Medium | Medium | CI compares generated metadata to manifests; fail on mismatch. |
| 15 | Tool registry documentation grants a permission the code does not | Medium | High | Registry is descriptive; `tools.ts` is authoritative; validation checks every named tool against code. |
| 16 | A workflow is marked `verified` from documentation alone | Medium | High | Status validation requires runtime and evaluation evidence; docs validation can only reach `contract`. |
| 17 | Context-loading events overwhelm retention | Medium | Low–Medium | Store concise metadata and hashes; retention setting; no full file bodies in events. |
| 18 | Rollback is hard after a broad move | Low | High | Additive changes; no file deletion; feature flags; archive only after review. |
| 19 | Frontend duplication persists | High | Low–Medium | Mark UI config as presentation fallback; migrate later; no visual change. |
| 20 | Retention or legal assumptions are wrong | Medium | High | Keep `docs/DATA_RETENTION.md`; confirm with counsel; no indefinite raw retention; explicit legal hold. |

### 14.2 Unresolved decisions

1. **Manifest format and location.** **Decided:** JSON per workflow (`manifest.json`), validated against `_schemas/context-manifest.schema.json`. JSON avoids a YAML parser dependency in both the Worker and the validator, and validates directly. A central index is not used: the runtime registry is generated from the per-workflow manifests.
2. **Schema location.** `_schemas/` is proposed. Confirm it should not live under `_shared/` or `_tools/`.
3. **Budget calibration.** Who owns the per-model, per-role profiles, and how often are they recalibrated?
4. **Benchmark set and thresholds.** Which real tasks, how many, and what minimum scores per role?
5. **Model gateway.** Confirm the provider-neutral interface and whether Groq remains the only implementation in Phase B.
6. **Workflow selection.** How should ambiguous or multi-intent requests be resolved without guessing?
7. **Mandatory overflow behaviour.** Hard fail is proposed. Is human escalation or a reduced-workflow mode ever acceptable?
8. **Optional reference retrieval.** Start with static stage mapping. When, if ever, is semantic retrieval justified?
9. **Conflict detection.** Which checks are errors and which are review warnings?
10. **Tenant overrides.** Can a workspace override a workflow manifest, or only DB-level instructions and skills?
11. **`runs.workflow`.** Keep it as an optional query aid, or rely only on `run_events`? The proposal keeps it optional.
12. **Generated registry vs Wrangler text modules.** Generated TypeScript is recommended; confirm.
13. **Human approval roles.** Who may approve, and how is the exact action bound to the approval?
14. **Context event retention.** How long are `context_loaded` and `context_trimmed` events kept?
15. **Phase B sequencing.** Confirm documentation steps 2–6 may proceed before Phase B is complete, with runtime steps 8–9 gated.
16. **Verified status.** What runtime and evaluation evidence is sufficient to mark a workflow `verified`?
17. **Cost and latency budgets.** What are the acceptable per-workflow limits?
18. **Manifest tool permissions.** Confirm the manifest remains descriptive and cannot grant permissions.

---

## 15. ICM walk test

### 15.1 Step 1 gate (catalog only)

The Step 1 catalog is ready when:

- [x] A reader can start at [AGENTS.md](../AGENTS.md), read [CONTEXT.md](../CONTEXT.md), and find the shared, knowledge, and workflow catalogues.
- [x] Every catalog entry has a status.
- [x] Every internal Markdown link resolves.
- [x] No workflow contract is claimed to exist; every workflow is `draft`.
- [x] No application code, migration, API, or frontend file was changed by Step 1.
- [x] Existing tests and TypeScript checks pass.

### 15.2 Full workspace gate

The full ICM workspace is ready only when:

- [ ] A new agent can read `AGENTS.md`, then at most two additional files, and know where company context, governance, workflows, tools, and model profiles live.
- [ ] Every workflow has a `CONTEXT.md` and a validated `manifest.json`.
- [ ] Every manifest declares mandatory, optional, agent-specific, contract, reference, priority, version, budget, model-role, dependency, step-ownership, and acceptance information.
- [ ] Every referenced path resolves; `_tools/validate_icm.py` exits 0.
- [ ] Every fact has one authoritative location; duplication is either intentional (DB override) or flagged.
- [ ] A reader can identify workflow status (`draft`, `contract`, `implemented`, `verified`, `deprecated`) without previous conversation memory.
- [ ] Every step has an execution type, input, output, validation, failure, retry, side effect, approval, and budget.
- [ ] Every workflow has measurable acceptance criteria and benchmark tasks.
- [ ] Mandatory governance is never silently truncated; overflow fails explicitly.
- [ ] The runtime loads only the selected workflow, its declared references, and current task inputs.
- [ ] Context loading and trimming are recorded in `run_events`.
- [ ] A failed workflow can resume from persisted state without losing history.
- [ ] Existing API contracts, `text`/`done` SSE events, frontend, and tests still work.
- [ ] No contact, message, run, or discovery record is stored in Markdown.
- [ ] A workflow is marked `verified` only after runtime and evaluation evidence.

---

## 16. Decisions needed before implementation

1. **Approve the updated target structure** in §4, including `_schemas/`, `_tools/`, and per-workflow manifests.
2. **Approve the deterministic responsibility split** in §5: application owns state, permissions, budgets, retries, idempotency, validation, normalisation, dedupe, and approvals; the model owns language work.
3. **Approve the manifest specification** in §6, including YAML format, field set, and validation rules.
4. **Approve the context budget model** in §7: role-specific, model-aware, mandatory governance never truncated.
5. **Approve the execution ownership specification** in §8: four execution types and required step fields.
6. **Approve the model capability benchmark requirement** in §9 before any model-role assignment.
7. **Approve the validation strategy** in §11 and the tooling layout.
8. **Approve the Phase B sequencing** in §12: documentation steps 2–6 may proceed; runtime steps 8–9 wait for Phase B.
9. **Confirm context-loading records** use `run_events`, not `runs.context_loaded`; confirm whether `runs.workflow` is kept as an optional query aid.
10. **Approve the workflow status vocabulary** in §10.2 and the rule that documentation alone cannot mark a workflow `verified`.
11. **Approve the first-pass scope**: full contract and manifest for merchant discovery; contract-only versions of the other four workflows; meetings, onboarding, and finance deferred.
12. **Confirm no frontend change** in the first pass.
13. **Confirm no archive or deletion** before a deprecation window and a separate review.
14. **Confirm that ICM documentation steps do not delay Phase B** structured events, tool calls, and attempt fencing.

---

## Appendix A — Execution step example

```yaml
id: 05_verify
name: Verify contact fields
execution: DETERMINISTIC
input:
  - candidate.email
  - candidate.phone
  - candidate.website
output:
  - contacts.email_status
  - contacts.phone_status
  - contacts.website_status
  - contact_evidence rows
validation:
  - status is one of the declared vocabulary
  - verified requires a deterministic mailbox or endpoint check
  - syntax_valid and domain_verified are not verified
failure:
  persist: evidence and unknown status
  retry: 0
  report: field could not be verified
retry: 0
side_effect: database_write
approval: none
budget:
  tool_calls: 2
  wall_clock_seconds: 30
observability:
  events: [stage_started, stage_completed, stage_failed]
  tool_calls: true
```

## Appendix B — Workflow status vocabulary

| Status | Meaning | Evidence required |
|---|---|---|
| `draft` | Named and scoped; no contract or manifest. | None. |
| `contract` | Contract and manifest exist with required fields. | Documentation validation. |
| `implemented` | Runtime can execute the stages and persist outputs. | Runtime tests. |
| `verified` | Implemented and passed end-to-end checks and benchmark tasks on realistic runs. | Runtime evidence plus evaluation results. |
| `deprecated` | Superseded; kept for history; not routed to. | Replacement or explicit retirement note. |

## Appendix C — Step 1 files

Step 1 created:

- `AGENTS.md`
- `CONTEXT.md`
- `CLAUDE.md`
- `GEMINI.md`
- `_shared/CONTEXT.md`
- `knowledge/CONTEXT.md`
- `knowledge/schema.md`
- `workflows/CONTEXT.md`
- `_templates/workflow-CONTEXT.md`
- `_templates/stage-CONTEXT.md`
- `_templates/reference.md`

Step 1 did not create workflow contracts, shared reference payloads, schemas, validation scripts, or runtime code. Those are proposed in later steps.

---

*End of proposal. No runtime, migration, API, frontend, or configuration changes were made.*
