# Verification

Status: reviewed  
Last reviewed: 2026-12-06  
Applies to: stages `04_fill` and `05_report` (checks run inside the engine)

## Purpose

Say exactly what a check proves. A model finding a value is not verification.

## Email

| Status | How it is reached | What it proves |
|---|---|---|
| `found` | seen in a listing or page | the value appeared |
| `syntax_valid` | passes the email format check | the shape is plausible |
| `domain_verified` | the domain has an MX record (DNS over HTTPS) | the domain accepts mail; not that the mailbox exists |
| `verified` | a configured mailbox provider confirms the mailbox | the mailbox exists (and may belong to the business) |
| `bounced` | a provider reports a bounce | delivery failed |
| `invalid` | fails the format check | not a usable address |

No mailbox provider is configured today. The runtime therefore stops at
`domain_verified` and never sets `verified`.

## Phone

| Status | How it is reached |
|---|---|
| `found` | seen in a listing |
| `syntax_valid` | matches a Nigerian or international number shape |
| `verified` | a deterministic check confirmed the number (not implemented) |

## Website

| Status | How it is reached |
|---|---|
| `found` | seen in a listing |
| `reachable` | the host answered with a non-5xx response |
| `verified` | a deterministic ownership check confirmed it (not implemented) |

Reachability is not ownership. A parked domain can answer.

## Rules

- A status change records evidence: source, method, confidence, date.
- A failed check leaves the prior status and records that the check could not
  run; it does not invent a negative result.
- Auto-send requires `email_status = 'verified'` and a known `email_source`.
- `domain_verified`, `syntax_valid`, and `found` never authorise auto-send.
