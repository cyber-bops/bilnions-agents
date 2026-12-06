# 03_normalise — compute exact-match keys

Status: contract  
Parent workflow: `../../CONTEXT.md`

## One job

Compute stable normalised keys for each candidate without changing the raw
values.

## Inputs

- Working: `discovery_candidates.name`, `email`, `phone`, `website`, `area`.
- Reference: `references/normalise-dedupe.md`.
- Do not load: contacts unrelated to this job.

## Process

1. Trim and collapse whitespace.
2. Name: lowercase, keep `a-z0-9` only.
3. Domain: lowercase host; strip scheme, `www.`, path, port, trailing dot.
4. Phone: digits only; map `+234`/`234` to a leading `0`.
5. Email: lowercase and syntax-check. An invalid email is not promoted; keep
   the raw value on the candidate.
6. Build a `dedupe_key` from the strongest available signal: source ref, then
   email, then domain, then phone, then name+area.

## Outputs

- `discovery_candidates.normalised_name`, `normalised_domain`,
  `normalised_phone`, `dedupe_key`.
- `run_events`: `candidate_normalised` (count only).

## Check

- Keys are reproducible from the raw value.
- A missing value produces `null`, not an empty string.
- An invalid email is not written to `contacts.email`.

## Evidence and unknowns

- The raw value remains the evidence.
- Normalisation is a transformation, not a verification.

## Failure and recovery

- A value that cannot be normalised stays `null`; the raw value is kept.
- No retry: normalisation is local and deterministic.

## Human approval

None.
