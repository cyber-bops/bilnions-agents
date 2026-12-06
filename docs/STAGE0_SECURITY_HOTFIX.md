# Stage 0 completion report: baseline and security hotfix

Not deployed. No production migration. No migration at all in this stage.

## Baseline reconciliation

- Source: `bilnions-agents-main.zip` (201 files). No `.git`; the expected HEAD
  `3c761d8feb8dad4f489c47383ead93eb04234f9a` could not be checked against it. No history was
  manufactured. GitHub was not reachable from the sandbox.
- **Correction to the brief:** this ZIP DOES contain `web/` (React source) and `workflows/`
  (workflow contracts). They were inspected for presence only; Stage 0 changes no frontend code.
- Phase B migrations 0008 to 0012 are present.

## Vulnerabilities found (all confirmed in the code, before the fix)

| # | Finding | Where | Severity |
|---|---|---|---|
| 1 | Website fetches used the raw fetcher with `redirect: 'follow'`: no private-IP, port, credential, DNS, redirect or size checks. A model-supplied or merchant-supplied URL could reach internal addresses. | `tools.ts` `pagesOf` (`read_website`, `find_email`), `verification.ts` `websiteReachable` | High |
| 2 | Invalid tool-argument JSON became `{}` and the tool ran anyway; no schema check at all. | `runner.ts` | High |
| 3 | `save_contact` required only the email to appear in a tool result. A model could invent a phone or website and have it saved. Evidence "source" was the nearest preceding block (proximity), defaulting to `manual`/`model_inference` but still saving the value. | `tools.ts` | High (data integrity) |
| 4 | Auto-approval fired on `!a.approvals` (so a null or odd value counted as "off") and was gated by no deployment-level switch. Non-email approvals were always auto-approved. | `runner.ts` `wrapUp`, `approvals.ts` | Medium |

## Fixes

1. `api/src/safe-fetch.ts` (new). See `docs/SECURITY_SSRF.md`. `pagesOf` and `websiteReachable`
   moved onto it. `read_website` and `find_email` validate the address first and return the reason.
   A real defect found by the new tests: a body that stalls mid-stream could hold the caller if
   the runtime ignored the abort signal; reads now race the deadline.
2. `api/src/tool-args.ts` (new), used in `runner.ts`. Strict: valid JSON object, required fields
   present, no undeclared fields, types and enums checked, no coercion, size limits. A rejected call
   runs nothing, is recorded in `tool_calls` (`ok = false`, `error_code = 'invalid_arguments'`),
   emits a `tool_end` event and counts against the run's tool-call budget.
3. `supportFor` in `tools.ts`. Email, phone and website must appear INSIDE a tool result of the run,
   or in text the person wrote (recorded `manual` / `user_provided`). Otherwise the value is left
   out and the tool says so. Evidence rows for those fields are written only with real support.
   Verification vocabulary is unchanged; nothing here sets `verified`.
4. Auto-approval requires the agent setting to be exactly `false` AND the server variable
   `AUTO_SEND_ENABLED=true` for any external email (checked in `wrapUp` and again in `sendEmail`).
   Existing hold/ambiguous-send/recovery paths are untouched. The model has no path to `decide`.

## Behaviour changes to know about

- **Deployments that rely on agents with approvals switched off will stop auto-sending until
  `AUTO_SEND_ENABLED = "true"` is set** (wrangler var or secret). This is intentional. The
  existing test for auto-send now sets it.
- Websites on ports other than 80/443 are no longer read.
- Tool calls with extra or mistyped arguments are now rejected instead of run.
- A phone or website with no supporting source is left out of `save_contact` (with a note).

## Files changed

New: `api/src/safe-fetch.ts`, `api/src/tool-args.ts`, `api/test/safe-fetch.test.ts`,
`api/test/tool-args.test.ts`, `docs/SECURITY_SSRF.md`, `docs/STAGE0_SECURITY_HOTFIX.md`.
Modified: `api/src/tools.ts`, `api/src/runner.ts`, `api/src/approvals.ts`, `api/src/verification.ts`,
`api/src/env.ts`, `api/test/helpers.ts` (fake DNS answers A/AAAA; raw-string tool args),
`api/test/agents.test.ts` (one test updated, 7 added).

## Tests

| | Count | Notes |
|---|---|---|
| Written, new DB-free | 129 | `safe-fetch.test.ts` (110), `tool-args.test.ts` (19) |
| Written, new DB-backed | 7 | `agents.test.ts`, describe "Stage 0 security hotfix" |
| Existing test edited | 1 | auto-send test sets `AUTO_SEND_ENABLED` |
| **Executed and passed** | **129 / 129** | via `tsx --test` with a LOCAL SHIM of the vitest API (`describe/it/expect` subset), not real vitest |
| Executed | 0 of the DB-backed | **blocked**: no PostgreSQL, no Docker, no network in the sandbox |
| Existing 181 tests | not executed | same blocker |

Typecheck: the changed `src` files are clean under `tsc` 6.0.3 with a DOM-lib substitute
(`@cloudflare/workers-types`, hono, pg and neon are not installed here). The DB test files parse
(no syntax errors) but were not type-checked. **The project's own `npm run typecheck` was not run.**
ICM validation: OK (documentation and manifests validate). Registry generation: OK, in sync.
Frontend build: not run (Stage 0 does not touch `web/`).

"Before" results: the old code was not executed. The vulnerabilities above are established by
reading it (raw `d.fetch` with `redirect: 'follow'`; `JSON.parse` falling back to `{}`).

## To run the full verification elsewhere

```sh
cd api && npm ci && npx tsc --noEmit && npm run db:up && npm test && npm run db:down
cd ../web && npm ci && npm run build
cd .. && node _tools/validate_icm.mjs
```

## Remaining limitations

See `docs/SECURITY_SSRF.md` (DNS rebinding cannot be closed in Workers). Not yet done: robots.txt and
crawl limits (Phase C). The 7 DB-backed tests are written against the existing fixtures and have
not been run; a failure there is possible and would be a test or fixture problem to fix first.

## Rollback

No schema change. Revert the patch. To restore the previous auto-send behaviour without a revert,
set `AUTO_SEND_ENABLED = "true"`.
