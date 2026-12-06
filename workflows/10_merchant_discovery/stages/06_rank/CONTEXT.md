# 06_rank — order candidates with reasons

Status: contract  
Parent workflow: `../../CONTEXT.md`

## One job

Produce a deterministic order and a short reason for each candidate.

## Inputs

- Working: contact fields, statuses, area, evidence.
- Reference: `references/ranking.md`.
- Do not load: unrelated contacts, prior rankings.

## Process

1. Exclude out-of-scope records: public hospitals, chain head offices,
   non-health businesses. Record the exclusion reason.
2. Score each remaining candidate with the signals in `references/ranking.md`.
3. Sort by score descending, then contact id ascending.
4. Attach short reasons.
5. Report ranked and excluded counts.

## Outputs

- An ordered list for the report (not a new table).
- `run_events`: `discovery_ranked` with counts.

## Check

- The same inputs produce the same score and order.
- Every rank has at least one reason.
- No reason says "verified" or "ready to email".
- Excluded records are reported, not deleted.

## Evidence and unknowns

- Ranking is a prioritisation aid, not evidence.
- A missing email lowers the score; it does not make the business fake.

## Failure and recovery

- If scoring fails, return the unranked list with a plain reason.
- No retry: ranking is local and deterministic.

## Human approval

None.
