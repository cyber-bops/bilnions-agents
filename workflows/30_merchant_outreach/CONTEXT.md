# 30_merchant_outreach — draft a first email for approval

Status: contract  
Owner: Growth  
Last reviewed: 2026-12-06  
Version: 1

## Purpose

Draft a short, specific first email to a saved contact and put it in the
approval queue. It never sends. Discovery and research do not create outreach
automatically; this workflow is selected on purpose.

Supported task types: draft a first email to one or a small set of saved
contacts; rewrite a draft after review; draft a team-facing recommendation.

## Authority

Code and governance win. User instructions define who and what to write; this
contract governs personalisation, checks, and the approval gate.

## Required inputs

- Working: `contacts.id`, business, email, area, website, evidence, stage.
- Reference: `_shared/governance.md`, `_shared/voice.md`,
  `_shared/company.md`, the seeded cold-email skill, `_shared/quality/checks.md`.
- Constraints: do-not-contact, daily draft limit, duplicate pending draft,
  per-run budget.
- Do not load: unrelated contacts, full discovery raw payloads, other
  workflows' references.

## Reference material to load

| Reference | Why | When |
|---|---|---|
| `_shared/governance.md` | DNC, approval, verified-email gate | Always |
| `_shared/voice.md` | Email voice and structure | Draft |
| `_shared/company.md` | What may be claimed | Draft |
| `_shared/quality/checks.md` | Output checks | Before review |
| Seeded skill "Cold email" | Detailed email playbook | Draft |

## Permitted tools and permissions

| Tool | Purpose | Risk | Side effects | Approval |
|---|---|---|---|---|
| `list_contacts` | Select the contact | low | read | none |
| `read_messages` | Avoid duplicate contact | low | read | none |
| `read_website` | Find a true, specific detail | low | read | none |
| `find_email` | Find a public email | low | read | none |
| `draft_email` | Create the approval row | medium | approval row | required |
| `draft_team_email` | Draft an internal recommendation | medium | approval row | required |
| `read_skill` | Read the full playbook | low | read | none |
| `read_workflow` | Read this contract | low | read | none |

`api/src/tools.ts` is authoritative. No tool here sends.

## Execution stages

| Stage | Job | Output | Check |
|---|---|---|---|
| `01_select` | Choose a contact with an email, not DNC, no pending draft | selected contact | all gates pass |
| `02_personalise` | Find one true, specific detail | opening line + source | the detail is in evidence or a page read this run |
| `03_draft` | Write the email | `approvals` row | one idea, one ask, length guidance met |
| `04_self_check` | Check claims, voice, DNC, duplicate | pass/fail | no unsupported claim; no AI tells |
| `05_review` | Second pair of eyes | fixed draft or pass | no invented defect; valid JSON |
| `06_approval` | Wait for a person | `status = waiting` | no send before approval |

Nothing moves to the next stage until the previous check passes.

## Expected outputs

- One pending `approvals` row per contact and purpose.
- A plain answer saying what is waiting and for whom.
- No `messages` row until approval.
- A declined or expired draft is never sent later.

## Validation criteria

- Recipient has an email; the address is not guessed.
- Recipient is not on the do-not-contact list.
- No duplicate pending draft for the same contact and purpose.
- The email has one clear ask and follows the length guidance.
- The opening line is specific and true, or it is removed.
- No invented fact, figure, testimonial, or claim.
- Auto-send, if enabled, requires `email_status = 'verified'` and a known
  `email_source`.

## Failure and recovery

- No email: stop; save nothing; report why.
- Provider down at send: record `failed` or `ambiguous`; never retry blindly.
- Stuck `sending`: the recovery path reclaims it safely.
- Review unavailable: keep the draft pending; do not auto-approve.
- Budget exceeded: stop drafting; report what is pending.

## Human approval

- Required by default for every email.
- Auto-send is allowed only when approvals are disabled for the agent **and**
  the verified-email gate passes.
- A person may approve as edited; the original is kept for learning.

## Execution and cost budgets

- Turns: 20; tool calls: 60; wall clock: 30 minutes; tokens: agent monthly
  budget. Exceeding a budget stops drafting and reports what is pending.

## Evaluation criteria and benchmark tasks

- `domain_verified` contact does not auto-send.
- DNC contact is refused before the approval row.
- Duplicate draft is refused.
- Seeded invented figure is caught and fixed.
- A clean draft passes without invented review notes.

## Open questions

- Which claims about HMO relationships are approved for outreach.
- Whether a second follow-up workflow should share this contract's checks.
