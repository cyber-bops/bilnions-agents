# {NN}_{stage-name} — {one job}

Status: draft | contract | implemented | verified | deprecated
Parent workflow: `../CONTEXT.md`

## One job

The single thing this stage does.

## Inputs

- Working (this run): `{Postgres record, field, or previous stage output}`.
- Reference (every run): `{path to a shared or workflow reference}`.
- Do not load: `{anything an eager agent would wrongly pull in}`.

## Process

1. If a required input is missing or empty, stop and say which.
2. `{transform, following the reference constraints}`.
3. `{hard limit: count, length, format, budget}`.

## Outputs

- `{database table/field or report}` — `{what it records}`.
- `{approval or event row}` — `{when it is created}`.

## Check

A concrete act that decides whether the stage may advance:

- `{who or what checks}`;
- `{what must be true}`;
- `{what is recorded when it passes or fails}`.

## Evidence and unknowns

- Every material fact is classified as a known fact, sourced finding,
  inference, or unknown.
- Every sourced finding names its source and date.
- A missing fact stays unknown; it is not guessed.

## Failure and recovery

- `{failure mode}`: `{what is persisted, what is retried, what the next stage
  sees}`.
- `{partial output}`: `{resume point}`.
- `{stale or duplicate execution}`: `{ownership or dedupe check}`.

## Human approval

`{what a person must approve before this stage or the next one proceeds}`.
