# Ranking

Status: reviewed  
Last reviewed: 2026-12-06  
Applies to: stage `05_report` (ranking runs inside the engine)

## Purpose

Order candidates so a person can act on the best ones first. Ranking is a
prioritisation aid, not a verification claim.

## Signals

| Signal | Points | Why |
|---|---|---|
| Public email present and `syntax_valid` or better | +30 | actionable |
| Email `domain_verified` | +10 | domain accepts mail |
| Website reachable | +15 | real, active presence |
| Phone `syntax_valid` | +10 | a second contact route |
| Area matches the requested area | +10 | relevance |
| Two or more sources agree | +10 | confidence |
| Name/area duplicate risk flagged | −15 | needs review |
| No email and no phone | −20 | not actionable yet |
| Public hospital, chain head office, or non-health business | exclude | out of scope |

The score is a sum of deterministic checks. The same inputs always produce the
same score and the same order (tie-break by contact id).

## Reasons

Every ranked row carries short reasons, for example:

- "public email found on its website"
- "phone listed on OpenStreetMap"
- "same name in another area: check before merging"
- "no email or phone yet"

## Rules

- Do not rank by model judgement in the first implementation.
- Do not describe a high rank as "verified" or "ready to email".
- Excluded businesses are reported separately, with the reason.
- The report states how many candidates were ranked and how many were excluded.

## Failure

If ranking cannot run, return the unranked list with a plain reason. Do not
invent an order.
