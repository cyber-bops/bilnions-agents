# _shared/quality/ — output checks and evaluation

Purpose: the shared standard for deciding whether an output is good enough.
Workflow contracts add task-specific acceptance criteria; this folder holds the
common checks and the benchmark tasks.

## Contents

| File | Status | Holds |
|---|---|---|
| [checks.md](checks.md) | present | Output validation checklist |
| [evals.md](evals.md) | present | Benchmark tasks, metrics, thresholds |

## Rules

- A check is an act with a pass/fail result, not a preference.
- Deterministic checks (schema, exact match, required field, length, DNC) are
  preferred over model judgement.
- A model review is a second pair of eyes, not a verification source.
- A workflow is `verified` only after runtime evidence and evaluation results,
  never from documentation alone.
- Do not store live run logs or customer data here. Use synthetic fixtures.
