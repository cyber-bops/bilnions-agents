# Normalisation and deduplication

Status: reviewed  
Last reviewed: 2026-12-12  
Applies to: stage `02_find` and contact linking

## Purpose

Make exact comparisons reliable without merging businesses that are merely
similar. Raw values are always kept; normalised keys are additional columns.

## Keys

| Field | Normalised form | Example |
|---|---|---|
| Name | lowercase, remove everything except `a-z0-9` | `Provenance Clinic` → `provenanceclinic` |
| Domain | lowercase host, strip scheme, `www.`, path, port, trailing dot | `https://www.Example.com/x` → `example.com` |
| Phone | digits only; `+234…` and `234…` → leading `0` | `+234 803 123 4567` → `08031234567` |
| Email | lowercase, trim, syntax check | `Desk@Example.com` → `desk@example.com` |

## Dedupe order

A candidate is a duplicate when any of these match an existing record in the
same workspace:

1. exact `source_ref` (provider id, OSM type/id, URL) within the same job;
2. exact normalised email;
3. exact normalised domain;
4. exact normalised phone;
5. normalised name **and** the same normalised area.

A normalised name match in a **different** area is **not** an automatic merge.
Keep both and flag the ambiguity for review.

## Merge behaviour

- Link the candidate to the existing contact (`contact_id`) and mark it
  `duplicate`; do not delete it.
- Fill only missing contact fields. Never overwrite a non-empty value.
- When a new value conflicts with an existing non-empty value, keep the
  existing value and record the conflict in evidence; do not silently replace.
- A candidate rejected by a person is `rejected`, not deleted.

## What not to do

- Do not merge on name alone.
- Do not merge on a shared phone prefix or a shared generic email domain.
- Do not use fuzzy string distance in the first implementation; exact keys are
  testable and conservative.
- Do not treat a missing field as a match.

## Listings in bulk

Overture, OpenStreetMap and Google listings are saved in one batch per call
with the same rules: a listing matching a saved contact (or an earlier listing
in the batch) is a duplicate and fills that contact's empty phone and website;
two same-named listings that are not provably one place are both kept and
counted as ambiguous.
