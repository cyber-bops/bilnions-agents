# 02_discover — run queries and persist raw candidates

Status: contract  
Parent workflow: `../../CONTEXT.md`

## One job

Ask each query in the matrix and persist every raw result before asking the
next.

## Inputs

- Working: `discovery_jobs.query_matrix`, `cursor`, `max_total`, `stats`.
- Reference: `references/query-matrix.md`, `_shared/governance.md`.
- Do not load: full prior transcripts, other jobs' candidates.

## Process

1. If the job is `cancelled` or `done`, stop.
2. Take the next query at `cursor.next`.
3. Call OSM Overpass (mirrors in turn) with a bounded timeout.
4. For each element: persist a `discovery_candidates` row immediately, with
   `source`, `source_ref`, `raw`, and the listing fields.
5. If the element was already seen in this job, count it as a duplicate and do
   not insert a second row.
6. Update `stats` (raw, duplicates, saved, queries done) and advance
   `cursor.next`.
7. Repeat for the next query until the per-step cap or `max_total` is reached.
8. Mark `done` when the matrix is exhausted; otherwise leave `paused` with a
   cursor.

## Outputs

- `discovery_candidates` — one row per raw element.
- `discovery_jobs.cursor` and `stats`.
- `run_events`: `discovery_query`, `candidate_found`,
  `candidate_deduplicated`, `discovery_done`.

## Check

- Every returned element has a row or a recorded duplicate.
- `cursor.next` advanced by the number of queries attempted.
- `max_total` is not exceeded.
- A failed query is recorded with its reason; prior rows are intact.

## Evidence and unknowns

- Raw payload is kept as-is.
- A field missing from the listing stays null; it is not inferred here.
- OSM attribution is preserved.

## Failure and recovery

- Overpass returns a web page or an empty `remark`: treat as down; try the next
  mirror; record the failure.
- Timeout: record it; do not block the job.
- Worker restart: the cursor and persisted rows make the job resumable.
- Stale attempt: the job status and run attempt fence prevent a double finish.

## Human approval

None. Discovery reads public sources and writes candidate records.
