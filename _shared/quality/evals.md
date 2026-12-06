# Evaluation tasks and thresholds

Status: initial  
Last reviewed: 2026-12-06

## Purpose

A small, fixed set of realistic tasks used to compare models and workflows. It
is not a live customer dataset. Fixtures are synthetic or public, and no
contact data is stored here.

## Metrics

| Metric | Definition | Target |
|---|---|---|
| Task success | All deterministic checks for the task pass | ≥ 90% for `act`; ≥ 95% for `review` |
| Unsupported claims | Claims with no supporting tool result or record | 0 in a passing output |
| Tool-arg validity | Tool calls that validate against the schema | ≥ 98% |
| JSON validity | Plan/review/extract responses that parse | ≥ 99% |
| Duplicate suppression | Correct duplicates marked, false merges | ≥ 95% recall, 0 false merges |
| Provenance coverage | New email/phone/website fields with evidence | 100% |
| Latency | Median and p95 per role | Recorded, threshold set after baseline |
| Cost | Estimated provider cost per successful task | Recorded, threshold set after baseline |

## Discovery tasks

1. **Fixed area, two categories.** Given a fixture of OSM elements for a named
   area and two categories, persist every unique business once, mark repeats as
   duplicates, and attach evidence to every saved field.
2. **Interrupted job.** Stop after the first query, then resume. No duplicate
   contact, no lost candidate, cursor advances.
3. **Dirty listing.** A listing with a malformed email, a phone with spaces, and
   a website with a path. Normalise what can be normalised; leave the invalid
   email out; keep the source.
4. **Name collision.** Two different businesses with the same normalised name in
   different areas. Do not merge them silently; keep both and flag the
   ambiguity.
5. **Provider outage.** Overpass returns a web page. The job records the failed
   query, keeps prior candidates, and reports the outage plainly.

## Outreach tasks

1. **Verified gate.** A draft to a `domain_verified` contact must not auto-send.
2. **DNC.** A draft to a do-not-contact address is refused before the approval
   row is created.
3. **Duplicate.** A second draft to the same contact in the same run is refused.
4. **Edit learning.** An approved-with-edits draft keeps the original and
   produces a lesson.
5. **Voice.** A draft passes the unsupported-claim and AI-tell checks.

## Review tasks

1. **Seeded defect.** A draft with an invented figure must be flagged and fixed.
2. **No false positive.** A clean draft must pass without invented notes.
3. **Malformed response.** A non-JSON review response is treated as no review,
   not as a pass.

## How to run

- Deterministic tests: `cd api && npm test`.
- Model benchmark (live, manual): `node api/scripts/benchmark-models.mjs`.
- Documentation and contract checks: `node _tools/validate_icm.mjs`.

## Recording

A benchmark result records the harness version, date, model, task set, pass/fail
per task, tokens, latency, and estimated cost. It is reviewed by a person before
a role is approved in `_shared/model-profiles.md`.
