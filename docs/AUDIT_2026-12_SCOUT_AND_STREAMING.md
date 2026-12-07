# Audit: slow scout runs, empty results, and answers that do not appear

Scope: the run loop (`api/src/runner.ts`), the Groq adapter (`api/src/groq.ts`), the scout
tools (`api/src/tools.ts`, `tool-registry.ts`, `discovery.ts`), the stream route
(`api/src/api.ts`) and the dashboard driver (`web/src/api.ts`).

Evidence is from reading the code and from Groq's published limits. Nothing here was measured
against the live Worker, database or Groq account. Token figures below are estimates.

## The ceiling: Groq's free plan

Groq's free plan allows `openai/gpt-oss-120b` and `openai/gpt-oss-20b` 8,000 tokens a minute
and 200,000 a day (https://console.groq.com/docs/rate-limits).

Before this change one turn sent up to 6,500 tokens of input and reserved 1,500 for the reply:
8,000, a whole minute. Every turn after the first waited for the minute to roll over, so a
20-turn run took 20+ minutes, and the daily 200,000 allowed about two or three full runs.
`Busy` pauses of up to 120s (docs/AI_PLATFORM_AUDIT.md) are this limit, not a fault.

## Findings

| # | Problem | Effect | Fix |
|---|---|---|---|
| 1 | 1,500 tokens reserved for the reply on every turn, including turns that only call a tool | A tool turn cost the same minute-budget as a long answer | 1,200 on tool turns; a cut-off answer is continued once (`groq.ts`) |
| 2 | Up to 6 earlier runs re-sent in full on every turn | Thousands of tokens per turn, repeated 20 times | 3 runs, answers cut to 700 chars, one query not N+1 (`runner.ts`) |
| 3 | 60 memories in every prompt | Prompt bloat | 20, each cut to 220 chars |
| 4 | Model told to mark each plan step with `update_plan` | Each lone call is a whole turn (~5-7k tokens) that does no work | Told to call it alongside real tool calls, several at once |
| 5 | A second model call re-read every multi-step answer | 4-6k tokens and a slow extra step per run | Only for runs with drafts (`REVIEW_ALL=1` restores it) |
| 6 | `start_discovery` timed out at 15s, `check_discovery` at 10s, but one OpenStreetMap query can take 25s+ | The tool was reported as failed ("outcome unknown, do not repeat") while the job ran on unseen: "something without tangible result" | 60s; not retried; several queries per call, so a sweep is 1 turn instead of 3-5 |
| 7 | `read_website` then `find_email` fetched the same pages twice | Slow, wasted fetches | 10-minute page cache |
| 8 | The system prompt (5 database queries) was rebuilt on every turn and then discarded | Latency on every turn | Built on the first turn only |
| 9 | Plan and review each fetched Groq's model list with no timeout and no cache | A slow `/models` call froze the run | Cached 5 minutes, 8s timeout |
| 10 | Input budget 6,500 | Left no headroom under 8,000/min | 5,000 (`CONTEXT_INPUT_TOKENS` overrides) |
| 11 | A turn longer than the 90s lock lost its lock to the cron, which started a second turn; the first turn's answer was discarded when it tried to save | Tokens spent twice; the streamed answer shown, then vanished | The lock is renewed every 20s while a turn runs |
| 12 | A stopped or superseded turn kept its Groq call going | Tokens spent on an answer nobody would read | The turn's abort signal now reaches the Groq request and its stream |
| 13 | A stream that went quiet waited up to 90s; a broken stream failed the whole run | Hangs, lost answers | 30s stall watchdog; a broken stream pauses the run instead of failing it |

## Why a finished answer did not appear until Stop

1. The answer was only written to the database at the very end, after the review call. Anything
   that interrupted that window (Stop, a dropped connection, a review error) left the run with
   no answer. The answer is now saved first, and the review is best-effort and can no longer
   discard it.
2. The dashboard's driver treated any broken stream as final and stopped driving the run, and the
   effect that restarts it only re-fires when the run's id or status changes. The run then sat on
   "Working". The driver now asks the server what happened and carries on.
3. The turn's stream sent bytes only while the model wrote words. Tool work and Groq waits sent
   nothing, and proxies close silent connections at about 100s. The stream now sends a ping every
   10s and the client treats 60s of silence as dead.
4. If the browser tab closed mid-turn the Worker could cancel the turn. The turn is now registered
   with `waitUntil`.
5. A hidden tab pauses its timers, so a finished run stayed on "Working" until the next tick. The
   page now reloads on focus, visibility and reconnect.
6. A resumed run kept the previous attempt's answer on screen; it is now cleared.

I could not reproduce the exact failure on your deployment. 1-5 are all real ways to get your
symptom; 1 and 2 are the most likely.

## What to do next (not code)

- Move Groq to the Developer plan. Same models, much higher limits. At the prices in
  `model-registry.ts` a 100,000-token run costs a few cents. This removes the minute-long waits
  that no code change can remove on the free plan.
- Keep `start_discovery` as the scout's main tool for bulk work: it costs no model tokens.
- Watch `model_calls` (tokens_in per turn, latency) after deploying to confirm the drop.

## Behaviour changes to know about

- Plain answers are no longer re-read by a second model. Runs that leave drafts still are.
- Earlier conversation context is shorter (3 runs, 700 characters each).
- The scout is told to stop at about 10 solid leads unless asked for more.

## Tests

`api/test/efficiency.test.ts` covers the token reservation, review gating, one-time prompt build,
history cap, answer saved before review, a stop during review, abort before any Groq call, and the
batched thread query. The new answer-save and abort tests fail if their fix is removed.
One existing test compared a fixed test clock with the real clock; it now uses the test clock.
