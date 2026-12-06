# _shared/tools/ — descriptive tool and integration reference

Purpose: explain what tools and integrations exist, what they are for, and
where their boundaries are. This folder is documentation only.

## Contents

| File | Status | Holds |
|---|---|---|
| [registry.md](registry.md) | present | Tool catalogue: purpose, risk, side effects, approval |
| `integrations.md` | planned | OSM, Tavily, Google Places, Resend, Groq, Zome boundaries |

## Authority

`api/src/tools.ts` is authoritative for tool schemas, permissions, agent
allowlists, side effects, timeouts, idempotency, and runtime behaviour. A file
here cannot grant a permission, add a tool, or change an allowlist.

## What must not be here

- Executable provider code.
- Keys, tokens, or credentials.
- Contact data, messages, run records, or per-run output.
- A promise that a tool will be called; the model decides within the allowlist.
