# Query matrix

Status: reviewed  
Last reviewed: 2026-12-06  
Applies to: stage `01_scope` and `02_discover`

## Purpose

Turn an objective into a small, reproducible list of queries. The matrix is
stored on the job, so a resumed job asks the same questions.

## Shape

A query is:

```json
{ "category": "dental clinic", "area": "Lekki Phase 1, Lagos", "box": [6.42, 6.47, 3.43, 3.60] }
```

The box is `[south, north, west, east]`. It is resolved once per job and reused.
A query never resolves the area again.

## Rules

- **Categories are supported health categories:** clinic, hospital, pharmacy,
  dentist, laboratory, or a specific phrase such as "dental clinic". Do not
  invent a category that OSM does not use.
- **Split before widening.** Prefer several neighbourhood queries to one
  metropolis query. A dense area may use a 2×2 grid of its bounding box.
- **Cap the matrix.** Default at most 12 queries; the job's `max_total` caps
  results, not queries.
- **Stable order.** Sort by category, then area, then tile. The cursor is an
  index into this order.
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
- Provider down: record the failed query, keep the cursor, pause.
