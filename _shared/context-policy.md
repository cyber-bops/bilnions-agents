# Context policy

Status: reviewed  
Last reviewed: 2026-12-06  
Applies to: the runtime context assembler, workflow manifests, and validation

## Purpose

How context is selected, assembled, budgeted, and recorded. The rule is simple:
load the selected workflow, its declared references, and the current task
inputs. Never load the whole `_shared/`, `knowledge/`, or `workflows/` tree.

## Precedence

When instructions conflict, use the order in `_shared/governance.md`:

1. Code-enforced constraints.
2. Governance.
3. User instructions.
4. Workflow contract and manifest.
5. Shared references.
6. Tool descriptions.

## Context categories

Every manifest declares what may be loaded, in these categories:

| Category | Examples | Truncation |
|---|---|---|
| `governance` | `_shared/governance.md`, `_shared/voice.md` | Never truncated. Overflow is an error. |
| `contract` | `workflows/<id>/CONTEXT.md` | Mandatory; may be summarised only if the manifest says so. |
| `stage` | `workflows/<id>/stages/<nn>/CONTEXT.md` | Loaded for the active stage, not all stages at once. |
| `reference` | `workflows/<id>/references/*.md`, `knowledge/*.md` | Optional; may be omitted or summarised. |
| `agent` | `agents.instructions`, `workspaces.brief`, skills, memories | Bounded by existing runtime rules. |
| `task` | the current ask, attached files, current batch | Bounded by the run input limits. |

## Mandatory context

- `governance` and the workflow `contract` are mandatory.
- A manifest may mark a reference mandatory for a specific stage.
- Mandatory content is never silently shortened. If it does not fit the budget,
  the assembler fails with `context_budget_exceeded` and the run is marked
  failed with a plain reason.
- Optional content may be omitted. When it is, record a `context_trimmed`
  event naming what was omitted and why.

## Budgets

Budgets are role-aware and model-aware. The first implementation uses a
conservative character-based estimate (about four characters per token) and
records the estimate in `run_events`. A later benchmark may replace the
estimate with measured token counts.

| Role | Input budget | Output reserve | Notes |
|---|---|---|---|
| `plan` | 6,000 tokens | 600 | Plan prompts are short; references are summaries. |
| `act` | 24,000 tokens | 1,500 | The main turn; includes tool results. |
| `review` | 12,000 tokens | 1,800 | Drafts and rules; no full history. |
| `extract` | 8,000 tokens | 800 | Deterministic extraction tasks. |

Defaults are declared in the workflow manifest and may be tightened, not
loosened, by a workflow. A model with a smaller context window lowers the
budget; it never raises it.

## Assembly order

1. Code and governance constraints (mandatory, never truncated).
2. The workflow contract summary and the active stage contract.
3. Agent-specific instructions and the workspace brief.
4. Declared references, in manifest order, until the optional budget is full.
5. The current task inputs and the most recent tool results.
6. History, oldest first, trimmed to fit.

When trimming, drop optional references first, then older history, then older
tool results. Never drop governance, the contract, or the current ask.

## Recording

- `run_events.type = 'context_loaded'` records the workflow id, role, model,
  file paths, content hashes, and estimated tokens. It does not store full file
  bodies.
- `run_events.type = 'context_trimmed'` records what was omitted and why.
- `runs.workflow` is an optional query aid; `run_events` is the authoritative
  record of what was loaded.

## Tool context

- Tool descriptions come from `api/src/tools.ts`; the manifest's tool table is
  descriptive and cannot grant a permission.
- A workflow may declare tools it expects, but the runtime allowlist is
  authoritative.
- Tool results are wrapped as untrusted and bounded by the existing result
  limits.

## What not to do

- Do not load every stage of a workflow at once.
- Do not load the whole knowledge shelf for a narrow task.
- Do not use semantic retrieval in the first implementation; the manifest's
  static mapping is enough and is testable.
- Do not store runtime records, contact data, or secrets in context files.
