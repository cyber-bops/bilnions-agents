# 01_scope — read the ask

Status: implemented  
Parent workflow: `../../CONTEXT.md`

## One job

Turn the person's words into areas, kinds of business and a limit.

## Inputs

- Working: the person's message.
- Reference: `knowledge/lagos-areas.md` for district names.
- Do not load: contacts, earlier runs' transcripts.

## Process

1. Areas: every district named ("Surulere and Yaba" is two). Add "Lagos" when
   no city is named.
2. Kinds: clinic, hospital, pharmacy, laboratory (and dentist when asked).
   "Health businesses" or no kind named means all four.
3. Limit: the person's number, else the default (300 per area).
4. No area at all: ask for one with `ask_owner`, and stop.

## Outputs

The arguments for `start_discovery`: `area`, `categories`, `max_total`.

## Check

The areas are real Lagos districts or neighbourhoods; the kinds are supported.
