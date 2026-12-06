# Lagos areas used in discovery

---
type: area
status: draft
last_reviewed: 2026-12-06
sources:
  - title: "Seeded prospecting skill, Covering an area"
    url: "api/migrations/0006_meetings.sql"
    accessed: 2026-12-06
---

## Summary

A working list of Lagos districts and neighbourhoods used to split discovery
into smaller searches. It is an operational aid, not an authoritative
administrative map. Boundaries overlap and names change; confirm with the area
lookup before treating a list as complete.

## Known facts

- Lagos is a large metropolitan area with many overlapping local government and
  informal district names.
- OpenStreetMap and Nominatim may return a bounding box for a district, a
  neighbourhood, or a point. A point is expanded to a small box by the runtime.
- Searching a whole metropolis at once returns poor coverage; smaller
  neighbourhoods produce better results.

## Operational neighbourhood list

From the seeded "Covering an area" skill:

- **Lekki:** Lekki Phase 1, Oniru, Ikate, Elegushi, Chevron, Osapa London,
  Agungi, Idado, Ikota, VGC, Ajah, Sangotedo, Lekki Gardens.
- **Ikeja:** GRA, Allen, Opebi, Alausa, Oregun.

The list is not exhaustive. Add a neighbourhood only when it is a real,
searchable place, and record where the name came from.

## Sourced findings

- The runtime resolves an area with Nominatim first and Photon second. Both are
  free OpenStreetMap services and can be unavailable or rate-limited.
- A dense area may need a grid of smaller boxes. The discovery job stores the
  bounding box and its query matrix so the split is reproducible.

## Inferences and unknowns

- **Inference:** neighbourhood-level searches reduce duplicate results and
  surface businesses that a district-wide search misses. This is a working
  assumption to be measured, not a proven fact.
- **Unknown:** the current, locally accepted boundary of each neighbourhood.
- **Unknown:** which neighbourhoods have the highest density of private health
  businesses. Measure per job; do not guess.

## Why it matters for Zome

- Discovery quality depends on the area split. A job should say which
  neighbourhoods it covered and which remain.
- Do not merge two businesses just because they share a name across different
  areas. Area is part of the identity signal.
- Keep OSM attribution when area data is used in an answer.

## Sources

| Source | Supports | Accessed |
|---|---|---|
| `api/migrations/0006_meetings.sql` | Seeded neighbourhood list | 2026-12-06 |
| OpenStreetMap / Nominatim | Area lookup and boundaries | 2026-12-06 |

## Open questions

- Which additional neighbourhoods should be added, and in what order.
- Whether a maintained area cache is worth the storage and invalidation cost.
