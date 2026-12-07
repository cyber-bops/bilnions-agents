# Stage 3 — production migration and deployment notes (not executed)

Nothing here was applied. Do it only through your normal reviewed process.

1. Back up Neon (branch or snapshot) first.
2. Apply `api/migrations/0016_context_memory_tasks.sql`. It only creates objects (`if not exists`), is safe to run twice, and does not alter or delete existing data. It builds one unique index on `runs (id, workspace_id)` and one partial unique index on `tool_calls (run_id, idempotency_key)`; all existing `idempotency_key` values are null, so neither can fail on existing rows.
3. Deploy the Worker only after step 2. If the order is reversed the code still runs (it fails open and logs), but memory and task state are not recorded until the migration lands.
4. Optional environment variables: `CONTEXT_EXTRA_TOKENS` (default 1200), `CONTEXT_INPUT_TOKENS` (default 6500).
5. Rollback: redeploy the previous Worker, then, only if nothing needs the data, run the rollback statements at the top of the migration file.
6. Not changed: approvals, auto-send gating, Zome read-only boundary, API paths and shapes, dashboard.
