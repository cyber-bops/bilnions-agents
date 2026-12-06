# _templates/ — blank starters

Purpose: blank, copyable starters for workflow contracts, stage contracts,
references, manifests, and model profiles. A starter is not a filled-in
artefact and must not be routed to as if it were one.

## Contents

| File | Use |
|---|---|
| [workflow-CONTEXT.md](workflow-CONTEXT.md) | Start a workflow contract |
| [stage-CONTEXT.md](stage-CONTEXT.md) | Start a stage contract |
| [reference.md](reference.md) | Start a reference note |
| [manifest.json](manifest.json) | Start a workflow manifest |
| [model-profile.json](model-profile.json) | Record a benchmarked model |

## Rules

- Copy a starter into the workflow folder; do not edit the starter for one
  workflow.
- Replace every `{placeholder}` and remove sections that do not apply.
- A manifest must validate against `_schemas/context-manifest.schema.json`.
- A model profile is recorded only after a benchmark, not before.
