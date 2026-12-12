# 04_fill — fill missing phones, emails and websites

Status: implemented  
Parent workflow: `../../CONTEXT.md`

## One job

Call `fill_missing_details` for the areas searched.

## What it does (code, not the agent)

1. Matches each contact with no phone or email to its own Overture listing
   (same listing id, same phone, or same name with the location agreeing).
2. Reads the business's own website (home, contact, about) for an email.
3. Runs up to six targeted searches for businesses still missing both.
4. Saves each value with its source; never overwrites a value already there.

## Process

Call it once. Call again only if the result says other contacts are still
missing details, and at most three times in all.

## Check

The result lists what was filled and what is still missing. A business with no
public phone or email stays missing: say a visit or call is the way.
