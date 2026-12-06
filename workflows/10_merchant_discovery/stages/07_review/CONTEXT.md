# 07_review — write the plain report and stop

Status: contract  
Parent workflow: `../../CONTEXT.md`

## One job

Tell the person what was found, what is uncertain, and what is left. Stop
before outreach.

## Inputs

- Working: `discovery_jobs.stats`, ranked list, unknown fields.
- Reference: `_shared/voice.md`, `_shared/quality/checks.md`.
- Do not load: full raw provider payloads, unrelated workflows.

## Process

1. Open with one plain sentence: how many businesses were found and where.
2. Give a short table of the top candidates: name, area, contact route, why it
   ranks.
3. State duplicates suppressed, fields missing, and any provider outage.
4. Say which neighbourhoods are done and which remain.
5. Say plainly that no email has been drafted or sent.
6. Keep the answer free of tool names, error codes, JSON, and backticks.

## Outputs

- `runs.answer` — the report.
- `run_events`: `discovery_reported`.
- No `approvals` row.

## Check

- Counts match the job stats.
- Unknowns are stated.
- No outreach draft or approval row exists for this run.
- The report does not call any contact `verified` without evidence.
- OSM attribution is present when OSM data was used.

## Evidence and unknowns

- Every figure in the report comes from the job stats or a contact record.
- If a number is not known, say "not known" rather than estimating.

## Failure and recovery

- If the model cannot write the report, build a deterministic summary from the
  stats and say so.
- No retry loop; one fallback is enough.

## Human approval

None to report. Any later outreach is a separate workflow and needs approval.
