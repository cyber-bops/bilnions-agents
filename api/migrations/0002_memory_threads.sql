-- Conversations, memory, the company brief, runs that advance one turn at a
-- time, sign-in rate limits, and where each contact's email came from.
-- Safe to run more than once.

-- a run belongs to a conversation (thread_id is the first run's id), and
-- keeps its own message list so it can be continued turn by turn
alter table runs add column if not exists thread_id bigint;
alter table runs add column if not exists messages jsonb;
alter table runs add column if not exists turns int not null default 0;
alter table runs add column if not exists approvals_made int not null default 0;
alter table runs add column if not exists lock_until timestamptz;
alter table runs add column if not exists touched_at timestamptz;
update runs set thread_id = id where thread_id is null;
create index if not exists runs_thread on runs (thread_id, id);

-- what the agents know about Zome, written by the person
alter table workspaces add column if not exists brief text not null default '';
update workspaces set brief =
'Zome (myzome.app) helps Nigerian families save for health care with a Care Purse, a savings wallet for medical bills.
Zome for clinics (partners.myzome.app) helps private clinics, hospitals and pharmacies take payments and get HMO claims paid without weeks of chasing.
We are based in Lagos. Write plainly and warmly, in British English. Emails are signed "Bops, Zome".'
where id = 'zome' and brief = '';

-- things an agent learned and should keep (kind null: every agent)
create table if not exists memories (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  kind text,
  text text not null,
  run_id bigint references runs(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists memories_ws on memories (workspace_id, kind, created_at desc);

-- every request for a sign-in code, for rate limits
create table if not exists code_requests (
  id bigserial primary key,
  email text not null,
  ip text,
  at timestamptz not null default now()
);
create index if not exists code_requests_email on code_requests (email, at desc);
create index if not exists code_requests_ip on code_requests (ip, at desc);

-- where a contact's email address came from: website, search, manual, import
alter table contacts add column if not exists email_source text;
update contacts set email_source = source where email is not null and email_source is null;
