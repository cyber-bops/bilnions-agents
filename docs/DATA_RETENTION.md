# Data retention — Phase B defaults

**Status:** Proposed defaults for Phase B. Configurable per workspace; no raw discovery data is retained indefinitely by default.  
**Scope:** `discovery_jobs`, `discovery_candidates`, `contact_evidence`, `tool_calls`, `run_events`.  
**Not in scope:** canonical `contacts`, `messages`, `approvals`, `runs`, `steps`, `meetings`, `memories`, `skills`, `goals`, `briefings`. Those are existing business records and are **not** deleted by this policy.

## Defaults

| Table | What it holds | Default retention | Rationale |
|---|---|---|---|
| `discovery_candidates` | Raw provider results, normalised fields, dedupe decision | **30 days** | Raw, high-volume, re-fetchable. Kept long enough to debug a job and compare sources, then pruned. |
| `discovery_jobs` | Job objective, query matrix, cursor, stats | **90 days** | Small metadata; useful for quarterly yield analysis. |
| `contact_evidence` | Per-field provenance for a contact | **730 days (2 years)** | Provenance supports trust and disputes; kept longer than raw candidates but still bounded. |
| `tool_calls` | Tool name, args, result, duration, error | **30 days** | Operational debugging and cost/latency analysis. Results may contain third-party text; short retention reduces exposure. |
| `run_events` | Structured activity events | **30 days** | Operational replay/debugging. The user-facing `steps` record remains as before. |
| `model_calls` | Model, tokens, estimated cost, latency, outcome, routing decision | **30 days** | Cost and routing audit. Holds no prompt or reply text. Migration `0015`; pruned by the same job. |

`expires_at` is stored on every row and is the authoritative per-row expiry. The defaults above are also written into `retention_settings` for each workspace. Changing a setting affects rows inserted after the change; existing rows keep the expiry they were written with unless an operator explicitly backfills them. Setting `expires_at = NULL` is reserved for an explicit legal hold and is never done automatically.

## How it is configured

`retention_settings` (migration `0010`) is workspace-scoped:

```sql
select * from retention_settings where workspace_id = 'zome';
```

Columns: `discovery_candidates_days`, `discovery_jobs_days`, `contact_evidence_days`, `tool_calls_days`, `run_events_days`. Each is constrained to 1–3650 days.

The application reads these settings when it inserts a row and computes `expires_at`. A daily prune step deletes rows whose `expires_at` has passed. The prune step is additive and never touches `contacts` or other business records.

## What is preserved

- **Contacts and business history are preserved.** Pruning candidates or evidence never deletes a `contacts` row.
- `contact_evidence.contact_id` uses `on delete cascade` from `contacts`, so deleting a contact removes its evidence; the reverse is not true.
- `discovery_candidates.contact_id` uses `on delete set null`, so pruning a candidate does not affect a contact.
- Existing `messages`, `approvals`, `runs`, and `steps` retention is unchanged in Phase B.

## Legal and privacy assumptions to confirm

These are assumptions, not legal advice. Confirm with Zome's counsel before production rollout.

1. **Nigeria:** the Nigeria Data Protection Act 2023 (NDPA) and NDPC guidance are treated as the governing privacy regime for personal data processed in Nigeria. Retention should be limited to what is necessary for the stated purpose.
2. **Lawful basis:** discovery processes publicly available business listings and websites. Contact details of sole traders or individuals may still be personal data; the lawful basis and any notice/consent requirements should be confirmed.
3. **OpenStreetMap:** OSM data is © OpenStreetMap contributors and licensed under ODbL. Attribution must be preserved wherever OSM-derived data is displayed or redistributed. Retention/pruning must not strip required attribution from derived outputs.
4. **Third-party content:** Tavily results, website extracts, and social snippets may contain personal data and are subject to the provider's terms. Short retention for `tool_calls` and raw candidates reduces exposure.
5. **Email content:** outreach and reply bodies are existing business records and are outside this policy. Their retention should be decided separately, including any mailbox-provider retention.
6. **Data-subject requests:** an operator must be able to find and delete a person's contact and evidence. The schema supports deletion by `contacts.id`; a documented procedure is still required.
7. **Legal hold:** `expires_at = NULL` is the explicit hold mechanism. It must be set deliberately, recorded, and reviewed.
8. **Backups:** retention in the live database does not automatically apply to Neon backups or point-in-time recovery. Backup retention must be aligned separately.
9. **Cross-border transfer:** Neon and the model/search providers may process data outside Nigeria. This should be covered by the provider agreements and Zome's privacy notice.

## Operational notes

- Prune in small batches to avoid long transactions on Neon's HTTP driver.
- Log only counts and table names, never row contents.
- Do not prune `contact_evidence` for contacts under an active dispute or legal hold.
- Review these defaults after the first month of real discovery volume and adjust with measured data.
