# Tool registry (descriptive)

Status: reviewed  
Last reviewed: 2026-12-06

`api/src/tools.ts` is authoritative. This table explains intent and risk; it
cannot grant a permission. The agent allowlist is the `TOOLS` map in code.

## Discovery and research

| Tool | Purpose | Risk | Side effect | Approval |
|---|---|---|---|---|
| `search_places` | Find health businesses in an area (Overture listings first, then OSM or Google Places) | read | none | none |
| `search_web` | Tavily web search with sources | read | none | none |
| `search_socials` | Public social pages through Tavily | read | none | none |
| `read_website` | Read a business's own pages | read | none | none |
| `find_email` | Read home/contact pages for a public email | read | none | none |
| `start_discovery` | Start a deterministic, resumable discovery job | write | database | none |
| `check_discovery` | Advance and report a discovery job | write | database | none |
| `fill_missing_details` | Fill missing phones, emails and websites for many saved contacts in one call | write | database | none |

## Contacts and verification

| Tool | Purpose | Risk | Side effect | Approval |
|---|---|---|---|---|
| `save_contact` | Save a business with provenance; fill missing fields only | write | database | none |
| `verify_contact` | Deterministic syntax, MX, phone, and website checks | write | database + external read | none |
| `list_contacts` | Read saved contacts | read | none | none |

## Outreach and content

| Tool | Purpose | Risk | Side effect | Approval |
|---|---|---|---|---|
| `draft_email` | Draft an email to a contact | communication | approval row | required by default |
| `draft_team_email` | Draft an email to Zome's own team | communication | approval row | required by default |
| `draft_post` | Draft a social post | communication | approval row | required by default |
| `draft_meeting_email` | Draft a reminder or follow-up | communication | approval row | required by default |
| `read_messages` | Read inbound and outbound email | read | none | none |

## Meetings

| Tool | Purpose | Risk | Side effect | Approval |
|---|---|---|---|---|
| `list_meetings` | Read meetings in a range | read | none | none |
| `add_meeting` | Add an agreed meeting | write | database | none |
| `update_meeting` | Move or close a meeting | write | database | none |
| `save_prep` | Save prep notes | write | database | none |

## Zome data (read only)

| Tool | Purpose | Risk | Side effect | Approval |
|---|---|---|---|---|
| `zome_businesses` | Read partner businesses and status | read | none | none |
| `zome_overview` | Read Zome's recent figures | read | none | none |
| `zome_money` | Read ledger totals and provider balances | financial read | none | none |
| `zome_money_checks` | Read daily reconciliation | financial read | none | none |

## Context and memory

| Tool | Purpose | Risk | Side effect | Approval |
|---|---|---|---|---|
| `read_skill` | Read one skill in full | read | none | none |
| `read_workflow` | Read a declared workflow file | read | none | none |
| `update_plan` | Mark a plan step | write | database | none |
| `remember` | Keep a durable fact | write | database | none |
| `note` | Add a human-readable activity line | write | database | none |

## Approval and send path

Draft tools create an `approvals` row; they never send. Sending happens only in
`api/src/approvals.ts`, after a person approves or, when approvals are disabled,
after the verified-email gate passes. Discovery never sends.
