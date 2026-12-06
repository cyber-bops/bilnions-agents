-- Stage 2 integration: retention for model_calls. Additive and safe to run more than once.
-- Rollback: alter table model_calls drop column if exists expires_at;
--           alter table retention_settings drop column if exists model_calls_days;
-- Same pattern as run_events/tool_calls: expires_at is written by the column default and is
-- authoritative per row; the existing cleanupExpired job deletes expired rows in bounded batches.

alter table model_calls add column if not exists expires_at timestamptz not null default (now() + interval '30 days');
create index if not exists model_calls_expiry on model_calls (expires_at);

alter table retention_settings add column if not exists model_calls_days integer not null default 30 check (model_calls_days between 1 and 3650);
