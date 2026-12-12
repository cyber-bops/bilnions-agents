# workflows/ — workflow catalog

Purpose: the catalog of repeatable workflows. A workflow folder is created only
when its contract is written. This catalog is not a runtime orchestrator and
does not change application behaviour.

## Status vocabulary

| Status | Meaning |
|---|---|
| `draft` | Named and scoped. No contract yet. No runtime change. |
| `contract` | `CONTEXT.md` exists with the required contract fields. Not executable. |
| `implemented` | The runtime can execute the stages and persist outputs. |
| `verified` | Implemented and passed end-to-end checks in a real or test run. Documentation validation alone does **not** qualify as `verified`. |
| `deprecated` | Superseded. Kept for history. Not routed to. |

## Workflows

| ID | Status | Purpose | Next step |
|---|---|---|---|
| `10_merchant_discovery` | `implemented` (v2) | Find the private health businesses in named Lagos areas, save each once with its source, fill missing phones and emails, and report. Stages: 01_scope, 02_find, 03_finish, 04_fill, 05_report. | Runs under ICM: chosen by itself for a find-health-businesses ask, contract in the prompt, stages as the run's steps (`api/test/icm-stages.test.ts`). Live evaluation still to be recorded. |
| `20_merchant_research` | `contract` | Understand a saved merchant before outreach. | Runtime stages not yet wired. |
| `30_merchant_outreach` | `contract` | Draft a personalised first email for approval. Never send from discovery. | Existing draft/approval runtime covers most of it; contract stages not yet enforced as a workflow. |
| `40_follow_up` | `contract` | Follow up on threads that have not replied, and stop on reply or do-not-contact. | Runtime stages not yet wired. |
| `50_social_intelligence` | `contract` | Research public social content and draft posts for approval. | Runtime stages not yet wired. |

Discovery is `implemented`, not `verified`: the code and tests exist, but no
end-to-end evaluation on a real area has been recorded in
[docs/IMPLEMENTATION_LOG.md](../docs/IMPLEMENTATION_LOG.md).

## Contract requirements

Every workflow contract must define:

- its objective and supported task types;
- required inputs and expected outputs, as contracts rather than loose prose;
- the reference material to load, and what **not** to load;
- permitted tools and permission boundaries;
- execution stages, each with a concrete check;
- evidence and verification requirements;
- failure and recovery behaviour, including how to resume;
- human approval requirements;
- execution and cost budgets;
- evaluation criteria and benchmark tasks.

Start from [_templates/workflow-CONTEXT.md](../_templates/workflow-CONTEXT.md).
Stage contracts start from [_templates/stage-CONTEXT.md](../_templates/stage-CONTEXT.md).

## Manifests

Each implemented or contracted workflow has a `manifest.json` beside its
`CONTEXT.md`. It declares required files, optional references, agent-specific
instructions, required schemas, dependencies, priority, version, context
budgets, model roles, stages, acceptance criteria, benchmark tasks, approval,
and retention.

The manifest is validated against
[_schemas/context-manifest.schema.json](../_schemas/context-manifest.schema.json)
by `node _tools/validate_icm.mjs`. The runtime registry
(`api/src/icm-registry.ts`) is generated from the manifests by
`node api/scripts/generate-icm-registry.mjs`.

## Execution rule

Nothing moves to the next stage until the previous stage’s check passes.
Outputs are persisted in PostgreSQL, not in Markdown. A stage contract may
describe an output, but the database remains authoritative for the record.

Discovery does not automatically create outreach. Outreach is a separate
workflow with its own approval gate.

## Out of scope for the first pass

The existing meetings, onboarding, and finance workflows remain in the current
database skills for now. They are not part of the first ICM pass and no folders
are created for them.

## Routing

| If the task is | Read |
|---|---|
| merchant discovery | [10_merchant_discovery/CONTEXT.md](10_merchant_discovery/CONTEXT.md) |
| merchant research | [20_merchant_research/CONTEXT.md](20_merchant_research/CONTEXT.md) |
| outreach or follow-up | [30_merchant_outreach/CONTEXT.md](30_merchant_outreach/CONTEXT.md), [40_follow_up/CONTEXT.md](40_follow_up/CONTEXT.md) |
| social intelligence | [50_social_intelligence/CONTEXT.md](50_social_intelligence/CONTEXT.md) |
| shared policy, voice, tools, or quality | [_shared/CONTEXT.md](../_shared/CONTEXT.md) |
