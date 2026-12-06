# 20_merchant_research — understand a saved merchant

Status: contract  
Owner: Growth  
Last reviewed: 2026-12-06  
Version: 1

## Purpose

Understand a saved merchant before outreach: what it does, where it operates,
how it takes payment, whether it mentions HMO or insurance, and what is still
unknown. Research only; it does not draft or send.

Supported task types: research one saved contact; refresh a stale contact;
prepare a short brief before outreach.

## Authority

Code and governance win. User instructions define which merchant and what to
find; this contract governs how the research is done and what may be claimed.

## Required inputs

- Working: a `contacts.id` in the current workspace, its fields, and existing
  `contact_evidence`.
- Reference: `_shared/governance.md`, `_shared/voice.md`,
  `_shared/quality/checks.md`, `knowledge/healthcare.md`.
- Do not load: unrelated contacts, other workflows' references, full prior
  transcripts.
- Constraints: workspace scope, agent allowlist, per-run budget, retention.

## Reference material to load

| Reference | Why | When |
|---|---|---|
| `_shared/governance.md` | Evidence and verification rules | Always |
| `_shared/voice.md` | Plain summary | Summary stage |
| `knowledge/healthcare.md` | Domain context | Reading findings |
| `_shared/quality/checks.md` | Output checks | Before finishing |

## Permitted tools and permissions

| Tool | Purpose | Risk | Side effects | Approval |
|---|---|---|---|---|
| `list_contacts` | Find the contact | low | read | none |
| `read_website` | Read its own site | low | read | none |
| `search_web` | Find current public facts | low | read | none |
| `search_socials` | Public social pages | low | read | none |
| `find_email` | Find a public email | low | read | none |
| `read_messages` | Read prior email | low | read | none |
| `verify_contact` | Deterministic checks | low | database + external read | none |
| `note` | Activity line | low | database | none |

`api/src/tools.ts` is authoritative.

## Execution stages

| Stage | Job | Output | Check |
|---|---|---|---|
| `01_select` | Load the contact and its evidence | working record | contact exists in this workspace |
| `02_read` | Read the site, search, social pages, prior email | sourced findings | each finding has a URL or record id |
| `03_extract` | Extract stable facts and open questions | research note fields | every claim is labelled fact/finding/inference/unknown |
| `04_verify` | Run deterministic checks | statuses + evidence | `verified` only with a provider |
| `05_summarise` | Write a short brief | `runs.answer` | no invented fact; unknowns stated |

Nothing moves to the next stage until the previous check passes.

## Expected outputs

- A research brief in `runs.answer`.
- New `contact_evidence` rows for any newly observed field.
- Updated verification statuses where a check ran.
- No outreach draft and no send.

## Validation criteria

- Every material claim is sourced or labelled unknown.
- No health, money, religion, or politics targeting.
- No contact detail is invented.
- A public email is not called verified.
- The brief is short, plain, and useful before a first email.

## Failure and recovery

- Site down: record it; use search and prior records; state the gap.
- No public information: say so; do not speculate.
- Ambiguous identity: keep both possibilities and ask a person.
- Stale attempt: the run fence prevents overwrite.

## Human approval

None for reads. Editing a contact field is a database write; a conflict is
recorded, not silently overwritten. Outreach is a separate workflow.

## Execution and cost budgets

- Turns: 20; tool calls: 40; wall clock: 20 minutes; tokens: agent monthly
  budget. Exceeding a budget is explicit and saves the work.

## Evaluation criteria and benchmark tasks

- A contact with a site and prior email: brief names the source of every fact.
- A contact with no site: brief says what is unknown instead of guessing.
- A contact with a name collision: brief flags it and does not merge.
- Unsupported-claim count: 0 in a passing brief.

## Open questions

- Which research fields are mandatory before outreach.
- Whether to cache a research note as a first-class record.
