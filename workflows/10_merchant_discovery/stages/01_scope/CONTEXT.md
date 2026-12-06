# 01_scope — validate the ask and build the query matrix

Status: contract  
Parent workflow: `../../CONTEXT.md`

## One job

Turn the objective into a valid, reproducible query matrix and resolve the area
once.

## Inputs

- Working: `discovery_jobs.objective`, `area`, `categories`, `max_total`, `grid`.
- Reference: `references/query-matrix.md`, `_shared/governance.md`.
- Do not load: prior jobs, the whole knowledge shelf, raw provider payloads.

## Process

1. If `area` is empty or `categories` is empty, stop and say which is missing.
2. Resolve the area with Nominatim, then Photon. Store `[south, north, west, east]`.
3. Validate categories against the supported health categories.
4. Build the matrix: categories × areas (or 2×2 grid tiles), sorted and capped.
5. Set `status = queued`, `cursor.next = 0`, and a starting `stats` object.

## Outputs

- `discovery_jobs.query_matrix` — the ordered queries.
- `discovery_jobs.cursor.box` — the resolved bounding box.
- `discovery_jobs.status` — `queued` or `failed`.

## Check

- Matrix is non-empty.
- Area resolved, or the job is `failed` with a plain reason.
- Every category is supported.
- The query count is within the cap.

Record `discovery_started` with the matrix size and area.

## Evidence and unknowns

- The resolved box is a sourced finding from OSM, with the provider name.
- If the area is ambiguous, say which box was chosen; do not pretend it is
  exact.

## Failure and recovery

- Area lookup down: one retry, then `failed` with a suggestion to use
  "district, city".
- Invalid category: reject the job before any external call.
- Partial matrix: never start; the matrix is built before discovery.

## Human approval

None. No contact is created and nothing is sent.
