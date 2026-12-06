# Zome Agents

Repository navigation for Zome's AI agent platform: a Cloudflare Worker API,
a React dashboard, and the stable context and contracts that describe how the
agents work.

This file is for navigating the repository and its development workflow. It is
not a runtime prompt and does not change application behaviour. Runtime
behaviour is defined by code in `api/src/` and, for repeatable work, by the
workflow contracts under `workflows/`.

## Start here

1. [CONTEXT.md](CONTEXT.md) — the workspace map, authority order, and route table.
2. [docs/ICM_ARCHITECTURE_PROPOSAL.md](docs/ICM_ARCHITECTURE_PROPOSAL.md) — why the ICM layer exists and how it will be integrated.

## Repository map

| Path | What it is |
|---|---|
| [api/](api/) | Cloudflare Worker API, agent runner, tools, approvals, migrations, tests |
| [web/](web/) | React dashboard (visual design is unchanged) |
| [CONTEXT.md](CONTEXT.md) | L1 workspace map and routing |
| [_shared/](_shared/) | Stable shared references: company, voice, governance, tools, quality |
| [knowledge/](knowledge/) | Stable domain knowledge: Nigerian healthcare, Lagos areas |
| [workflows/](workflows/) | Workflow catalog and contracts |
| [_schemas/](_schemas/) | JSON Schemas for manifests, execution steps, model profiles |
| [_templates/](_templates/) | Blank starters for workflows, stages, references, manifests, profiles |
| [_tools/](_tools/) | Documentation and contract validation |
| [docs/](docs/) | Audit, roadmap, retention policy, ICM proposal, implementation log |
| [DEPLOY.md](DEPLOY.md) | Deployment and operations |

## Route by task

| If you are | Go to |
|---|---|
| orienting yourself in the repo | [CONTEXT.md](CONTEXT.md) |
| changing runtime behaviour | [api/src/](api/src/) and [api/test/](api/test/) |
| changing the dashboard | [web/src/](web/src/) |
| deploying or configuring secrets | [DEPLOY.md](DEPLOY.md) |
| reviewing the AI platform plan | [docs/AI_PLATFORM_AUDIT.md](docs/AI_PLATFORM_AUDIT.md), [docs/AI_PLATFORM_ROADMAP.md](docs/AI_PLATFORM_ROADMAP.md) |
| checking retention and privacy assumptions | [docs/DATA_RETENTION.md](docs/DATA_RETENTION.md) |
| adding or reviewing a workflow | [workflows/CONTEXT.md](workflows/CONTEXT.md) |
| checking shared rules | [_shared/CONTEXT.md](_shared/CONTEXT.md) |
| adding domain knowledge | [knowledge/CONTEXT.md](knowledge/CONTEXT.md) |
| validating workflows or manifests | `node _tools/validate_icm.mjs` |
| seeing what has been built | [docs/IMPLEMENTATION_LOG.md](docs/IMPLEMENTATION_LOG.md) |
| deploying, migrating, or recovering | [DEPLOY.md](DEPLOY.md), [docs/OPERATIONS.md](docs/OPERATIONS.md) |

## Development commands

```sh
cd api
npm run db:up      # local Postgres for integration tests
npm test           # integration tests
npx tsc --noEmit   # typecheck
npm run db:down
```

```sh
cd web
npm run build
```

## Boundaries

- Do not put contacts, messages, runs, discovery jobs, or other runtime records in Markdown.
- Do not treat this file as a runtime instruction source. Code-enforced constraints and governance cannot be overridden by prose.
- Do not change existing API paths, database data, frontend design, or integrations without a separate reviewed change.
