# 10_merchant_discovery — find real health businesses in an area

Status: implemented  
Owner: Growth  
Last reviewed: 2026-12-12  
Version: 2

## Purpose

Find the private clinics, hospitals, pharmacies and laboratories in the Lagos
areas a person names, save each one once with where it came from, fill in
missing phones and emails, and report what was found and what is still
missing. Discovery never sends outreach.

## How it runs

The search is deterministic: the engine (`api/src/discovery.ts`) decides what
was found and saves it. The agent picks the stage's tool, passes the person's
areas and categories, and writes the report from the numbers the tools return.

| Stage | One job | Tool | Done when |
|---|---|---|---|
| `01_scope` | Read the ask: areas, kinds of business, limits | none | the areas and kinds are clear |
| `02_find` | Search the listings and save every business once | `start_discovery` | it returns |
| `03_finish` | Finish any job still running | `check_discovery` | a result says "Every job is finished" |
| `04_fill` | Fill missing phones, emails and websites | `fill_missing_details` | it returns (call again only if it says more are left, at most three times) |
| `05_report` | Report counts per area and what is missing | none | the answer is written |

The runtime shows these stages as the run's steps and ticks each off when its
tool succeeds (`runtime` in `manifest.json`). A normal request takes two or
three tool calls.

## Sources, in order

1. **Overture Maps listings** in the `places` table, loaded monthly
   (`references/overture.md`). Most listings have a phone. Where an area has
   20 or more listings, nothing else is searched.
2. **OpenStreetMap**, only where Overture lists nothing.
3. **Web and social search** (Tavily), only where Overture lists few.

Emails come afterwards, in `04_fill`, from each business's own website.

## Rules

- One job per area. Calling `start_discovery` again for an area continues its
  job; never start a second.
- Never search the web for businesses one by one, and never save a page title,
  a list, a regulator or generic words as a business (the runtime refuses).
- Private businesses only: public and teaching hospitals are ranked out.
- Every number in the report comes from a tool result. Unknown stays unknown.
- Nothing is drafted or sent.

## Authority

Code-enforced constraints and governance cannot be overridden. The person's
words set the areas, kinds and limit; this contract sets how the search runs.

## Reference material

| Reference | Why | When |
|---|---|---|
| `references/overture.md` | What the listings are and how far to trust them | `02_find`, `04_fill` |
| `references/query-matrix.md` | How an area becomes questions to the sources | `02_find` |
| `references/normalise-dedupe.md` | When two records are the same business | `02_find` |
| `references/verification.md` | What a status proves and does not | `04_fill`, `05_report` |
| `references/ranking.md` | How the shortlist is ordered | `05_report` |

## Permitted tools

| Tool | Stage | Risk | Side effects | Approval |
|---|---|---|---|---|
| `start_discovery` | 02 | medium | database | none |
| `check_discovery` | 03 | medium | database | none |
| `fill_missing_details` | 04 | medium | database + external read | none |
| `list_contacts` | 05 | low | read | none |
| `search_places` | any, a quick look that saves nothing | low | read | none |
| `save_contact` | only for a business the person names | medium | database | none |
| `note` | any | low | database | none |

## Budget

About six tool calls and two minutes for two districts. Turns: 30 per run.

## Failure and recovery

- Overture not loaded: `02_find` falls back to OpenStreetMap and the web; say so.
- A call stops at the Worker's request limit: the job is saved as it stands and
  `check_discovery` continues it. The cron also advances idle jobs.
- An area that cannot be found: say which, and ask for a district and city.
