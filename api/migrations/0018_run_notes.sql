-- Messages a person sends to an agent while it is working. The runner reads
-- them at the start of its next turn (taken_at set); a note that arrives after
-- the run's last turn starts a follow-up run in the same conversation.
create table if not exists run_notes (
  id bigserial primary key,
  workspace_id text not null,
  run_id bigint not null references runs(id) on delete cascade,
  text text not null,
  created_at timestamptz not null default now(),
  taken_at timestamptz
);
create index if not exists run_notes_open on run_notes (run_id) where taken_at is null;
