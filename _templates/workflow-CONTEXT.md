# {NN}_{workflow-name} — {the job in five words}

Status: draft | contract | implemented | verified | deprecated
Owner:
Last reviewed: YYYY-MM-DD
Version: 1

## Purpose

One job, in one sentence. Supported task types: {list}.

## Authority

Code-enforced constraints and governance cannot be overridden. User
instructions define the requested objective and any additional constraints;
this contract governs how the objective is executed safely. If this contract
conflicts with code or governance, code and governance win.

## Required inputs

- Working (this run): `{Postgres record, field, or task input}`. Do not use a
  repository file for runtime state.
- Reference (every run): `{path to a shared or workflow reference}`.
- Constraints: `{workspace, agent, permissions, limits, retention}`.
- Do not load: `{other workflows, prior runs, the whole _shared/ tree, raw data
  beyond the current batch}`.

## Reference material to load

| Reference | Why it is needed | When |
|---|---|---|
| `{path}` | `{what rule or fact it supplies}` | `{stage or condition}` |

## Permitted tools and permissions

| Tool | Purpose | Risk | Side effects | Approval |
|---|---|---|---|---|
| `{tool_name}` | `{why}` | low / medium / high | none / read / write / send | none / required |

`api/src/tools.ts` is authoritative for tool schemas, permissions, side
effects, timeouts, and runtime behaviour. This table is descriptive.

## Execution stages

| Stage | Job | Output | Check |
|---|---|---|---|
| `01_{name}` | `{one job}` | `{database record or report}` | `{concrete check}` |

Nothing moves to the next stage until the previous stage's check passes.

## Expected outputs

- `{database table/field}` — `{what it records}`.
- `{human-readable report or approval row}` — `{where it goes}`.
- No output is stored only in a Markdown file.

## Validation criteria

- Every factual claim is classified as a known fact, sourced finding,
  inference, or unknown.
- Every material fact has a source and a date.
- Verification uses the vocabulary in `_shared/CONTEXT.md`; `verified` is
  never set from model confidence, mere online presence, syntax, or a domain
  check alone.
- `{workflow-specific check}`.
- `{output contract check}`.

## Failure and recovery

- `{provider/model failure}`: `{what is persisted, what is retried, what the
  user sees}`.
- `{partial batch}`: `{resume point}`.
- `{ambiguous result}`: `{mark unknown; do not guess}`.
- `{stale execution}`: `{attempt/ownership check; no overwrite}`.

## Human approval

- `{what a person must approve}`.
- `{what may never be automatic}`.
- `{what happens when approval is declined or expires}`.

## Execution and cost budgets

- Turns: `{n}`.
- Tool calls: `{n}`.
- Wall clock: `{n}`.
- Tokens or provider cost: `{n}`.
- What happens when a budget is exceeded: `{explicit status and message}`.

## Evaluation criteria and benchmark tasks

- `{benchmark task}` — `{expected outcome}`.
- `{quality measure}` — `{threshold}`.
- `{latency or cost measure}` — `{threshold}`.

## Open questions

- `{decision needed, owner}`.
