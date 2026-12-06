# Model capability profiles

Status: initial  
Last reviewed: 2026-12-06  
Applies to: plan, act, review, extract, and write roles

## Purpose

Record what each model has actually been measured doing, and which workflow
roles it is approved for. A model is never assigned a role because it is
cheaper, newer, or currently healthy. It is assigned because it passed the
role's benchmark tasks.

## Rules

- A profile starts `unmeasured`. Its `approved_roles` list is empty.
- A role may be approved only after the benchmark harness has run the role's
  tasks and the result is recorded here with a date and the harness version.
- Availability fallback is allowed only among models already approved for that
  role. A model that is merely online does not inherit another model's role.
- Plan and review are safety-relevant. A health-only stand-in is not acceptable
  for them; if no approved model is ready, the run pauses or proceeds without
  the optional step, and records why.
- A model that fails a role's validation twice is removed from that role until
  it is re-benchmarked.
- Profiles are descriptive evidence. The runtime router is the enforcement
  point; `api/src/tools.ts` remains authoritative for tool permissions.

## Candidate profiles

These are the chat models currently preferred by the runtime. None has been
benchmarked for a role yet, so none is approved.

| Model | Provider | Context (reported) | Tools | JSON | Status | Approved roles |
|---|---|---|---|---|---|---|
| `openai/gpt-oss-120b` | Groq | account-dependent | yes | yes | unmeasured | none |
| `qwen/qwen3.8-27b` | Groq | account-dependent | yes | yes | unmeasured | none |
| `openai/gpt-oss-20b` | Groq | account-dependent | yes | yes | unmeasured | none |

The context window and price are read from the provider at benchmark time, not
guessed here. `api/src/groq.ts` remains the list of preferred models; this file
does not change availability.

## Role definitions

| Role | What it does | Minimum evidence |
|---|---|---|
| `plan` | Turn an ask into a short, ordered plan | Valid JSON, ≤ 8 steps, every step actionable, no invented tool |
| `act` | Choose tools and write the turn | Valid tool args, no unknown tools, no invented facts, budget respected |
| `review` | Check drafts and answers against rules | Finds seeded defects, does not invent defects, returns valid JSON |
| `extract` | Pull fields from a page or listing | Exact-match precision/recall against a labelled set |
| `write` | Draft an email or post | Passes the voice checks and the unsupported-claim check |

## Benchmark harness

`api/scripts/benchmark-models.mjs` runs a small, fixed task set against the
models on the account and prints a JSON result. It is deliberately not part of
`npm test`: CI must not call live providers. The result is reviewed by a person
and then recorded in this file and in `api/src/model-profiles.ts`.

What it measures:

- task success (deterministic checks, not model self-report);
- unsupported claims (a claim with no supporting tool result);
- schema validity for tool calls and JSON;
- input/output tokens, latency, and estimated cost;
- failures and retries.

## Current decision

No role is approved yet. The runtime therefore keeps the existing behaviour:
the agent's configured model acts, and plan/review use the strongest available
model. Role routing is implemented and gated by `ICM_MODEL_ROUTING`, but it has
no effect until profiles are measured and approved.

## Open questions

- Which tasks and how many per role are representative enough.
- Acceptable cost and latency ceilings per workflow.
- Whether a second provider is added before the first benchmark round.
