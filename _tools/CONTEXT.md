# _tools/ — documentation and contract validation

Purpose: check that the ICM workspace is internally consistent before runtime
work depends on it. Validation is documentation-level; it never proves a
workflow is `verified`.

## Contents

| File | Checks |
|---|---|
| `validate_icm.mjs` | All checks below, one entry point |

## What it checks

- Markdown links and relative paths resolve.
- Workflow manifests parse and validate against the JSON Schemas.
- Every declared file exists; mandatory governance is declared.
- Every stage has execution ownership, input, output, validation, failure,
  retry, side effect, approval, budget, and observability.
- An external-send or financial step declares approval.
- Every workflow has acceptance criteria and at least one benchmark task.
- Context budgets are positive and mandatory overflow is `fail`.
- Tool names in manifests exist in `api/src/tools.ts`.
- A `verified` workflow has runtime and evaluation evidence.
- No obvious secret appears in Markdown.
- Duplicate guidance is reported as a warning.
- The generated runtime registry is fresh (when it exists).

## Run

```sh
node _tools/validate_icm.mjs
```

Exit code 0 means no errors. Warnings do not fail the run.

## Boundaries

- No runtime dependency and no provider call.
- No Python package is required.
- It cannot grant a tool permission; `api/src/tools.ts` is authoritative.
- It cannot mark a workflow `verified`.
