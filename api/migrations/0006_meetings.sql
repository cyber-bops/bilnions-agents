-- Tempo, the meetings agent, and the meetings it keeps track of.
-- Meetings come from what the person adds and from times agreed in email
-- replies. Times are stored as timestamptz; agents and the dashboard work in
-- Lagos time (UTC+1, no daylight saving).

create table if not exists meetings (
  id bigserial primary key,
  workspace_id text not null references workspaces(id),
  contact_id bigint references contacts(id) on delete set null,
  title text not null,
  starts_at timestamptz not null,
  minutes int not null default 30,
  location text,                              -- an address, or a call link
  notes text not null default '',
  prep text,                                  -- Tempo's brief before the meeting
  status text not null default 'scheduled',   -- scheduled, done, cancelled, no_show
  source text not null default 'person',      -- person, or agent:<kind>
  message_id bigint references messages(id) on delete set null,  -- the email it came from
  reminder_approval_id bigint references approvals(id) on delete set null,
  followup_approval_id bigint references approvals(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists meetings_when on meetings (workspace_id, starts_at);

insert into agents (workspace_id, kind, name, role, about, model, schedule, daily_limit, standing_task) values
  ('zome', 'clock', 'Tempo', 'Meetings', 'Keeps track of meetings and appointments, preps you and follows up.', 'openai/gpt-oss-120b', 'Every day at 07:00', 20,
   'Read new email replies and add any meeting or appointment time that was agreed. Write prep notes for meetings in the next two days. Draft a reminder for each meeting tomorrow. For meetings that happened yesterday, mark how they went if you can tell, and draft a short follow-up.')
on conflict do nothing;

insert into skills (workspace_id, kind, name, instructions)
select 'zome', 'clock', 'Meetings', $$How to keep meetings straight.
- Only add a meeting when a date and time were actually agreed, by the person or in an email. "Next week sometime" is not a meeting: note it, do not add it.
- Times are Lagos time. Write them as YYYY-MM-DD HH:MM. If an email says "Tuesday at 2", work out the date from today's date and say which date you chose.
- Never add the same meeting twice: check the list first.
- Prep notes: five short lines at most. Who they are, what they do, what has been said so far, what they care about, and the one thing to get from the meeting. Only facts from contacts, emails and their website.
- Reminders: two or three lines, sent the day before. The time, the place or link, and one line on what you will cover. No pressure.
- Follow-ups: thank them, recap the one or two things agreed, and the next step with a date. Under 90 words.$$
where not exists (select 1 from skills where workspace_id = 'zome' and kind = 'clock' and name = 'Meetings');

-- Scout: a method for covering a whole district, and a target for its runs.
insert into skills (workspace_id, kind, name, instructions)
select 'zome', 'dome', 'Covering an area', $$How to find every private clinic in a district, not just the first few.
- Split the district into its neighbourhoods and search each one. Lekki, for example: Lekki Phase 1, Oniru, Ikate, Elegushi, Chevron, Osapa London, Agungi, Idado, Ikota, VGC, Ajah, Sangotedo, Lekki Gardens. Ikeja: GRA, Allen, Opebi, Alausa, Oregun. Do the same for any other district.
- Use both sources for each: the map search, and the web search with varied words ("private hospital", "clinic", "medical centre", "dental clinic", "diagnostic centre", "eye clinic", "maternity", "specialist hospital"), plus directory pages that list many clinics at once (search for "list of hospitals in Lekki").
- Save every real private clinic you find, even without an email yet: its name, area, phone and website. An email can be added later by you or by the person.
- Then read each saved clinic's website (or the page the web search found) for a public email.
- Aim for 15 to 20 new clinics a run. Stop early only when the searches keep returning clinics you already have, and say which neighbourhoods are done and which are left, so the next run starts there.$$
where not exists (select 1 from skills where workspace_id = 'zome' and kind = 'dome' and name = 'Covering an area');

update agents set standing_task = 'Pick up where the last run stopped: take the next Lagos neighbourhoods not yet covered (start with Lekki, then Ikoyi and Victoria Island, then Ikeja and Surulere), find 15 to 20 private clinics, hospitals, dentists, pharmacies and labs that are not yet contacts, save them, find their public emails, and draft a short first email to each one with an email.'
 where workspace_id = 'zome' and kind = 'dome' and standing_task like 'Find private clinics, hospitals and pharmacies in Lagos that are not yet contacts%';
