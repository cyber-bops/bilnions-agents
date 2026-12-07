-- Stage 3: structured agent memory, durable task state, run facts, side-effect claims.
-- Additive and safe to run more than once. Apply BEFORE deploying code that writes to these tables
-- (the code fails open if they are missing, but then memory and task state are simply not recorded).
-- Rollback (only if nothing depends on it):
--   drop index if exists tool_calls_effect_uq; drop table if exists run_facts, task_steps, task_state, agent_memory cascade;
--   drop index if exists runs_id_ws_uq;

-- lets child tables prove they belong to the same workspace as their run
create unique index if not exists runs_id_ws_uq on runs (id, workspace_id);

create table if not exists agent_memory (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  scope text not null default 'workspace',          -- workspace | task | run
  category text not null check (category in ('durable_knowledge','task_fact','execution_history','working_context','verified_research','hypothesis')),
  mem_key text not null,                             -- what the memory is about; conflicts are detected per key
  content text not null,
  source_type text not null check (source_type in ('user','system','tool','external','model')),
  source_ref text,                                   -- url, tool call id, message id ...
  run_id bigint,                                     -- provenance only; no FK so memory outlives run retention
  task_id bigint,                                    -- provenance only; workspace match is enforced on write
  confidence numeric(4,3) not null default 0.5 check (confidence >= 0 and confidence <= 1),
  verification text not null default 'unverified' check (verification in ('unverified','verified','contradicted','stale')),
  verified_by text,                                  -- 'human:<who>' | 'system:<what>' | 'tool:<what>'; never the model
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  last_accessed_at timestamptz,
  access_count int not null default 0,
  expires_at timestamptz,
  superseded_by bigint references agent_memory(id),
  deleted_at timestamptz,
  -- nothing is 'verified' without a named, non-model verifier ...
  constraint agent_memory_verifier_named
    check (verification <> 'verified' or coalesce(verified_by ~ '^(human|system|tool):[^[:space:]]+$', false)),
  -- ... and a model-generated claim can only be verified by a human
  constraint agent_memory_model_needs_human
    check (not (source_type = 'model' and verification = 'verified' and coalesce(verified_by !~ '^human:', true)))
);
create index if not exists agent_memory_ws_key on agent_memory (workspace_id, mem_key) where deleted_at is null;
create index if not exists agent_memory_ws_cat on agent_memory (workspace_id, category, created_at desc) where deleted_at is null;
create index if not exists agent_memory_expiry on agent_memory (expires_at) where expires_at is not null;

create table if not exists task_state (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  run_id bigint,
  goal text not null,
  status text not null default 'pending' check (status in ('pending','running','succeeded','failed','cancelled','needs_review')),
  cancel_requested boolean not null default false,
  deadline_at timestamptz,
  summary jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace_id),
  foreign key (run_id, workspace_id) references runs (id, workspace_id) on delete cascade
);
create index if not exists task_state_ws_run on task_state (workspace_id, run_id);
create index if not exists task_state_open on task_state (workspace_id, status) where status in ('pending','running');

create table if not exists task_steps (
  id bigserial primary key,
  task_id bigint not null,
  workspace_id text not null references workspaces(id),
  step_key text not null,
  name text not null,
  depends_on text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending','running','succeeded','failed','skipped','cancelled','needs_review')),
  side_effect boolean not null default false,
  idempotency_key text not null,
  attempts int not null default 0,
  max_attempts int not null default 2,
  timeout_ms int not null default 30000,
  input jsonb,
  output jsonb,
  error text,
  outcome_unknown boolean not null default false,
  started_at timestamptz,
  heartbeat_at timestamptz,
  finished_at timestamptz,
  unique (task_id, step_key),
  unique (task_id, idempotency_key),
  foreign key (task_id, workspace_id) references task_state (id, workspace_id) on delete cascade
);
create index if not exists task_steps_task on task_steps (task_id, status);

create table if not exists run_facts (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  run_id bigint,
  task_id bigint not null,
  step_key text,
  fact_key text not null,
  value jsonb not null,
  created_at timestamptz not null default now(),
  unique (task_id, fact_key),
  foreign key (task_id, workspace_id) references task_state (id, workspace_id) on delete cascade
);

-- Duplicate-side-effect backstop: one claim per (run, idempotency key). A second insert of the same
-- key, from a retried turn or a duplicate job, conflicts instead of running the tool again.
create unique index if not exists tool_calls_effect_uq on tool_calls (run_id, idempotency_key) where idempotency_key is not null;
