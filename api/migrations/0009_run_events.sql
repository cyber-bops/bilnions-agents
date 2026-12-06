-- Phase B: structured activity and tool execution records, plus attempt fencing
-- and a per-run budget.
--
-- `steps` stays as the human-readable activity line the dashboard already
-- shows. `run_events` is the append-only machine record behind it, and
-- `tool_calls` is one row per tool execution so a run can be audited even
-- after `runs.messages` is cleared.
--
-- `runs.attempt` is the fencing token: a caller claims a run by incrementing
-- it, and every later write that finalises the run must present the same
-- attempt. A stale Worker execution therefore cannot overwrite a newer one.
--
-- Safe to run more than once. Every row is workspace-scoped.

create table if not exists run_events (
  id bigserial primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  run_id bigint not null references runs(id) on delete cascade,
  seq integer not null,
  turn integer,
  type text not null,                             -- plan|tool_start|tool_end|discovery|candidate|approval|status|error
  payload jsonb not null default '{}',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days'),
  unique (run_id, seq)
);
create index if not exists run_events_run on run_events (run_id, seq);
create index if not exists run_events_expiry on run_events (expires_at);

create table if not exists tool_calls (
  id bigserial primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  run_id bigint not null references runs(id) on delete cascade,
  turn integer not null,
  tool text not null,
  args jsonb not null default '{}',
  result jsonb,
  ok boolean,
  error_code text,
  duration_ms integer,
  idempotency_key text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days')
);
create index if not exists tool_calls_run on tool_calls (run_id, turn);
create index if not exists tool_calls_expiry on tool_calls (expires_at);

alter table runs add column if not exists attempt integer not null default 0;
alter table runs add column if not exists heartbeat_at timestamptz;
alter table runs add column if not exists budget jsonb not null default '{}';
