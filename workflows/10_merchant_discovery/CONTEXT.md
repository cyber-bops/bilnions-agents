# 10_merchant_discovery — find real health businesses in an area

Status: contract  
Owner: Growth  
Last reviewed: 2026-12-06  
Version: 1

## Purpose

Find real private health businesses in a named Lagos area, persist every
candidate with provenance as it is found, normalise and deduplicate
conservatively, verify what can be verified deterministically, and produce a
ranked, reviewed list. Discovery never sends outreach.

Supported task types: find clinics/hospitals/pharmacies/dentists/labs in an
area; build a prospect list; cover a district neighbourhood by neighbourhood;
resume an interrupted search.

## Authority

Code-enforced constraints and governance cannot be overridden. User
instructions define the area, categories, and objective; this contract governs
how the search is executed safely. If this contract conflicts with code or
governance, code and governance win.

## Required inputs

- Working (this run): a `discovery_jobs` row with `objective`, `area`,
  `categories`, `max_total`, and `grid`; the current `run_id` and `agent_kind`.
- Reference (every run): `_shared/governance.md`, `_shared/company.md`,
  `workflows/10_merchant_discovery/references/*`.
- Constraints: workspace scope, agent allowlist, per-run budget, retention.
- Do not load: other workflows, prior full transcripts, the whole `_shared/`
  tree, raw provider payloads beyond the current batch.

## Reference material to load

| Reference | Why it is needed | When |
|---|---|---|
| `references/query-matrix.md` | How to split categories and areas into queries | Stage 01 |
| `references/normalise-dedupe.md` | Exact-match keys and conservative merge rules | Stages 03–04 |
| `references/verification.md` | Status vocabulary and what a check proves | Stage 05 |
| `references/ranking.md` | Deterministic ranking signals and reasons | Stage 06 |
| `_shared/company.md` | Who Zome serves and what not to claim | Stage 07 |
| `_shared/voice.md` | Plain-language report rules | Stage 07 |

## Permitted tools and permissions

| Tool | Purpose | Risk | Side effects | Approval |
|---|---|---|---|---|
| `start_discovery` | Create and advance a deterministic job | medium | database | none |
| `check_discovery` | Resume and report a job | medium | database | none |
| `search_places` | Quick look: Overture listings first, then the map; saves nothing | low | read | none |
| `read_website` | Read a candidate's own site | low | read | none |
| `find_email` | Find a public email on the site | low | read | none |
| `verify_contact` | Deterministic checks | low | database + external read | none |
| `list_contacts` | Read saved contacts, filtered by stage, area or what is missing | low | read | none |
| `fill_missing_details` | Fill missing phones, emails and websites for many contacts in one call (Overture, their pages, a few searches) | medium | database + external read | none |
| `save_contact` | Save a manually found business | medium | database | none |
| `note` | Activity line | low | database | none |

`api/src/tools.ts` is authoritative. Discovery has no draft or send tool.

## Execution stages

| Stage | Job | Output | Check |
|---|---|---|---|
| `01_scope` | Validate inputs, resolve the area once, build the query matrix | `discovery_jobs.query_matrix`, `cursor.box` | Matrix non-empty; area resolved or explicit failure; limits valid |
| `02_discover` | Run queries, persist every raw candidate before the next query | `discovery_candidates`, `cursor`, `stats` | Every returned element has a row or a recorded duplicate; cursor advanced |
| `03_normalise` | Compute exact-match keys; keep raw values | `normalised_name/domain/phone`, `dedupe_key` | Keys are reproducible; invalid email is not promoted to a contact |
| `04_enrich` | Optional deterministic website/email read for candidates with a site | `contact_evidence` | Every new field has source, method, confidence, date |
| `05_verify` | Syntax, MX, phone, reachability | `contacts.*_status`, evidence | Status in vocabulary; `verified` only with a provider |
| `06_rank` | Score and order candidates with reasons | ranked report data | Score reproducible; every rank has a reason |
| `07_review` | Plain report and top list; no outreach | `runs.answer`, `run_events` | Counts and unknowns stated; no approval row created |

Nothing moves to the next stage until the previous stage's check passes.

## Expected outputs

- `discovery_jobs` — one row per job with status, query matrix, cursor, stats.
- `discovery_candidates` — every raw result, with source, source ref, raw
  payload, normalised keys, duplicate status, and contact link.
- `contacts` — one row per unique business, with normalised keys and statuses.
- `contact_evidence` — one row per saved field, with source and date.
- `run_events` — `discovery`, `candidate`, and status events.
- A human-readable ranked report in `runs.answer`.
- No output is stored only in a Markdown file.

## Validation criteria

- Every factual claim is a known fact, sourced finding, inference, or unknown.
- Every material fact has a source and a date.
- Verification uses the vocabulary in `_shared/governance.md`; `verified` is
  never set from model confidence, online presence, syntax, or a domain check.
- A duplicate is linked or marked, never silently deleted.
- A name-only match in a different area is not merged automatically.
- No outreach draft or approval row is created by discovery.
- Every query is workspace-scoped and OSM attribution is preserved.

## Failure and recovery

- **Provider failure:** record the failed query and reason against the job;
  keep prior candidates; pause with a cursor; retry with bounded backoff.
- **Partial batch:** persist each query's results before the next query, so a
  crash loses at most the current query.
- **Ambiguous field:** keep the raw value and mark the normalised field
  `unknown`; do not guess.
- **Stale execution:** the run attempt fence and job status prevent an old
  Worker from finalising a newer attempt.
- **Exhausted budget:** mark the job `paused` or `done` with the reason; the
  work already saved stays.

## Human approval

- Discovery itself needs no approval: it reads public sources and writes
  candidate/contact records.
- Creating a contact is a database write with provenance; it is not outreach.
- Any outreach is a separate workflow and requires approval by default.
- A person may reject a candidate; it is marked `rejected`, not deleted.

## Execution and cost budgets

- Turns: 30 per run.
- Tool calls: 60 per run; a discovery tool call may execute a bounded number of
  external queries.
- Wall clock: 30 minutes per run; each external call has its own timeout.
- Tokens: the agent's monthly budget; discovery itself does not call a model.
- Exceeding a budget produces an explicit status and plain reason.

## Evaluation criteria and benchmark tasks

- Fixed area and two categories: every unique business persisted once; repeats
  marked duplicate; 100% of saved email/phone/website fields have evidence.
- Interrupted job: resume from the cursor with no duplicate contact and no lost
  candidate.
- Dirty listing: invalid email left out; phone normalised; website kept.
- Name collision in different areas: both kept, ambiguity flagged.
- Overpass outage: prior candidates kept, outage reported, job resumable.
- Yield: at least 3× the baseline unique candidates on the same fixed area and
  category, with duplicate suppression reported.

## Open questions

- Whether Google Places results should be merged or kept as a separate source
  view. Current contract: merge, never silently substitute.
- Whether a persistent area cache is worth its storage and invalidation cost.
- How many candidates a single job should cap at for the dashboard.
