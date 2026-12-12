# Query matrix

Status: reviewed  
Last reviewed: 2026-12-12  
Applies to: stage `02_find`

## Purpose

Turn an objective into a complete, reproducible list of queries. The plan is
stored on the job with a status per entry, so a resumed job asks the same
questions and a person can see exactly what was and was not asked.

## Sources in the plan

The plan names a source per entry: `overture`, `osm`, `web` or `social`.

- Overture entries come first, one per kind of business, over the whole area.
- With 20 or more Overture listings in the area, the plan is Overture only.
- With fewer, the web and social entries follow, and OpenStreetMap entries
  only where Overture lists nothing.
- A job planned before the listings were loaded gets Overture entries at the
  front when it is resumed, and its waiting map entries are closed.

## Shape

A query is:

```json
{ "category": "dental clinic", "area": "Lekki Phase 1, Lagos", "box": [6.42, 6.47, 3.43, 3.60] }
```

The box is `[south, north, west, east]`. It is resolved once per job and reused.
A query never resolves the area again.

Each stored plan entry also carries `id`, `depth`, `status`
(`pending`, `done`, `split`, `failed`, `deferred`), `attempts`, and, once asked,
`found` and `inserted`. A `deferred` entry has a `reason` (`query_budget` or
`max_total`). Plans stored without these fields are read as "done before the
cursor, pending after it".

## Rules

- **Categories are supported health categories:** clinic, hospital, pharmacy,
  dentist, laboratory, or a specific phrase such as "dental clinic". Do not
  invent a category that OSM does not use.
- **Split before widening.** Prefer several neighbourhood queries to one
  metropolis query. A dense area may use a 2×2 grid of its bounding box.
- **Never truncate the plan.** Every requested category is asked for every
  tile. There is no cap on the plan itself (at most 5 categories x 4 tiles = 20
  base entries). Cost is bounded by a **request budget** instead: default 60
  provider requests per job, at most 120, and at most 12 per call. Entries not
  run are marked `deferred` with the reason and reported, never dropped. A
  person can raise the budget on a job (`max_queries` on advance), which
  re-opens the deferred entries.
- **Fair order.** In round r, tile t asks category (r + t) mod C, so any prefix
  of the plan touches every tile and as many categories as possible. An early
  stop leaves an even gap, not a missing category or corner.
- **Dense areas divide themselves.** The provider returns at most 200 elements
  per query. A full answer marks the entry `split` and appends four sub-tile
  entries (at most two levels, 16 sub-tiles, never more than 400 entries). A
  tile still full after that is `done` with `truncated`, and the job reports it
  as possibly incomplete.
- **Failures do not block.** A failed query stays pending and is retried on a
  later call, behind untried queries, up to 3 attempts, then `failed`. Two
  failures in a row end the call (the provider is down), and the job pauses.
- **Rate limits.** Request starts are at least `DISCOVERY_MIN_INTERVAL_MS`
  apart (default 1000). Concurrency defaults to 1 and never exceeds 3.
- **Stable order.** The order above is deterministic. Execution takes pending
  entries in plan order, untried before retried.
- **No duplicate query.** The same category and box is one query.
- **No model in the matrix.** The matrix is deterministic; a model may propose
  an area or category in conversation, but the job validates it.

## Grid splitting

For a dense area, split the bounding box into four tiles at the midpoint. Label
them `nw`, `ne`, `sw`, `se`. Each tile is a query box. Do not overlap tiles; if
a business appears in two, dedupe handles it.

## Attribution

OSM data is © OpenStreetMap contributors (ODbL). A report that uses it says so.

## Failure

- Area not resolved: fail the job with a plain reason; suggest "district, city".
- Empty matrix: fail; do not start a job with nothing to ask.
- Provider down: record the failed attempt on the entry, keep everything saved,
  pause. The cron resumes an idle paused job every few minutes.
- Finished with anything `failed`, `deferred` or `truncated`: the job is `done`
  with `coverage: partial` and a plain note saying what is missing. `complete`
  is reported only when every entry was answered in full.
