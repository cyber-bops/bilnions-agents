# knowledge/ — stable domain knowledge

Purpose: a record library of stable, source-backed facts about Nigerian
healthcare and the Lagos areas Zome works in. Knowledge notes are reference
material. They are not workflow contracts and not runtime state.

## Contents

| File | Status | Holds |
|---|---|---|
| [schema.md](schema.md) | present | Note types, required sections, naming, source rules |
| [healthcare.md](healthcare.md) | present | Clinics, hospitals, pharmacies, HMOs, NHIA, claims, operations |
| [lagos-areas.md](lagos-areas.md) | present | Districts and neighbourhoods used in discovery |
| [merchant-gtm-playbook.md](merchant-gtm-playbook.md) | present | Merchant-first sales loop, corridors, audiences, social rhythm, cited figures |

Both notes are `draft`: the facts are sourced, but the open questions and
current-rule checks remain before they are treated as reviewed.

## Rules

- One topic per note. Use kebab-case file names.
- Cite a source and a date for every material fact.
- Separate known facts, sourced findings, inferences, and unknowns. Use the
  evidence standard in [_shared/CONTEXT.md](../_shared/CONTEXT.md).
- Do not store contacts, individual email addresses, phone numbers, messages,
  run data, discovery candidates, or job state here.
- Do not put workflow instructions here. Those belong in `workflows/`.
- Do not call a merchant mailbox `verified` from a syntax or domain check
  alone. Use the verification vocabulary in
  [_shared/CONTEXT.md](../_shared/CONTEXT.md).
- Mark a note `deprecated` when it is superseded; do not silently delete it.
- Update `last_reviewed` whenever the facts change.

## Knowledge is not a contract

A knowledge note answers “what is true about this domain?” A workflow contract
answers “how is this task executed safely?” A catalog answers “where do I go?”
Keep those roles separate.
