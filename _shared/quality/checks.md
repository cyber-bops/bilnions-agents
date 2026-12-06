# Output checks

Status: reviewed  
Last reviewed: 2026-12-06

## Every output

- **Schema.** Required fields are present and typed. No `undefined` or `null`
  where the contract requires a value.
- **Scope.** The output belongs to the current workspace and run. No cross-tenant
  record.
- **Evidence.** Every material fact is a known fact, a sourced finding, an
  inference labelled as such, or an unknown. Every sourced finding names a
  source and a date.
- **No invention.** No contact, email, phone, figure, testimonial, or event
  appears without a supporting record.
- **Verification vocabulary.** `verified` is used only after a deterministic
  mailbox or endpoint check. `domain_verified` and `syntax_valid` are not
  `verified`.
- **Budget.** The output was produced within the run's turn, tool-call, token,
  and wall-clock budgets, or the run says explicitly which budget stopped it.
- **Plain language.** No tool names, function names, error codes, JSON, or
  backticks in a user-facing answer.

## Contact and discovery output

- `business` is present; `area` and `source` are recorded.
- Email is normalised and syntax-valid before it is saved.
- Phone is normalised; an invalid number is left out, not stored as if valid.
- Website is stored as found; reachability is a separate status.
- Every saved field has a `contact_evidence` row with source, method, and
  observation date.
- A duplicate is linked or marked, not deleted.
- No candidate is marked `verified`.

## Outreach output

- The recipient is a saved contact with an email.
- The contact is not on the do-not-contact list.
- No duplicate pending approval exists for the same contact and purpose.
- The email has one clear ask and is within the length guidance.
- The opening line is specific and true, or it is removed.
- Auto-send, if used, passes the verified-email gate in code.
- A declined or expired approval is never sent later.

## Report output

- The first sentence says what was found or done.
- Numbers have units and a source or date.
- A comparison uses a table when it helps.
- The last line says what happens next.
- What could not be confirmed is stated plainly.

## Failure output

- The run status is truthful (`failed`, `done`, `waiting`, `stopped`).
- The saved work is described.
- The next step is concrete.
- No fake success, no invented completion, no silent truncation.
