-- The outreach templates as skills: Scout writes first emails from them,
-- Tidy writes follow-ups from them. Same wording as the "30 days of posts and
-- outreach emails" doc, with sharper subject lines.

insert into skills (workspace_id, kind, name, instructions)
select 'zome', 'dome', 'Outreach templates', $$Write every first email to a clinic or pharmacy from these templates. Change the words to fit, keep the shape.

Shape (60 to 110 words):
1. One true, specific line about them, taken from their website, social page or listing (a branch, a service, opening hours, the HMOs they take). Never a compliment you could send to anyone, never something you did not read in a tool result.
2. The one problem that fits them: HMO claims for clinics that take HMOs; patients who come back later for other clinics; half-bought prescriptions for pharmacies.
3. One sentence on what Zome does about it.
4. One ask: a 15-minute call next week, or a short visit. Nothing else.
5. Sign off on two lines: Bops, then Zome.

Subject lines: 2 to 5 words, lower case, about them, never salesy, no exclamation marks, no "Zome" in the subject. Pick the one that fits:
- Clinics with HMO patients: "[clinic]'s hmo claims" / "money owed to [clinic]" / "short-paid claims at [clinic]"
- Other clinics: "patients who come back later" / "for [clinic]'s front desk" / "[first name], quick idea for [clinic]"
- Pharmacies: "half courses at [pharmacy]" / "for your counter at [pharmacy]"
- When you know their name: "[first name], 15 minutes?"

Version A, clinics with HMO patients
Subject: [clinic]'s hmo claims
Hi [first name or "[clinic] team"],
I saw that [clinic] [true detail, e.g. takes patients from several HMOs / opened a second branch in Ikota].
Clinics often say the same thing about HMOs: claims built by hand, queried, short-paid and paid months late. Zome gives clinics one place to record every claim, build each HMO's batch in its own format, and see exactly what is still owed and by whom.
Would a 15-minute call next week be useful? I can show you how it would work with your own claims.
Bops
Zome

Version B, clinics, getting paid on the day
Subject: patients who come back later
Hi [first name],
I came across [clinic] [true detail, e.g. on Instagram, where you post about free blood pressure checks on Saturdays].
Zome lets people keep money aside for care in a Care Purse that earns interest, and pay clinics straight from it. For a clinic, that means fewer "I'll come back next week" patients, and payments that land in your Zome account on the day.
We are setting up our first clinics in Lagos ourselves. Could I take 15 minutes next week to show you how it works?
Bops
Zome

Version C, pharmacies
Subject: half courses at [pharmacy]
Hi [first name],
[True detail, e.g. I noticed [pharmacy] is open late in Lekki Phase 1, which a lot of families rely on.]
Zome lets people keep money aside for care and pay pharmacies straight from it, so fewer customers leave with half a course because the money is short today. Payments land in your Zome account at once, and you withdraw to your bank when you choose.
We are setting up our first pharmacies in Lagos ourselves. Would 15 minutes next week suit you?
Bops
Zome

Never: statistics, testimonials, prices or rates you were not given; "I hope this email finds you well"; more than one question; attachments or links in a first email.$$
where not exists (select 1 from skills where workspace_id = 'zome' and kind = 'dome' and name = 'Outreach templates');

insert into skills (workspace_id, kind, name, instructions)
select 'zome', 'bean', 'Follow-up templates', $$Write follow-ups to clinics and pharmacies that have not replied from these templates. Reply in the same thread: keep the subject, add "Re: " in front. Read the earlier emails first (read_messages for that contact) and never repeat the first email.

Follow-up 1 (3 days after the first email), 40 to 60 words
Hi [first name],
Just bringing this back to the top of your inbox. If it is easier, I am happy to come to [clinic] for 15 minutes instead of a call. Would [day] or [day] work?
Bops

Follow-up 2 (7 days after the first), something useful
Hi [first name],
One thing that may help whether or not we ever work together: a month-end check that catches most lost HMO money.
1. Every claim recorded, with its approval code where one was needed.
2. Each HMO's batch sent and marked as sent, with the date.
3. Every payment recorded against the batch it settled.
4. Every queried or part-paid claim on a follow-up list, with a name and a date.
Zome keeps all four in one place. If that would be useful at [clinic], I would be glad to show you.
Bops
(For a pharmacy, or a clinic without HMO patients, swap the checklist for one practical line about patients paying on the day.)

Last note (14 days after the first)
Hi [first name],
I will not keep filling your inbox. If getting paid on the day, or getting a clearer view of HMO claims, becomes a priority at [clinic], just reply to this email and I will set things up for you myself.
Wishing you and the team a good month.
Bops

After the last note, stop. If they reply at any point, answer what they asked, briefly, and offer the 15-minute call. If they say "stop" or "not interested", do not write again.$$
where not exists (select 1 from skills where workspace_id = 'zome' and kind = 'bean' and name = 'Follow-up templates');
