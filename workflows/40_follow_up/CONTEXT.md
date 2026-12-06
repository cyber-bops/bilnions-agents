# 40_follow_up — follow up without nagging

Status: contract  
Owner: Growth  
Last reviewed: 2026-12-06  
Version: 1

## Purpose

Follow up on conversations that have not replied, and stop on reply, stop
request, or do-not-contact. Each follow-up adds something new and stands alone.
It never sends without approval.

Supported task types: find due follow-ups; draft a follow-up; stop a sequence
after a reply.

## Authority

Code and governance win. User instructions define the window and tone; this
contract governs eligibility, content, and the approval gate.

## Required inputs

- Working: `messages`, `contacts.stage`, `contacts.last_touch_at`, the prior
  thread, and the contact's evidence.
- Reference: `_shared/governance.md`, `_shared/voice.md`,
  `_shared/company.md`, the seeded cold-email skill, `_shared/quality/checks.md`.
- Constraints: DNC, reply/stop, maximum follow-ups, per-run budget.
- Do not load: unrelated contacts, full discovery payloads.

## Reference material to load

| Reference | Why | When |
|---|---|---|
| `_shared/governance.md` | DNC, approval, stop rules | Always |
| `_shared/voice.md` | Follow-up voice | Draft |
| `_shared/company.md` | What may be claimed | Draft |
| Seeded skill "Cold email" | Follow-up shapes and gaps | Draft |

## Permitted tools and permissions

| Tool | Purpose | Risk | Side effects | Approval |
|---|---|---|---|---|
| `read_messages` | Check the thread and reply state | low | read | none |
| `list_contacts` | Find due contacts | low | read | none |
| `draft_email` | Create the approval row | medium | approval row | required |
| `read_skill` | Read the playbook | low | read | none |
| `read_workflow` | Read this contract | low | read | none |

`api/src/tools.ts` is authoritative. No tool here sends.

## Execution stages

| Stage | Job | Output | Check |
|---|---|---|---|
| `01_due` | Find threads due for a follow-up | candidate list | last touch and gap rules pass |
| `02_thread` | Check for reply, stop, or DNC | eligible thread | no reply, no stop, not DNC |
| `03_draft` | Write a follow-up that adds something new | `approvals` row | stands alone; not "just checking in" |
| `04_self_check` | Check claims, voice, duplicate | pass/fail | no unsupported claim; no duplicate |
| `05_review` | Second pair of eyes | fixed draft or pass | valid JSON; no invented defect |
| `06_approval` | Wait for a person | `status = waiting` | no send before approval |

Nothing moves to the next stage until the previous check passes.

## Expected outputs

- Pending `approvals` rows for eligible threads.
- A plain answer naming who is due and who was skipped, with the reason.
- No message is sent before approval.

## Validation criteria

- No follow-up after a reply, a stop request, or a DNC match.
- Gaps between follow-ups grow; the maximum count is respected.
- Each follow-up adds a new angle, fact, or proof.
- Each stands alone; no "just checking in".
- No invented fact or claim.
- The verified-email gate applies to any auto-send.

## Failure and recovery

- Ambiguous thread (a reply that may be auto-generated): skip and report.
- Provider down at send: record `failed` or `ambiguous`; do not retry blindly.
- Stuck `sending`: the recovery path reclaims it safely.
- Budget exceeded: stop and report what is pending.

## Human approval

- Required by default for every follow-up.
- Auto-send only under the explicit verified-email policy.
- A declined follow-up is not retried in the same sequence.

## Execution and cost budgets

- Turns: 20; tool calls: 40; wall clock: 20 minutes; tokens: agent monthly
  budget. Exceeding a budget stops and reports.

## Evaluation criteria and benchmark tasks

- A thread with a reply is skipped.
- A DNC contact is skipped before the draft.
- A follow-up with no new content is rejected.
- The maximum follow-up count is enforced.

## Open questions

- The default gap schedule and maximum count.
- Whether a reply from an auto-responder counts as a reply (current: treat as
  ambiguous, skip).
