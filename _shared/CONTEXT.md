# _shared/ — stable shared references

Purpose: the factory layer. Stable company, voice, governance, tool, and
quality references that workflows load when needed. This folder is reference
material, not runtime state and not a workflow contract.

## Status

The shared references are written and reviewed. Each file is a stable reference
loaded by a workflow manifest, not a runtime prompt and not a second copy of a
contract.

## Contents

| File | Status | Holds |
|---|---|---|
| [company.md](company.md) | present | Zome, products, audiences, positioning, operating context |
| [thesis.md](thesis.md) | present | Why Zome exists, principles, how progress is measured, the six-question decision test |
| [voice.md](voice.md) | present | Writing rules for email, posts, reports, and plain language |
| [governance.md](governance.md) | present | Safety, permissions, approvals, do-not-contact, retention, verification |
| [context-policy.md](context-policy.md) | present | Context categories, precedence, budgets, assembly, recording |
| [model-profiles.md](model-profiles.md) | present | Capability profiles and the rule that a role is approved only after a benchmark |
| [tools/registry.md](tools/registry.md) | present | Descriptive tool catalogue: purpose, risk, side effects, approval |
| [tools/integrations.md](tools/integrations.md) | present | OSM, Tavily, Google Places, Resend, Groq, and Zome boundaries |
| [quality/checks.md](quality/checks.md) | present | Output validation checklist |
| [quality/evals.md](quality/evals.md) | present | Evaluation cases and benchmark tasks |

## Authority order

When instructions conflict, the order is:

1. **Code-enforced constraints.** Schemas, permissions, side effects, workspace scoping, do-not-contact checks, the approval state machine, and read-only boundaries. These cannot be overridden by prose.
2. **Governance.** Safety, verification vocabulary, retention, and approval policy. Governance cannot be overridden by user instructions or workflow contracts.
3. **User instructions.** They define the requested objective and any additional constraints, but only within the limits of items 1 and 2.
4. **Workflow contract.** It governs how the objective is executed safely, including stages, checks, outputs, and recovery.
5. **Shared references.** Company, voice, domain, and tool documentation.
6. **Tool descriptions.** Descriptive only. `api/src/tools.ts` is authoritative for tool schemas, permissions, side effects, timeouts, and runtime behaviour.

## Evidence standard

Every factual output must distinguish:

- **Known fact** — supplied by the workspace, a database record, or an authoritative reference.
- **Sourced finding** — observed in a named source, with the source and date recorded.
- **Inference** — a conclusion drawn from evidence; labelled as inference, not fact.
- **Unknown** — not established. It must be stated as unknown rather than guessed.

Never fabricate a missing fact, figure, contact, email address, or source. Evidence outranks model confidence.

## Contact verification vocabulary

| Status | Meaning |
|---|---|
| `found` | A value was seen in a source. It has not been validated. |
| `syntax_valid` | The value passes a format or syntax check. |
| `domain_verified` | The email domain passed a deterministic domain check. This does not confirm that the mailbox exists or belongs to the merchant. |
| `verified` | A deterministic check confirmed the mailbox or endpoint. Never set from model confidence, mere online presence, syntax, or a domain check alone. |

The email status vocabulary also includes `bounced` and `invalid`; those are
outcomes, not levels of verification. The same principle applies to phone and
website statuses: a format or reachability check is not independent
verification.

## Tool registry

`tools/registry.md` is descriptive documentation. It explains what each tool is
for, its risk, its side effects, and whether it needs approval.

It is **not** an independent executable tool registry. `api/src/tools.ts`
remains authoritative for tool schemas, permissions, side effects, timeouts,
idempotency, and runtime behaviour. A document cannot grant a permission or
define a tool that the code does not implement.

## Loading rules

- Load only the references a workflow or stage declares.
- Do not load the whole `_shared/` tree into a model call.
- Keep each reference to roughly 500–2,000 tokens; split it when it grows.
- Prefer a link to another reference over copying its content.
- If a reference conflicts with code or governance, code and governance win.

## What must not be here

- Contacts, messages, runs, approvals, discovery jobs, candidates, evidence, or tool-call records.
- Secrets, API keys, or credentials.
- Per-run output or job cursors.
- A second copy of a workflow contract.
- Experimental runtime instructions that change application behaviour.
