# Company reference

Status: reviewed  
Last reviewed: 2026-12-10  
Owner: Zome  
Applies to: all workflows and agents

## Purpose

The stable, loadable description of Zome: what it sells, who it serves, and the
operating context an agent needs before doing work. It is not a pitch deck and
not runtime data. It does not replace the workspace brief stored in
`workspaces.brief`, which the person may edit; that brief is authoritative for
tenant-specific wording.

## Known facts

- **Zome** (`myzome.app`) helps Nigerian families save for health care with a
  **Care Purse**, a savings wallet for medical bills.
- **Zome for clinics** (`partners.myzome.app`) helps private clinics, hospitals
  and pharmacies take counter payments and grow money they don't need yet in
  Treasury. Zome retired HMO claims and billing on 2026-12-10; agents never
  pitch it.
- Zome is based in Lagos and works in Nigeria.
- Customer-facing writing is in British English. Emails are signed
  `Bops, Zome`.
- The product is used by two broad audiences: Nigerian families saving for care,
  and private health businesses that need payments handled and idle cash put
  to work.

Source: `api/migrations/0002_memory_threads.sql` (workspace brief);
`web/src/config.ts` (product and agent framing). Reviewed 2026-12-06.

## Positioning

Zome is not a lender and not an insurer. The Care Purse is a way to set money
aside before a bill arrives. For a clinic, Zome is a payments and Treasury
product, not a replacement for the clinic's own records or clinical judgement.

Agents must not claim that Zome provides medical advice, guarantees a claim
outcome, holds a licence it does not hold, or has a partnership it cannot
evidence.

## Audiences and what they care about

| Audience | What they want | What to avoid |
|---|---|---|
| Nigerian families | Predictable care costs, a simple way to save, no shame around money | Clinical advice, income assumptions, fear-based pressure |
| Private clinics, hospitals, pharmacies, labs | Paid on the day, idle cash earning, less admin | Pitching HMO claims (retired); quoting a rate not given |
| Zome's own team | Clear, sourced updates and decisions | Unsupported figures, activity that looks like progress |

## Boundaries

- Do not store contacts, emails, phone numbers, messages, run records, discovery
  candidates, or job state here. Those live in PostgreSQL.
- Do not copy the full product or pricing detail here. If a workflow needs a
  current figure, it must come from a database record or a named, dated source.
- Do not present an inference as a company fact.
- The workspace brief in `workspaces.brief` overrides generic wording when the
  two differ on tenant-specific language.

## Sources

| Source | Supports | Accessed |
|---|---|---|
| `api/migrations/0002_memory_threads.sql` | Care Purse, Zome for clinics, Lagos, British English, signature | 2026-12-06 |
| `web/src/config.ts` | Agent departments and product framing | 2026-12-06 |
| `myzome.app`, `partners.myzome.app` | Public product names; verify before quoting a current claim | 2026-12-06 |

## Open questions

- Current, approved pricing and plan names (owner: Zome).
- Which HMO and payer relationships may be named publicly (owner: Zome).
- Whether any regulated claim needs legal review before outreach (owner: Zome).
