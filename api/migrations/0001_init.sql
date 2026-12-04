-- Zome Agents: the first schema. One workspace (Zome) today; every row that
-- belongs to a workspace says so, so other businesses can be added later.

create table if not exists workspaces (
  id text primary key,
  name text not null,
  sending_domain text,
  time_zone text not null default 'Africa/Lagos',
  created_at timestamptz not null default now()
);

create table if not exists users (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  email text not null unique,
  name text,
  created_at timestamptz not null default now()
);

-- sign-in: a six-digit code by email, then a session cookie
create table if not exists login_codes (
  email text primary key,
  code_hash text not null,
  tries int not null default 0,
  expires_at timestamptz not null
);
create table if not exists sessions (
  token_hash text primary key,
  user_id bigint not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists agents (
  workspace_id text not null references workspaces(id),
  kind text not null,                       -- dome, bean, block, capsule
  name text not null,
  role text not null,
  about text not null,
  model text not null,
  instructions text not null default '',
  standing_task text not null default '',   -- what a scheduled run asks for
  schedule text not null default 'Only when I ask',
  daily_limit int not null default 20,
  approvals boolean not null default true,
  enabled boolean not null default true,
  last_scheduled_at timestamptz,
  primary key (workspace_id, kind)
);

create table if not exists skills (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  kind text,                                -- the agent it belongs to; null for any
  name text not null,
  instructions text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists runs (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  kind text not null,
  trigger text not null,                    -- ask, schedule
  ask text not null,
  status text not null default 'running',   -- running, waiting, done, failed
  model text not null,
  answer text,
  error text,
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists runs_recent on runs (workspace_id, started_at desc);

create table if not exists steps (
  id bigserial primary key,
  run_id bigint not null references runs(id) on delete cascade,
  icon text not null,
  text text not null,
  state text not null default 'done',       -- done, waiting, failed
  created_at timestamptz not null default now()
);

create table if not exists contacts (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  name text,
  business text not null,
  email text,
  phone text,
  area text,
  website text,
  stage text not null default 'New',        -- New, Contacted, Replied, Signed up, Not interested
  source text not null default 'manual',
  place_id text,
  last_touch_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists contacts_email on contacts (workspace_id, lower(email)) where email is not null;
create unique index if not exists contacts_place on contacts (workspace_id, place_id) where place_id is not null;

-- anyone who asks not to be written to again
create table if not exists do_not_contact (
  workspace_id text not null references workspaces(id),
  email text not null,
  reason text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, email)
);

create table if not exists approvals (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  run_id bigint references runs(id) on delete set null,
  kind text not null,                       -- the agent
  type text not null,                       -- email, post
  title text not null,
  detail text not null default '',
  payload jsonb not null,
  status text not null default 'pending',   -- pending, approved, declined, failed
  error text,
  decided_by bigint references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists approvals_pending on approvals (workspace_id, status, created_at);

create table if not exists messages (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  mailbox text not null,
  direction text not null,                  -- out, in
  contact_id bigint references contacts(id) on delete set null,
  reply_to_id bigint references messages(id) on delete set null,
  from_addr text not null,
  to_addr text not null,
  subject text not null,
  body text not null,
  provider_id text,
  created_at timestamptz not null default now()
);
create index if not exists messages_box on messages (workspace_id, mailbox, created_at desc);

create table if not exists briefings (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  type text not null,                       -- daily, weekly
  for_day date not null,
  body text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, type, for_day)
);

-- the Zome workspace and its four agents
insert into workspaces (id, name, sending_domain) values ('zome', 'Zome', 'usezome.com') on conflict do nothing;
insert into agents (workspace_id, kind, name, role, about, model, schedule, daily_limit, standing_task) values
  ('zome', 'dome', 'Scout', 'Sales and growth', 'Finds clinics and businesses, writes to them and follows up.', 'llama-3.3-70b-versatile', 'Weekdays at 08:30', 40,
   'Find private clinics, hospitals and pharmacies in Lagos that are not yet contacts, save them, and draft a short first email to each one that has an email address.'),
  ('zome', 'bean', 'Tidy', 'Operations', 'Keeps onboarding moving and chases what is stuck.', 'llama-3.3-70b-versatile', 'Only when I ask', 60, ''),
  ('zome', 'block', 'Ledger', 'Finance', 'Invoices, reconciles and reports the numbers.', 'openai/gpt-oss-120b', 'Only when I ask', 20, ''),
  ('zome', 'capsule', 'Buzz', 'Marketing', 'Writes posts, watches ads and tends the funnel.', 'llama-3.3-70b-versatile', 'Mondays at 10:00', 10,
   'Draft this week''s three posts about saving for health care with Zome: one for X, one for LinkedIn, one for Instagram.')
on conflict do nothing;
