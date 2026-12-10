-- Zome retired HMO claims and billing on 2026-12-10 (zome ADR-0073): agents stop
-- pitching it and lead with counter payments and Treasury. Each change is a
-- replace() of the seeded wording, so a skill the person has edited keeps their
-- edits, and running this twice changes nothing.

-- the workspace brief
update workspaces set brief = replace(brief,
  'take payments and get HMO claims paid without weeks of chasing.',
  'take payments at the counter and grow money they don''t need yet in Treasury.')
where id = 'zome';

-- what every agent should know
insert into skills (workspace_id, kind, name, instructions)
select 'zome', null, 'What Zome offers merchants', $$Zome offers clinics, pharmacies and labs (sign up at partners.myzome.app):
- Counter payments: the patient approves with their PIN in the Zome app, no POS machine, money in the merchant's Wallet at once, withdraw to their bank any time.
- Treasury (live): a balance that earns interest counted every day. Money goes in from the Wallet, by bank transfer to the business's own Treasury account number, or by auto-save (a share of the Wallet moved in every night, above a floor they choose). Money comes back to the Wallet the next business day after they ask. They can also lock some in a plan for 3 to 24 months at a rate fixed when it opens.
- Care Fund, only if the person has confirmed it is live.
Zome no longer offers HMO claims, claim checking or billing. Never pitch it. If someone asks, say plainly that Zome does not handle HMO claims. Never quote a Treasury rate you were not given.$$
where not exists (select 1 from skills where workspace_id = 'zome' and name = 'What Zome offers merchants');

update skills set instructions = replace(replace(replace(replace(instructions,
  E'- HMO claims tracked from submission to bank settlement, in one place.\n', ''),
  '- Treasury (live): set money aside for restock and day-to-day float inside Zome.',
  '- Treasury (live): idle cash earns every day; top up from the Wallet, by bank transfer, or by nightly auto-save; back in the Wallet the next business day. Details in "What Zome offers merchants".'),
  'HMO claims to settlement and Care Fund deposits for surgeries and antenatal packages',
  'counter payments, Treasury for float and restock reserves, and Care Fund deposits for surgeries and antenatal packages'),
  'Treasury is live; describe it as it is today and promise nothing new.',
  'Treasury is live; describe it as it is today and promise nothing new. Zome no longer handles HMO claims: never pitch them.')
where workspace_id = 'zome' and name = 'Merchant-first pitch';

update skills set instructions = replace(replace(replace(instructions,
  'one rail for HMO claims and self-pay;',
  'one rail for every self-pay patient;'),
  'treasury for restock and float;',
  'Treasury: idle cash earning every day, auto-save every night;'),
  'HMO claims, treasury, or 5-second checkout?',
  'getting paid on the day, idle cash that earns, or 5-second checkout?')
where workspace_id = 'zome' and name = 'Merchant content playbook';

update skills set instructions = replace(replace(replace(replace(instructions,
  ' (a branch, a service, opening hours, the HMOs they take)',
  ' (a branch, a service, opening hours)'),
  'HMO claims for clinics that take HMOs; patients who come back later for other clinics;',
  'patients who come back later for clinics; cash sitting idle for busy clinics and labs;'),
  E'- Clinics with HMO patients: "[clinic]''s hmo claims" / "money owed to [clinic]" / "short-paid claims at [clinic]"\n',
  E'- Busy clinics and labs: "[clinic]''s idle cash" / "money between restocks"\n'),
  E'Version A, clinics with HMO patients\nSubject: [clinic]''s hmo claims\nHi [first name or "[clinic] team"],\nI saw that [clinic] [true detail, e.g. takes patients from several HMOs / opened a second branch in Ikota].\nClinics often say the same thing about HMOs: claims built by hand, queried, short-paid and paid months late. Zome gives clinics one place to record every claim, build each HMO''s batch in its own format, and see exactly what is still owed and by whom.\nWould a 15-minute call next week be useful? I can show you how it would work with your own claims.',
  E'Version A, busy clinics and labs, money between restocks\nSubject: [clinic]''s idle cash\nHi [first name or "[clinic] team"],\nI saw that [clinic] [true detail, e.g. opened a second branch in Ikota].\nMoney set aside for restock, rent or salaries usually sits doing nothing until it is needed. Zome Treasury earns on it every day, can top itself up from the day''s takings each night, and puts it back in your Wallet the next business day when you ask.\nWould a 15-minute call next week be useful? I can show you how it would work for [clinic].')
where workspace_id = 'zome' and name = 'Outreach templates';

update skills set instructions = replace(replace(replace(instructions,
  E'One thing that may help whether or not we ever work together: a month-end check that catches most lost HMO money.\n1. Every claim recorded, with its approval code where one was needed.\n2. Each HMO''s batch sent and marked as sent, with the date.\n3. Every payment recorded against the batch it settled.\n4. Every queried or part-paid claim on a follow-up list, with a name and a date.\nZome keeps all four in one place.',
  E'One thing that may help whether or not we ever work together: an end-of-day check that catches most lost counter money.\n1. Every payment taken today matched to a patient and a service.\n2. Every transfer confirmed in the account, not just on the patient''s phone.\n3. Cash counted and recorded against the till.\n4. Anything not matched on a list, with a name and a date.\nZome does the first two for you.'),
  E'(For a pharmacy, or a clinic without HMO patients, swap the checklist for one practical line about patients paying on the day.)',
  E'(For a pharmacy, swap the checklist for one practical line about patients paying on the day.)'),
  'or getting a clearer view of HMO claims,',
  'or earning on money you don''t need yet,')
where workspace_id = 'zome' and name = 'Follow-up templates';

update skills set instructions = replace(instructions, '("hmo claims", "card payments")', '("idle cash", "card payments")')
where workspace_id = 'zome' and name = 'Cold email';

update skills set instructions = replace(instructions, '(new branch, takes HMO patients, card payments mentioned)', '(new branch, card payments mentioned, several services)')
where workspace_id = 'zome' and name = 'Prospecting';

update skills set instructions = replace(replace(instructions,
  'to its first payment or first claim on Zome', 'to its first payment on Zome'),
  '(paid faster, claims handled)', '(paid on the day, idle cash earning in Treasury)')
where workspace_id = 'zome' and name = 'Onboarding';
