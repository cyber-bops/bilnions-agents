# _schemas/ — machine-readable contracts

Purpose: JSON Schemas for workflow manifests, execution steps, and model
capability profiles. They are contracts for documentation and validation, not
runtime data.

## Contents

| File | Validates |
|---|---|
| [context-manifest.schema.json](context-manifest.schema.json) | `workflows/*/manifest.json` |
| [execution-step.schema.json](execution-step.schema.json) | Each stage/step object in a manifest |
| [model-profile.schema.json](model-profile.schema.json) | A model capability profile |

## Rules

- Schemas are additive and versioned by `$id`.
- A manifest references the execution-step schema for its `stages`.
- Validation is run by `_tools/validate_icm.mjs`; it does not need a Python
  package.
- A schema cannot grant a tool permission. `api/src/tools.ts` remains
  authoritative.
- Do not store runtime records or generated code here.
