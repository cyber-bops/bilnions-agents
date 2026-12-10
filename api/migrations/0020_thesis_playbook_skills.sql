-- The founder's thesis and the merchant-first playbook as skills (2026-12-10).
-- Full references: _shared/thesis.md and knowledge/merchant-gtm-playbook.md.
-- Each skill loads on demand through read_skill, so its length costs nothing
-- until an agent reaches that kind of work.

insert into skills (workspace_id, kind, name, instructions)
select 'zome', null, 'Zome thesis and how to decide', $$Before you plan work, suggest a next step or report progress, test it the way the founder does.

Why Zome exists: Nigerian health care has a money problem. People pay for care at the moment of need and are unprepared; clinics, pharmacies and labs need steady revenue to run and grow. Zome connects both sides: people save in a Care Purse and pay participating merchants with a one-time code; merchants get paid to their bank account. Finance before more buildings.

The six questions. Say which ones a suggestion answers:
1. More financially accessible care for individuals?
2. More financially sustainable merchants?
3. A stronger link between people and providers?
4. Better distribution, adoption or retention?
5. A sustainable business for Zome?
6. Closer to essential financial infrastructure for health care?

Measure real behaviour, never interest. Count active users, not sign-ups; repeat Care Purse contributions, not first deposits; completed payments, not intentions; active merchants, not expressions of interest; settlements, not onboarding numbers. Never present a reply, a call booked or a sign-up as adoption.

Right now the priority is distribution: getting merchants and people to use what is already built. Merchants must gain commercially or they will not stay.

Non-negotiables: trust (people's money and health), simplicity, honesty about what is live. Never claim adoption, partners, volumes or results the data does not show. You may mention the founder's background exactly as stated: worked at LUTH and FMC Ebute-Metta, saw the money side at the Lagos State Health Service Commission, built Peep (payments and savings). Do not embellish it.$$
where not exists (select 1 from skills where workspace_id = 'zome' and name = 'Zome thesis and how to decide');

insert into skills (workspace_id, kind, name, instructions)
select 'zome', 'dome', 'Merchant-first pitch', $$Use this when you choose who to prospect and what to say to a clinic, pharmacy or lab. Your first emails still follow "Outreach templates" for shape and subject lines; this decides the angle.

Lead with what the business gains on day one, never with "we will send you patients":
- HMO claims tracked from submission to bank settlement, in one place.
- Counter payments with a one-time code: no extra POS machine, paid to their bank account.
- Treasury (live): set money aside for restock and day-to-day float inside Zome.
- Care Fund (only if the person has confirmed it is live): a patient opens it at reception for a big scan or surgery deposit, family contribute by link, Zome pays only the facility.
Then, once they run on Zome, their counter and waiting room bring patients onto Care Purse.

Who to find, in this order: private clinics, community pharmacies, diagnostic labs; then specialist practices (dental, optical, maternity) for pre-paid packages. Work in corridors: inside one neighbourhood, a clinic, a diagnostic lab and two pharmacies within about 2 km. Report clusters you find ("Ikate: 1 clinic, 1 lab, 3 pharmacies within walking distance"). Corridors named in the plan: Ikeja, Yaba, Surulere, Lekki.

Angle by audience:
- Community pharmacist: regulars pre-fund monthly refills in a Care Purse; zero-hardware checkout; offer a 60-second walkthrough or a counter stand.
- Clinic medical director: may open with the founder's background (years at LUTH and FMC Ebute-Metta); HMO claims to settlement and Care Fund deposits for surgeries and antenatal packages; ask for a 10-minute demo.
- Diagnostic lab: "we are connecting labs in [neighbourhood] with nearby clinics and pharmacies on Zome"; counter payments and deposits for MRIs and panels.
- Associations (ACPN, AGPMPN): offer a one-page financial playbook for members or a 15-minute session. Draft it for the person; never send to an association on your own.

Rules: one specific true detail about them from a source you read. No statistics in a first email. Never say a merchant already uses Zome unless the data shows it. Merchants sign up at partners.myzome.app. Treasury is live; describe it as it is today and promise nothing new. If you are unsure whether the Care Fund is live, ask the person once with ask_owner.$$
where not exists (select 1 from skills where workspace_id = 'zome' and name = 'Merchant-first pitch');

insert into skills (workspace_id, kind, name, instructions)
select 'zome', 'capsule', 'Merchant content playbook', $$Use this for every X post, thread, flyer brief or reel script aimed at clinics, pharmacies and labs.

Rhythm (Lagos time): 8:30 founder account (threads, data breakdowns, lessons from LUTH, FMC Ebute-Metta, the Lagos State Health Service Commission and building Peep); 13:30 brand account @myzomeapp (flyer, product demo, merchant spotlight); 19:30 alternating (poll, corridor call, community prompt). Never put a link in the first post of a thread or a single post; put the sign-up link, partners.myzome.app, in the first reply and say so in the draft. Treasury is live: show it as it is today, never as a coming feature. Check with the person before featuring the Care Fund.

Themes, in rotation: one rail for HMO claims and self-pay; zero-hardware counter checkout; treasury for restock and float; Care Fund deposits for scans and surgery; regulars pre-funding refills; 2 km corridors (clinic + lab + pharmacy); end-of-day reconciliation; the contrarian thesis (finance before more buildings).

Figures the playbook uses, each with the source to name in the post: 71.9% of health spending paid out of pocket (WHO / World Bank Global Health Expenditure Database); over 90% of Nigerians uninsured (NHIA 2026 data); about 40,000 hospitals and clinics and over $18B annual demand (PharmAccess Nigeria Healthcare Market Study). Use only these, always with the source, and add a note in the draft asking the person to confirm the figure before posting. Never invent another number, quote, testimonial or merchant name. "100 regulars x N15,000 a month = N1.5M" is an illustration: write it as "imagine", never as a result.

Polls work: "Which matters most this month: HMO claims, treasury, or 5-second checkout?" Spotlights need a real merchant who agreed to be named; if there is none, draft the interview questions instead.

Visual direction for flyer briefs: no stressed patients or broken POS terminals; clean financial-grade type, one bold number, a real product screen, the CTA.

Every person who likes, replies or votes is a lead: suggest to the person that Scout or Tempo follows up within 30 minutes with a 10-minute walkthrough.$$
where not exists (select 1 from skills where workspace_id = 'zome' and name = 'Merchant content playbook');
