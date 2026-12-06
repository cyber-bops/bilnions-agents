# 50_social_intelligence — research public content and draft posts

Status: contract  
Owner: Marketing  
Last reviewed: 2026-12-06  
Version: 1

## Purpose

Research public social content and current facts, find a useful angle, and
draft a post for approval. Publishing is manual. It does not invent stories,
figures, or testimonials, and it does not target people on sensitive traits.

Supported task types: research a topic; draft a LinkedIn, X, or Instagram post;
find a timely angle from public sources.

## Authority

Code and governance win. User instructions define the topic, audience, and
channel; this contract governs sourcing, claims, and the approval gate.

## Required inputs

- Working: topic, audience, channel, and any source facts the person supplied.
- Reference: `_shared/governance.md`, `_shared/voice.md`,
  `_shared/company.md`, `knowledge/healthcare.md`, `_shared/quality/checks.md`.
- Constraints: channel rules, no sensitive targeting, per-run budget.
- Do not load: unrelated contacts, private messages, discovery payloads.

## Reference material to load

| Reference | Why | When |
|---|---|---|
| `_shared/governance.md` | Claims, sensitive targeting, approval | Always |
| `_shared/voice.md` | Post voice and structure | Draft |
| `_shared/company.md` | What may be claimed | Draft |
| `knowledge/healthcare.md` | Domain context | Research |
| `_shared/quality/checks.md` | Output checks | Before review |

## Permitted tools and permissions

| Tool | Purpose | Risk | Side effects | Approval |
|---|---|---|---|---|
| `search_web` | Current facts and sources | low | read | none |
| `search_socials` | Public social pages | low | read | none |
| `read_website` | Read a source page | low | read | none |
| `draft_post` | Create the approval row | medium | approval row | required |
| `read_skill` | Read the social playbook | low | read | none |
| `read_workflow` | Read this contract | low | read | none |

`api/src/tools.ts` is authoritative. No tool here publishes.

## Execution stages

| Stage | Job | Output | Check |
|---|---|---|---|
| `01_brief` | Clarify topic, audience, channel, goal | brief | one audience and one goal |
| `02_research` | Find public, current facts with sources | sourced findings | every fact has a URL and date |
| `03_angle` | Choose one useful angle | angle + reason | no sensitive targeting; no invented story |
| `04_draft` | Write the post | `approvals` row | channel length; one point |
| `05_self_check` | Check claims, voice, AI tells | pass/fail | no unsupported claim |
| `06_review` | Second pair of eyes | fixed draft or pass | valid JSON; no invented defect |
| `07_approval` | Wait for a person | `status = waiting` | no publish before approval |

Nothing moves to the next stage until the previous check passes.

## Expected outputs

- A pending `approvals` row of type `post`.
- A short research note naming sources.
- No published post. Publishing remains manual.

## Validation criteria

- No invented fact, figure, testimonial, or quote.
- No health, money, religion, politics, or ethnicity targeting.
- The post fits the channel and has one point.
- The first line is a real hook, not engagement bait.
- No AI tells or stock phrases.
- Publishing requires a person.

## Failure and recovery

- Source down: report it; do not invent the fact.
- No source for the angle: ask for one, or choose a different angle.
- Review unavailable: keep the draft pending; do not auto-approve.
- Budget exceeded: stop and report what is pending.

## Human approval

- Required for every post.
- Publishing is manual; there is no auto-publish path.
- A declined post is not published later.

## Execution and cost budgets

- Turns: 20; tool calls: 40; wall clock: 20 minutes; tokens: agent monthly
  budget. Exceeding a budget stops and reports.

## Evaluation criteria and benchmark tasks

- A post with an unsupported figure is caught.
- A post that targets a sensitive trait is rejected.
- A clean post passes without invented review notes.
- A source-down task reports the gap instead of inventing.

## Open questions

- Approved claims and proof points for each audience.
- Whether a content calendar is a separate workflow.
