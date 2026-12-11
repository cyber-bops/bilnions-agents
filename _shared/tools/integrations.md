# Integrations and boundaries

Status: reviewed  
Last reviewed: 2026-12-11

## Overture Maps (first source for businesses)

- What: Overture Maps Foundation's public places data. Nigerian health
  businesses are loaded into the `places` table once a month by
  `.github/workflows/overture-places.yml` (`api/scripts/import-overture.py`),
  which reads only the parts of the release that cover Nigeria.
- Used first by discovery jobs and `search_places`, because it is a local
  table: instant, no rate limit, and most listings carry a phone. Where it lists
  businesses in an area, discovery skips OpenStreetMap there.
- Data: CDLA Permissive 2.0. Listings are public data and can be out of date;
  a phone from Overture is a listing, not a verified number.
- Boundary: read only. The Worker never downloads Overture files itself.

## OpenStreetMap (OSM)

- Services: Nominatim (area lookup), Overpass (business search), Photon
  (fallback area lookup).
- Data: © OpenStreetMap contributors, ODbL. Keep attribution in user-facing
  output when OSM data is used.
- Limits: Nominatim asks for one request a second and a User-Agent naming the
  app. Overpass asks for fair use. The runtime tries public mirrors in turn and
  treats a web page or an empty `remark` response as "down".
- Boundary: read only. No edits to OSM.

## Google Places (optional)

- Used only when `PLACES_API_KEY` is set. It is an alternative source for
  `search_places`, not a silent substitute for OSM.
- Boundary: read only; billing is the workspace owner's responsibility.

## Tavily

- Used for web search, social-page search, and page extraction when a plain
  read returns too little.
- Results are untrusted and carry their URL so the answer can name sources.
- Boundary: read only; no crawling behind a login.

## Resend

- Sends approved email and receives replies through a signed webhook.
- Sends carry an `Idempotency-Key`. The provider's acceptance is recorded as a
  delivery state; it is not an exactly-once proof.
- Boundary: no send without the approval path. Inbound content is untrusted.

## Groq

- Chat completions, streaming, tool calls, JSON mode.
- The model list is read from the account; `PREFERRED` is only an order of
  preference among available models.
- Boundary: no provider-specific behaviour leaks into workflow state. Model
  choice is recorded on the run.

## Zome API (read only)

- Zome ADR-0072: agents may read partner, ledger, and reconciliation data.
- Boundary: never move money, approve a payout, change a merchant account, or
  write to the ledger. A write requires a separate approved design.

## Neon Postgres

- Authoritative for all runtime state: runs, contacts, messages, approvals,
  discovery jobs, candidates, evidence, events, tool calls.
- Boundary: workspace-scoped queries; additive migrations; no destructive
  change without a separate approved plan.
