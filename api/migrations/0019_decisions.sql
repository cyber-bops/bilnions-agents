-- Judgment calls an agent asked the person to make, and the answers. An answer
-- is kept and given to the agent on every later run, so it never asks twice.
create table if not exists decisions (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  kind text,                       -- the agent that asked; null = applies to every agent
  question text not null,
  question_key text not null,      -- the question normalised, to find one already answered
  options jsonb not null default '[]'::jsonb,
  recommendation text,
  why text,
  answer text,
  run_id bigint references runs(id) on delete set null,
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  retired_at timestamptz
);
create index if not exists decisions_open on decisions (workspace_id, kind) where answer is null and retired_at is null;
create index if not exists decisions_key on decisions (workspace_id, question_key) where retired_at is null;
