-- Two more skills, condensed and adapted:
--   Natural writing, for every agent: from Conor Bronsdon's avoid-ai-writing
--   (github.com/conorbronsdon/avoid-ai-writing, MIT, © 2026 Conor Bronsdon).
--   LinkedIn posts, for Buzz: from Sergey Bulaev's linkedin-skills
--   (github.com/sergebulaev/linkedin-skills, MIT, © 2026 Sergey Bulaev).
-- Each is added once; edits on the Skills page are kept. Safe to re-run.

insert into skills (workspace_id, kind, name, instructions)
select 'zome', v.kind, v.name, v.instructions from (values
(null, 'Natural writing', $$Adapted from conorbronsdon/avoid-ai-writing (MIT).
Everything you write for a person to send or read must sound like a capable human wrote it.
Never write:
- Chatbot leftovers: "I hope this helps", "Great question", "As an AI", knowledge-cutoff disclaimers.
- Vague authority ("experts believe", "studies show") without a named source a tool gave you.
- Inflated importance for ordinary things; generic closers ("The future looks bright").
- Words: delve, leverage, harness, robust, foster, landscape, holistic, multifaceted, streamline, elevate, empower, seamless, cutting-edge, game-changer, deep dive, "at the end of the day".
- Formula openings ("In today's fast-paced world", "In a world where", "Now more than ever") and "Let's" transitions.
- Transitions stacked for show: Moreover, Furthermore, Additionally.
- Contrast reveals ("It's not X, it's Y"), self-answered questions ("The result? ..."), staged candour ("Let's be honest", "Here's the thing"), forced contrarianism.
- Rules of three by habit, bold text sprinkled for emphasis, staccato fragment runs ("Simple. Fast. Done."), or em dashes in short pieces.
Do instead:
- Say the thing plainly with the verb ("we pay you the next day", not "the facilitation of next-day payment").
- Be specific only with facts you were given or a tool returned. Never invent a number, name, quote, date or experience to sound concrete.
- Keep the person's voice, stance and confidence when editing their text; fix only what is broken.
- Vary sentence length because the sentences differ, not to manufacture rhythm.$$),
('capsule', 'LinkedIn posts', $$Adapted from sergebulaev/linkedin-skills "linkedin-post-writer" (MIT).
- Before drafting, offer two or three different opening lines, each on a different fact or idea from the source.
- The hook must land in the first 210 characters (before "see more"). Line 1 is a statement or a number: never a question, never "Here's what/how", never "Stop X, start Y", never all caps.
- Length: about 900 to 1,300 characters unless the person asks otherwise. Blank lines between ideas; one or two sentences per paragraph.
- At most one contrast and one list of three in the whole post. No "The result?" or "Plot twist:" bridges. At most two standalone fragments.
- Include one concrete moment or real stake (a situation, a number, a decision), taken from what you were told. Never invent one.
- Never write the founder's opinion for them: if the source has no position, mark [MY TAKE] and ask.
- Mention Zome at most once, as the natural end of the story, not the pitch.
- No links in the body (suggest putting one in the first comment). 0 to 2 hashtags, at the end.
- Close with a specific question you would want answered; add a one-line P.S. only for a real follow-up.
- Avoid: "game-changer", "deep dive", "leverage", "fundamentally", "let that sink in", "tag someone who needs this", "comment X to get Y".
- Suggested posting window: Tuesday to Thursday, 7:30 to 9:00 Lagos time.$$)
) as v(kind, name, instructions)
where not exists (select 1 from skills s where s.workspace_id = 'zome' and s.name = v.name);
