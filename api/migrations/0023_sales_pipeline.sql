-- The merchant sales strategy (December 2026): the pipeline's stages, the
-- strategy as a skill every agent reads, and the weekly corridor rhythm for
-- Scout (find and write) and Tidy (review the pipeline against Zome).
-- Safe to run more than once; a schedule or task the person changed is kept.

-- stages: New -> Sourced, Replied -> Conversation; later stages follow Zome's
-- own record (signed up, verified, first payment, active, Treasury)
update contacts set stage = 'Sourced' where stage = 'New';
update contacts set stage = 'Conversation' where stage = 'Replied';
alter table contacts alter column stage set default 'Sourced';

insert into skills (workspace_id, kind, name, instructions)
select 'zome', null, 'Merchant sales strategy', $$How Zome wins merchants. Read it before planning prospecting, outreach, follow-ups or a pipeline report.

Who first: community pharmacies, then diagnostic labs, then private clinics with 1 to 3 doctors. Hospitals and chains later.

Corridors: work one 2 km area at a time and sign a clinic, a lab and 3 to 5 pharmacies there. Rotation: Yaba, Surulere, Ikeja, Lekki Phase 1. Report clusters ("Yaba: 1 clinic, 1 lab, 4 pharmacies within walking distance").

The offer, in this order: paid the moment the patient approves with their PIN (no POS, no transfer to check); idle cash earns yield in Treasury, which has its own account number and auto-invests nightly; Care Fund deposits paid straight to the merchant. A launch offer only if the person has set one (ask_owner once). Never quote a rate or a fee you were not given.

Channels: field visits by a person carry the plan; you support them. Lead lists come from OpenStreetMap, Google, the businesses' own sites and public registries (HEFAMAA accredited facilities, PCN registered premises, MLSCN registered labs). Associations (ACPN, AGPMPN, Guild of Medical Directors, AMLSN), B2B pharmacy suppliers and events are the person's to approach: draft for them, never send to an association or a partner yourself.

Pipeline, and what moves a contact (set_stage, only with the evidence in hand):
Sourced: saved with address and a way to reach them.
Contacted: we wrote, called or visited.
Conversation: the owner or decision maker engaged (a reply, a meeting).
Signed up: the business appears in Zome (zome_businesses).
Verified: Zome shows it active.
First payment: Zome shows a real patient payment.
Active: several payments a week, 4 weeks running.
Treasury: money in Treasury or auto-invest on.
Not interested: they said no. Never write to them again unless they write first.

What we count each week: first payments, days from sign-up to first payment, contacts moved per stage. A sign-up with no payment is still a lead. Never report sign-ups, replies or meetings as adoption.

Objections: "We have POS": keep it; Zome is for patients paying from savings or family, with no hardware. "Patients don't use Zome": it works today as a better way to take payment, and each patient who pays becomes a user. "Licensed? Where is my money?": licensed payment partners hold it; Zome is not a bank; withdraw to your bank any time. "Cost?": the launch offer, then the fee shown before each withdrawal.$$
where not exists (select 1 from skills where workspace_id = 'zome' and name = 'Merchant sales strategy');

-- Scout: this week's corridor, found and written to, on weekday mornings
update agents set
  schedule = 'Weekdays at 08:30',
  standing_task = 'Work this week''s corridor from the Merchant sales strategy (rotation by week of the year: Yaba, Surulere, Ikeja, Lekki Phase 1). On Monday, start discovery there for community pharmacies, diagnostic labs and private clinics. Every weekday, check discovery, save the new businesses, and draft a short first email to each one with a public email, leading with getting paid on the spot. Mark each one you write to as Contacted. End with the corridor''s cluster report and what a person should visit in person this week.'
where workspace_id = 'zome' and kind = 'dome'
  and standing_task = 'Find private clinics, hospitals and pharmacies in Lagos that are not yet contacts, save them, and draft a short first email to each one that has an email address.';

-- Tidy: the weekly pipeline review, against Zome's own record
update agents set
  schedule = 'Fridays at 16:00',
  standing_task = 'Review the merchant pipeline. Read the contacts by stage and Zome''s businesses; move each contact that Zome now shows as signed up, verified, paying or using Treasury to that stage (set_stage, with the reason). Then report: first payments this week, the median days from sign-up to first payment, how many moved per stage, and the five businesses most stuck (signed up but no payment longest), each with the one next step and who should take it.'
where workspace_id = 'zome' and kind = 'bean' and standing_task = '';
