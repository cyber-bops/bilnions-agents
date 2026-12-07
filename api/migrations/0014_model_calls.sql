-- Stage 2: one row per model call, for cost, latency and routing audit.
-- Additive and safe to run more than once. Apply BEFORE deploying code that writes to it.
-- Rollback: drop table if exists model_calls;

create table if not exists model_calls (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  run_id bigint references runs(id) on delete cascade,
  turn int,
  attempt int,
  task text not null,
  provider text not null default 'groq',
  requested_model text not null,
  used_model text,
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  est_cost_usd numeric(12,6),           -- null = price unknown, never guessed
  latency_ms int,
  outcome text not null,                 -- ok | error
  error_code text,
  stood_in_from text,
  decision jsonb,                        -- the routing decision, when one was made
  created_at timestamptz not null default now()
);
create index if not exists model_calls_ws_run on model_calls (workspace_id, run_id);
create index if not exists model_calls_ws_time on model_calls (workspace_id, created_at desc);
