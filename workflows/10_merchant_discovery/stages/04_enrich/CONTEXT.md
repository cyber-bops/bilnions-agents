# 04_enrich — read the candidate's own website

Status: contract  
Parent workflow: `../../CONTEXT.md`

## One job

Add public email and phone details from a candidate's own website, with
provenance. This stage is optional and bounded.

## Inputs

- Working: `discovery_candidates.website`, `raw`.
- Reference: `references/normalise-dedupe.md`, `_shared/governance.md`.
- Do not load: pages unrelated to the candidate, login-only content.

## Process

1. If there is no website, skip; record `no_website`.
2. Fetch the home page and, at most, the contact/about pages, with a short
   timeout.
3. Extract public email addresses and phone numbers from the page text.
4. Record each new value as a `contact_evidence` row with `source = website`,
   `method = page_extract`, confidence, and date.
5. Fill only missing candidate/contact fields; never overwrite a non-empty
   value.

## Outputs

- `contact_evidence` rows.
- Filled `email`/`phone` where the site supplied them.
- `run_events`: `candidate_enriched` or `candidate_enrich_failed`.

## Check

- Every new field has source, method, confidence, and date.
- No value was invented or guessed from the business name.
- Reads are bounded (a few pages per candidate).

## Evidence and unknowns

- A public address on the site is a sourced finding, not a verified mailbox.
- If the site is down or blocks the read, the field stays unknown.

## Failure and recovery

- Page fails: record the failure; keep the listing data.
- Timeout: skip the page; do not retry more than once.
- Ambiguous address (for example a webmaster address): keep it as evidence but
  do not promote it to the primary contact email without a person's review.

## Human approval

None for reading. A person may edit the contact later.
