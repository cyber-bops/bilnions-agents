-- Phase B: safe email idempotency, provider delivery state, and retention.
--
-- A database idempotency key alone does not prove exactly-once delivery: the
-- provider may have accepted a message before the Worker recorded the result.
-- These fields let the recovery path record what the provider actually says
-- and represent an ambiguous send explicitly instead of retrying blindly.
--
-- Retention defaults are documented in docs/DATA_RETENTION.md. They are
-- configurable per workspace; changing a setting affects rows inserted after
-- the change. `expires_at` on the raw tables is the authoritative per-row
-- expiry and may be set to NULL deliberately (legal hold).
--
-- Safe to run more than once. Every row is workspace-scoped.

alter table approvals add column if not exists idempotency_key text;
alter table approvals add column if not exists attempts integer not null default 0;
alter table approvals add column if not exists last_attempt_at timestamptz;
alter table approvals add column if not exists sending_since timestamptz;
alter table approvals add column if not exists provider_message_id text;
alter table approvals add column if not exists delivery_state text;   -- unknown|sent|delivered|bounced|failed|ambiguous
alter table approvals add column if not exists provider_status text;
alter table approvals add column if not exists last_checked_at timestamptz;

create unique index if not exists approvals_idempotency on approvals (workspace_id, idempotency_key) where idempotency_key is not null;
create index if not exists approvals_sending on approvals (status, sending_since) where status = 'sending';

alter table messages add column if not exists dedupe_key text;
alter table messages add column if not exists provider_message_id text;
alter table messages add column if not exists delivery_state text;    -- unknown|sent|delivered|bounced|failed|ambiguous
alter table messages add column if not exists provider_status text;
alter table messages add column if not exists last_checked_at timestamptz;

create unique index if not exists messages_dedupe on messages (workspace_id, dedupe_key) where dedupe_key is not null;
create index if not exists messages_provider on messages (workspace_id, provider_message_id) where provider_message_id is not null;

create table if not exists retention_settings (
  workspace_id text primary key references workspaces(id) on delete cascade,
  discovery_candidates_days integer not null default 30 check (discovery_candidates_days between 1 and 3650),
  discovery_jobs_days integer not null default 90 check (discovery_jobs_days between 1 and 3650),
  contact_evidence_days integer not null default 730 check (contact_evidence_days between 1 and 3650),
  tool_calls_days integer not null default 30 check (tool_calls_days between 1 and 3650),
  run_events_days integer not null default 30 check (run_events_days between 1 and 3650),
  updated_at timestamptz not null default now()
);

insert into retention_settings (workspace_id)
select id from workspaces
on conflict do nothing;
