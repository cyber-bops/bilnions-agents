# Operations runbook

Status: reviewed  
Last reviewed: 2026-12-06

The operational procedures for the Zome agents API. PostgreSQL is
authoritative; this file describes how to deploy, migrate, watch, and recover.
It is not a runtime instruction source.

## Deploy order

1. **Back up or snapshot the database.** Neon keeps history, but take a named
   snapshot before a migration you cannot reverse.
2. **Apply additive migrations first.** Run `api/migrations/*.sql` in filename
   order. Every migration in this repository is additive and safe to run twice.
3. **Deploy the Worker.** `cd api && npx wrangler deploy`.
4. **Deploy the dashboard** only if `web/` changed.
5. **Smoke test:** sign in, open Home, start one run, confirm the answer and
   the steps appear, confirm no `failed` run in the badge.

Never deploy a Worker that expects a column before the migration that adds it.

## Migrations

- Files are numbered and applied in order.
- Use `if not exists` and nullable columns with defaults so a re-run is safe.
- Do not drop or rename a column in the same change that stops using it. Stop
  writing first, then remove in a later, separately reviewed change.
- Phase B added `0008`–`0011`; `0012_discovery_plan.sql` adds a job lease and a per-candidate plan reference. They are required for discovery, run events,
  tool-call audit, idempotency and attempt fencing.
- Test a migration locally against the test database before production:

```sh
cd api
npm run db:up
npm test
npm run db:down
```

## Environment flags

| Variable | Default | Effect |
|---|---|---|
| `ICM_ENABLED` | off | Load the selected workflow's declared context into a run. |
| `ICM_MODEL_ROUTING` | off | Allow plan/review to use a benchmark-approved model. No role is approved yet. |
| `MODEL_ROUTING_POLICY` | `quality` | `quality` picks the most preferred acceptable model; `cost` picks the cheapest acceptable by known price. Plan and review never go to a light model under either. Every call's decision is stored in `model_calls.decision`. |
| `EMAIL_VERIFY_API_KEY` | unset | Enables mailbox verification. Without it, email stops at `domain_verified`. |
| `DISCOVERY_MIN_INTERVAL_MS` | 1000 | Minimum gap in ms between Overpass requests within one discovery call. |
| `OVERPASS_URL` | unset | An Overpass mirror tried before the built-in list, for provider outages. |

Turning a flag on changes behaviour. Deploy it separately from a code change
where possible, and watch the first runs.

## What to watch

| Signal | Where | Meaning | Action |
|---|---|---|---|
| Failed runs | `GET /api/home` attention, `runs.status = 'failed'` | The run stopped with an error | Read the last `run_events` row of type `error`; retry only after the cause is fixed |
| `ambiguous` sends | `approvals.delivery_state` | The provider may have accepted the message | Do not resend blindly; check the provider and mark the outcome |
| Stuck `sending` | `approvals.status = 'sending'` older than the recovery window | A send did not finish | The schedule's recovery path reclaims it; verify one row before trusting it |
| Budget stops | `run_events.type = 'budget'` | A run hit a turn, tool, token or wall-clock cap | Raise the budget only if the work justifies it; the saved work stays |
| Discovery pauses | `discovery_jobs.status = 'paused'` with `stats.failed_queries` | A provider was unavailable | Resume with `POST /api/discovery/:id/advance`; prior candidates are intact |
| Context overflow | `run_events.type = 'error'` with `context_budget_exceeded` | Mandatory workflow context does not fit the role budget | Use a larger model or tighten the contract; never shorten governance |
| Retention backlog | rows past `expires_at` | Cleanup has not run | Run the cleanup path; prune in small batches |

Log counts and identifiers, never email bodies, tokens, or full contact rows.

## Run recovery

- **Stopped by a person:** the run is `stopped`; `POST /api/runs/:id/resume`
  reopens it only if it is the latest run in the conversation and its working
  memory is intact.
- **Failed:** fix the cause, then resume the same way. A stale Worker cannot
  finalise a newer attempt because every write is fenced on `runs.attempt`.
- **Busy provider:** the run stays `running` with a future `lock_until`; the
  browser or cron advances it after the wait.
- **Discovery provider outage:** the job is `paused` with a cursor and the
  failed query recorded; advancing resumes at the cursor.

## ICM changes

After editing a manifest, contract, or shared reference:

```sh
node api/scripts/generate-icm-registry.mjs
node _tools/validate_icm.mjs
```

The validator fails if the checked-in registry is stale. Deploy only after both
commands pass.

## Retention

Defaults and the privacy assumptions are in
[DATA_RETENTION.md](DATA_RETENTION.md). A `NULL` `expires_at` is a deliberate
hold and is never deleted by the cleanup job. Contacts, messages, approvals and
runs are the canonical business record and are not removed by raw-record
retention.

## Rollback

- **Worker only:** redeploy the previous Worker version. Database changes are
  additive, so an older Worker keeps working.
- **Migration:** do not reverse a migration in place. Restore the snapshot or
  write a new additive migration that corrects the state.
- **Bad sends:** stop the schedule or disable approvals for the agent, then
  inspect `approvals` and `messages` before any further send.
