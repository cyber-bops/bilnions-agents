-- Phase C: durable job queue. Additive and safe to run more than once.
-- Apply this BEFORE deploying the code that enqueues into it.
--
-- One open job per (run, kind). The 2-minute cron claims a bounded batch with
-- FOR UPDATE SKIP LOCKED. locked_until is the claim lease; a job that is never
-- completed becomes claimable again when the lease expires. A job that reaches
-- max_attempts is dead-lettered (completed_at set, last_error kept).

create table if not exists job_queue (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  run_id bigint references runs(id) on delete cascade,
  kind text not null default 'run_turn',
  available_at timestamptz not null default now(),
  attempts int not null default 0,
  max_attempts int not null default 5,
  locked_until timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create unique index if not exists job_queue_one_open_per_run
  on job_queue (run_id, kind) where completed_at is null;
create index if not exists job_queue_claim
  on job_queue (workspace_id, available_at) where completed_at is null;
