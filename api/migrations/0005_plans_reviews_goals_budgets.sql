-- Agents that plan, check their work, learn from ratings, keep to a budget
-- and work towards goals. Safe to run more than once.

alter table runs add column if not exists plan jsonb;        -- {goal, done_when, steps: [{text, status, note}]}
alter table runs add column if not exists review jsonb;      -- {verdict, notes, fixed}
alter table runs add column if not exists rating smallint;   -- 1 good, -1 not good
alter table runs add column if not exists rating_note text;

-- tokens an agent may use in a calendar month (Lagos time); 0 means no limit
alter table agents add column if not exists monthly_budget int not null default 3000000;

create table if not exists goals (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  kind text,                                   -- the agent it belongs to; null for the company
  title text not null,
  metric text not null default 'manual',       -- signed_up, replies, emails_sent, contacts_added, manual
  target int not null,
  progress int not null default 0,             -- for manual goals
  due date,
  done boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists goals_ws on goals (workspace_id, done);
