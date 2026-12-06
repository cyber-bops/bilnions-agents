-- Phase B runtime integration.
--
-- The Phase B schema in 0008-0010 is intentionally additive and was created
-- before the runtime used it. This migration adds only the small amount of
-- state needed to use that schema safely:
--
--   * runs.event_seq gives run_events a concurrency-safe, gap-free sequence.
--   * runs.workflow records the selected workflow for later ICM integration.
--   * steps.attempt and tool_calls.attempt bind writes to the turn that made
--     them, so a stale Worker cannot append activity to a newer attempt.
--   * approvals.run_attempt binds a draft to the attempt that created it.
--
-- Safe to run more than once. Every new column is nullable or has a default.

alter table runs add column if not exists event_seq integer not null default 0;
alter table runs add column if not exists workflow text;

alter table steps add column if not exists attempt integer;
alter table tool_calls add column if not exists attempt integer;
alter table approvals add column if not exists run_attempt integer;

create index if not exists run_events_ws_run on run_events (workspace_id, run_id, seq);
create index if not exists tool_calls_ws_run_attempt on tool_calls (workspace_id, run_id, attempt);
create index if not exists approvals_ws_sending on approvals (workspace_id, status, sending_since) where status = 'sending';
