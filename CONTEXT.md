# Zome Agents — workspace map

This workspace holds the stable context and workflow contracts for Zome's
agents. It is not a runtime database and does not contain customer, contact,
run, or discovery records. PostgreSQL remains authoritative for runtime state.

## Layers

| Layer | File or folder | Purpose |
|---|---|---|
| L0 | [AGENTS.md](AGENTS.md) | Repository navigation and development routing |
| L1 | this file | Workspace map, authority order, and route table |
| L2 | `workflows/*/CONTEXT.md` and stage `CONTEXT.md` files | Workflow and stage contracts; the control point |
| L3 | `_shared/`, `knowledge/`, workflow `references/` | Stable reference material loaded per task |
| L4 | PostgreSQL | Runtime records: runs, contacts, discovery jobs, evidence, events |

## Where things live

| Folder | Holds | Contract |
|---|---|---|
| [_shared/](_shared/) | Company, voice, governance, tools, quality references | [_shared/CONTEXT.md](_shared/CONTEXT.md) |
| [knowledge/](knowledge/) | Stable Nigerian healthcare and Lagos area knowledge | [knowledge/CONTEXT.md](knowledge/CONTEXT.md) |
| [workflows/](workflows/) | Workflow catalog and contracts | [workflows/CONTEXT.md](workflows/CONTEXT.md) |
| [_schemas/](_schemas/) | JSON Schemas for manifests, execution steps, model profiles | [_schemas/CONTEXT.md](_schemas/CONTEXT.md) |
| [_templates/](_templates/) | Blank workflow, stage, reference, manifest, and profile starters | [_templates/CONTEXT.md](_templates/CONTEXT.md) |
| [_tools/](_tools/) | Documentation and contract validation | [_tools/CONTEXT.md](_tools/CONTEXT.md) |
| [docs/](docs/) | Audit, roadmap, retention policy, ICM proposal | — |
| [api/](api/) | Worker API, runner, tools, approvals, migrations, tests | — |
| [web/](web/) | React dashboard | — |

## Route by task

| If the task is | Start at |
|---|---|
| merchant discovery | [workflows/CONTEXT.md](workflows/CONTEXT.md) |
| merchant research, outreach, follow-up, or social intelligence | [workflows/CONTEXT.md](workflows/CONTEXT.md) |
| shared policy, voice, tools, or quality checks | [_shared/CONTEXT.md](_shared/CONTEXT.md) |
| Nigerian healthcare or Lagos area knowledge | [knowledge/CONTEXT.md](knowledge/CONTEXT.md) |
| runtime behaviour or tests | [api/src/](api/src/), [api/test/](api/test/) |
| deployment or secrets | [DEPLOY.md](DEPLOY.md) |
| platform audit, roadmap, or retention policy | [docs/](docs/) |

## Authority order

When instructions conflict, the order is:

1. **Code-enforced constraints.** Schemas, permissions, side effects, workspace scoping, do-not-contact checks, the approval state machine, and read-only boundaries. These cannot be overridden by prose.
2. **Governance.** Safety, verification vocabulary, retention, and approval policy. Governance cannot be overridden by user instructions or workflow contracts.
3. **User instructions.** They define the requested objective and any additional constraints, but only within the limits of items 1 and 2.
4. **Workflow contract.** It governs how the objective is executed safely, including stages, checks, outputs, and recovery.
5. **Shared references.** Company, voice, domain, and tool documentation.
6. **Tool descriptions.** Descriptive only. `api/src/tools.ts` is authoritative for tool schemas, permissions, side effects, timeouts, and runtime behaviour.

## Contact verification vocabulary

| Status | Meaning |
|---|---|
| `found` | A value was seen in a source. It has not been validated. |
| `syntax_valid` | The value passes a format or syntax check. |
| `domain_verified` | The email domain passed a deterministic domain check. This does not confirm that the mailbox exists or belongs to the merchant. |
| `verified` | A deterministic check confirmed the mailbox or endpoint. Never set from model confidence, mere online presence, syntax, or a domain check alone. |

The same principle applies to phone and website statuses: a format or reachability check is not independent verification.

## Workflow status

Workflow status is `draft`, `contract`, `implemented`, `verified`, or `deprecated`. The definitions and current status live in [workflows/CONTEXT.md](workflows/CONTEXT.md). Documentation validation alone does not qualify a workflow as `verified`.

## What is not here

- Contacts, businesses, emails, messages, runs, approvals, discovery jobs, candidates, evidence, or tool-call records.
- Runtime state or job cursors. Those live in PostgreSQL.
- A second orchestration engine. The runtime remains `api/src/runner.ts`.
- Experimental runtime instructions. This workspace documents stable context and contracts; code remains authoritative for behaviour.

## Current implementation status

The ICM layer is present as documentation, schemas, templates, validation, and
a runtime loader. `api/src/icm.ts` loads only a workflow's declared files and
never truncates governance. `ICM_ENABLED` is on in production
(`api/wrangler.toml`); only workflows with status `implemented` or `verified`
are chosen by themselves, and their stages become the run's steps. The
generated registry lives in `api/src/icm-registry.ts`.

`10_merchant_discovery` is `implemented`: `api/src/discovery.ts`, the
`start_discovery` and `check_discovery` tools, and `/api/discovery` routes exist
and are covered by tests. The other workflows are `contract` only. See
[docs/IMPLEMENTATION_LOG.md](docs/IMPLEMENTATION_LOG.md) for the measured state
and [workflows/CONTEXT.md](workflows/CONTEXT.md) for each status.
