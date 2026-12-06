# knowledge note schema

This schema defines the shape of a knowledge note. It is a contract for the
shelf, not a knowledge note itself.

## Frontmatter

```yaml
---
type: healthcare | payer | regulation | area | operations
status: draft | reviewed | deprecated
last_reviewed: YYYY-MM-DD
sources:
  - title: "..."
    url: "..."
    accessed: YYYY-MM-DD
---
```

`type` describes the subject. `status` describes the note’s review state, not a
workflow status. `last_reviewed` is the date a person last checked the facts.

## Required sections

1. **Summary** — what this note covers, in two or three sentences.
2. **Known facts** — facts supplied by an authoritative record or reference.
3. **Sourced findings** — observations with a named source and date.
4. **Inferences and unknowns** — conclusions drawn from evidence, clearly
   labelled as inference, and open questions. Never present an inference as a
   fact.
5. **Why it matters for Zome** — the practical relevance to merchant discovery,
   research, outreach, or operations.
6. **Sources** — the same sources as the frontmatter, with what each supports.
7. **Open questions** — what still needs confirmation, and by whom.

## Rules

- One topic per file. Split a note when it covers two unrelated subjects.
- Every material fact has a source and a date.
- Distinguish known facts, sourced findings, inferences, and unknowns. The
  evidence standard lives in [_shared/CONTEXT.md](../_shared/CONTEXT.md).
- Do not include contacts, individual email addresses, phone numbers, messages,
  run records, discovery candidates, or job state.
- Do not include secrets or credentials.
- Do not include workflow instructions. Those belong in `workflows/`.
- Use `deprecated` rather than deleting a superseded note. Say what replaced it.

## Minimal skeleton

```markdown
---
type: healthcare
status: draft
last_reviewed: YYYY-MM-DD
sources: []
---

# {Topic}

## Summary

## Known facts

## Sourced findings

## Inferences and unknowns

## Why it matters for Zome

## Sources

## Open questions
```
