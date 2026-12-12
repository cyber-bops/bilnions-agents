# 02_find — search the listings and save every business once

Status: implemented  
Parent workflow: `../../CONTEXT.md`

## One job

Call `start_discovery` once with every area. The engine does the rest.

## What the engine does (code, not the agent)

1. Resolves each area to a box; one job per area, or continues the area's job.
2. Asks the Overture listings first (`references/overture.md`). With 20 or
   more listings in the area, that is the whole search.
3. Saves each business once, in bulk: the same place, phone, email, website or
   name nearby as a saved contact is a duplicate, and fills that contact's
   empty phone and website instead.
4. Records where each value came from (`contact_evidence`).

## Outputs

- `discovery_jobs` (one per area), `discovery_candidates`, `contacts`.
- The tool's result: saved, already in contacts, with a phone, with an email,
  and a short list per area.

## Check

The result says "Every job is finished" (then `03_finish` is done too), or
names jobs still running (go to `03_finish`).

## Failure and recovery

A failed source is retried later; other sources carry on. Nothing found is
lost: candidates are stored before they are saved as contacts.
