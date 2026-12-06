# 05_verify — deterministic verification

Status: contract  
Parent workflow: `../../CONTEXT.md`

## One job

Run the deterministic checks and record exactly what they prove.

## Inputs

- Working: `contacts.email`, `phone`, `website`; `contact_evidence`.
- Reference: `references/verification.md`, `_shared/governance.md`.
- Do not load: model opinions about the contact.

## Process

1. Email: syntax check; if valid, DNS MX over HTTPS.
2. Phone: syntax check against Nigerian and international shapes.
3. Website: a bounded GET; any non-5xx response is `reachable`.
4. Write the statuses and a dated evidence row for each check.
5. If a mailbox provider is configured, run it; otherwise never set `verified`.

## Outputs

- `contacts.email_status`, `phone_status`, `website_status`.
- `contacts.last_verified_at`, `email_verified_at` when appropriate.
- `contact_evidence` rows with `source = dns` or `website`, `method`, date.

## Check

- Every status is in the declared vocabulary.
- `verified` appears only when a deterministic mailbox/endpoint check ran.
- `syntax_valid` and `domain_verified` are not presented as `verified`.
- A failed check leaves the prior status and records that it could not run.

## Evidence and unknowns

- A DNS MX result proves the domain accepts mail, not that the mailbox exists.
- A reachable site proves the host answered, not that the business owns it.
- If the check could not run, say so; do not mark the field invalid.

## Failure and recovery

- DNS or site timeout: keep the prior status; record `check_unavailable`.
- No provider configured: stop at `domain_verified`.
- Retry: none for DNS/website in this stage; a later run may check again.

## Human approval

None. Verification is a read plus a database write. Auto-send still requires
the verified-email gate in code.
