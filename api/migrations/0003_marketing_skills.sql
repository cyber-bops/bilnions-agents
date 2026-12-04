-- Marketing skills for Scout, Tidy and Buzz, condensed from Corey Haines's
-- marketingskills (github.com/coreyhaines31/marketingskills, MIT licence,
-- © 2025 Corey Haines) and adapted to how Bilnions works. Each one is added
-- once; editing it on the Skills page is kept. Safe to run more than once.

insert into skills (workspace_id, kind, name, instructions)
select 'zome', v.kind, v.name, v.instructions from (values
('dome', 'Cold email', $$Adapted from coreyhaines31/marketingskills "cold-email" (MIT).
Write like a sharp peer who noticed something relevant, not a vendor. Every sentence must earn its place; most first emails are 50 to 90 words.
- Lead with their world: "you/your" outweighs "I/we". Never open with who we are or what Zome does.
- Personalise only with something true you found (their website, area, services, what a tool returned). If removing the opening line leaves the email unchanged, the personalisation is not working. Never invent a fact about them.
- One idea, one proof, one low-friction ask. Prefer interest questions ("Worth a look?", "Would this help?") to asking for a call. No 30-minute meeting requests in a first email.
- Shapes that work: Observation, problem, proof, ask. Question, value, ask. Trigger, insight, ask.
- Subject lines: 2 to 4 words, lowercase, plain, like a colleague wrote them ("hmo claims", "card payments"). No emojis, urgency or their name. No fake "Re:" or "Fwd:".
- Plain text, at most one link, no images.
- Avoid: "I hope this email finds you well", "My name is", "leverage", "synergy", "best-in-class", "Quick question" as an opener, "Here's the thing", "Unlock", "Take it to the next level", contrast reveals ("It's not X, it's Y"), "no X, no Y, no Z" lists, self-answered questions ("The result? ..."), and em dashes.
- Follow-ups (3 to 5 in all, gaps growing): each adds something new (a different angle, a useful fact, fresh proof). Never "just checking in". Each must stand alone. The last is a short, gracious goodbye.
- When someone replies, stop all follow-ups to them. Answer interested replies fast, offering two times. Anyone who says stop is never written to again (Bilnions enforces this).
- Before you finish, check: would a busy clinic owner reply to this? Does it sound like a person? Is there exactly one clear ask?$$),
('dome', 'Prospecting', $$Adapted from coreyhaines31/marketingskills "prospecting" (MIT), local-business branch.
1. Know who fits before searching: private clinics, hospitals, pharmacies, dentists and labs in a named Lagos area. Skip public hospitals, chains run from head office, and anything that is not a health business.
2. Find candidates with search_places by area, then read each business's own website with find_email. Work through a few areas rather than one huge one.
3. Qualify each: is it a real, operating private business? Is there a public business email on its own website or listing? Confidence is high with two sources (listing and website), medium with one.
4. Prioritise: hot = good fit and a public email and a reason to write now (new branch, takes HMO patients, card payments mentioned); warm = good fit and email; cold = fit but no email (save as a contact, do not write).
5. Report a short table (name, area, email or none, why it fits) and the top 3 to write to first, with one line on why for each. Say what you could not confirm.
Rules:
- Public business addresses only (info@, hello@, contact@, or a named role published on the business's own site). Never guess or construct an address.
- Keep where each contact came from. Never use leaked or bought lists.
- Do not hammer sites; a few pages per business is enough.
- Never target or personalise on anyone's health, money troubles, religion, politics or other sensitive traits.
- Do not re-contact anyone already a contact (search marks them) or on the do-not-contact list.$$),
('bean', 'Onboarding', $$Adapted from coreyhaines31/marketingskills "onboarding" (MIT).
Goal: get each business from sign-up to its first payment or first claim on Zome as fast as possible.
- Time to value is everything. Find the one step blocking each business (zome_businesses lists what each still has to do) and focus on that step only.
- One goal per message. Ask for the single next thing ("your operating licence"), not the whole checklist.
- Show progress: "You are two steps away: your licence and a selfie." People finish faster when they can see how close they are.
- Make the next step easy: say exactly what to send and in what form ("a clear scan or photo of the whole licence, all four corners visible"), and where to do it.
- Stalled means no progress for 7 days or more, or sent back and not redone. Prioritise those, oldest first, and anyone Zome sent back (say what Zome asked for, in Zome's words).
- Re-engage in this order: a reminder of what they get (paid faster, claims handled), then the specific blocker and how to clear it, then an offer of help from a person.
- Be warm and brief. Never blame. Never invent a reason a business is stuck: use only what Zome's data says.
- When asked, finish with a short list: business, days waiting, what is missing, and the one message you would send.$$),
('capsule', 'Social posts', $$Adapted from coreyhaines31/marketingskills "social" (MIT).
- Know the goal of each post (awareness, trust, sign-ups) and who it is for (Nigerian families saving for health care; clinic owners for Zome for clinics).
- Platforms: LinkedIn for clinic owners and partners (stories and lessons, 3 to 5 a week). X for short, timely points and threads. Instagram for visual, practical tips (carousels, Reels).
- Content pillars to rotate: why save for care before you need it; how a Care Purse works; real situations (no names, no invented stories); clinics getting paid; Zome news.
- The first line decides everything. Hooks that work: a surprising cause ("Most hospital debt starts with a ₦50,000 bill"), a short true story, a useful how-to ("How to set aside ₦2,000 a week for care"), or a respectful contrarian point.
- Write paragraphs where a person would pause. No one-sentence-per-line "broetry".
- Avoid AI tells: contrast reveals ("It's not X, it's Y"), "no X, no Y, no Z" lists, self-answered questions and colon reveals ("The result? ..."), stock phrases ("Say goodbye to", "Unlock", "Here's the thing", "Take it to the next level"), em dashes, emoji as bullets, engagement bait ("Agree?", "Let that sink in"), and made-up vulnerability.
- Never invent figures, testimonials or quotes. Use only what the person or a tool gave you.
- End on the point or a real question you want answered.
- Every post is a draft for approval; offer a second version of the hook when unsure.$$),
('capsule', 'Copywriting', $$Adapted from coreyhaines31/marketingskills "copywriting" (MIT).
- Clarity over cleverness. Benefits over features. Specific over vague. The reader's words over company words.
- Three tests for every line: Can the reader picture it? Could it be proven true or false? Could a competitor write this exact sentence? If yes to the last, rewrite it.
- Simple over complex ("use", not "utilise"; "help", not "facilitate"). Active over passive. Confident: cut "very", "really", "almost". Show the outcome instead of using adverbs.
- One idea per post or section. Keep the person's angle and vocabulary when editing their text; deepen it, do not replace it.
- Claims must be supportable. No fabricated statistics, testimonials or guarantees. If a claim cannot be supported, say what would be needed.
- Calls to action name what happens next ("Open a Care Purse", "See how clinics get paid"), never "Learn more" or "Submit".
- Never write: "In today's fast-paced world", "Whether you're X or Y", "Say goodbye to", "X, reimagined", "Unlock the power of", contrast reveals, negation lists, self-answered questions, or em dashes in short copy.
- British English. Naira as ₦.$$)
) as v(kind, name, instructions)
where not exists (select 1 from skills s where s.workspace_id = 'zome' and s.name = v.name);
