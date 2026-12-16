# Deploying Bilnions

Everything runs on free tiers: Cloudflare Pages (the dashboard), a Cloudflare
Worker (the API, the schedules, and incoming replies), Neon (Postgres), Groq (the
models) and Resend (sending email). This assumes usezome.com's DNS is on
Cloudflare.

Never paste a key or password into a chat, a file or a commit. Keys go in only
through `wrangler secret put`, which asks for them.

## 1. Database (Neon)

1. In the Neon console, open the **Bilnions** project and go to the **SQL Editor**.
2. Paste in all of `api/migrations/0001_init.sql` and run it, then do the same
   with `0002_memory_threads.sql` (and any later numbered files, in order). This creates the
   tables, the Zome workspace and the four agents. It is safe to run twice.
3. Copy the connection string (Dashboard → Connect). You need it in step 3.

## 2. Email (Resend)

1. In Resend, add the domain `usezome.com` and add the DNS records it gives
   you in Cloudflare. They live on `send.usezome.com` and
   `resend._domainkey`, so the existing mail on the root domain is untouched.
2. Wait until Resend shows the domain as verified, then create an API key with
   **Sending access**.

## 3. The API (Cloudflare Worker)

```sh
cd api
npm install
npx wrangler login
npx wrangler secret put DATABASE_URL     # the Neon connection string
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put PLACES_API_KEY   # optional; Scout cannot search without it
npx wrangler deploy
```

Who can sign in is set in `ALLOWED_EMAILS` in `api/wrangler.toml`
(comma-separated). The other addresses are set there too.

Optional flags, off unless set:

- `ICM_ENABLED=1` loads the selected workflow's declared context into a run.
  Without it, runs behave exactly as before.
- `ICM_MODEL_ROUTING=1` allows plan/review to use a model approved for that
  role. No model is approved until a benchmark is recorded, so it has no
  effect yet.
- `EMAIL_VERIFY_API_KEY` enables mailbox verification. Without it, an email
  stops at `domain_verified` and is never marked `verified`.
- `DISCOVERY_MIN_INTERVAL_MS` (optional, default 1000) is the minimum gap between Overpass requests inside one discovery call.
- `OVERPASS_URL` points discovery at a specific Overpass mirror, tried before
  the built-in list. Use it during a provider outage; no deploy is needed.

After editing a workflow manifest, contract, or shared reference, regenerate
the runtime registry before deploying:

```sh
node api/scripts/generate-icm-registry.mjs
node _tools/validate_icm.mjs
```

The migrations `0008`–`0012` are additive. Apply them before deploying a Worker
that uses discovery or run events.

### Overture places (business listings for discovery)

Migration `0024_overture_places.sql` adds the `places` table. Apply it before
deploying the Worker. Then load the listings once:

1. GitHub → the repository → Settings → Secrets and variables → Actions → New
   repository secret: `DATABASE_URL`, the same Neon connection string the
   Worker uses.
2. Actions → **Overture places** → Run workflow. It takes about a minute and
   loads every Nigerian health business Overture lists (about 5,800 in the
   November 2026 release). After that it runs by itself on the 26th of each
   month and skips a release it has already loaded.

To load by hand instead: `pip install pyarrow fsspec aiohttp "psycopg[binary]"`
then `DATABASE_URL=... python api/scripts/import-overture.py`.

## 4. The dashboard (a Worker serving static files)

1. DNS: in Cloudflare, go to usezome.com → DNS and add a record. Type `AAAA`,
   name `agents`, IPv6 address `100::`, and Proxied (orange cloud) on. This
   only gives the routes a hostname to answer on.
2. Workers & Pages → Create application → From Git repository → pick the repo.
   - Project name: `zome-agents-web`
   - Build command: `npm run build`
   - Deploy command: `npx wrangler deploy`
   - Root directory (advanced): `web`

`web/wrangler.toml` routes `agents.usezome.com/*` to the dashboard. The API's
route `agents.usezome.com/api/*` is more specific, so it answers `/api`, and
the sign-in cookie stays first-party.

## 5. Replies (Resend receiving)

Replies come in through Resend on the subdomain `reply.usezome.com`. Mail to
@usezome.com itself stays with its current host. Do not turn on Cloudflare
Email Routing for usezome.com: it would replace the domain's MX records.

1. In Resend, go to Domains → Add domain → `reply.usezome.com`, and turn
   **Receiving** on. Add the MX record it shows (host `reply`) in Cloudflare
   DNS, set to DNS only. That record only covers reply.usezome.com.
2. In Resend, go to Webhooks → Add endpoint:
   `https://agents.usezome.com/api/inbound/resend`, event `email.received`.
   Copy its signing secret (`whsec_…`).
3. `npx wrangler secret put RESEND_WEBHOOK_SECRET` and paste it.

Each outreach email's Reply-To is `replies+<id>@reply.usezome.com`. Bilnions
checks the signature, fetches the text from Resend, files the reply against
its thread (the contact moves to Replied; a "stop" goes on the do-not-contact
list), and sends a copy to `bops@usezome.com`.

## 6. Zome (Tidy and Ledger read Zome)

Zome's API has a read-only window for these agents (Zome ADR-0072). Bilnions
holds a key, and Zome holds only the key's SHA-256. From a terminal with both
`wrangler` (in `api/`) and `flyctl` signed in, run this line. The key is never
shown on screen:

```sh
KEY=$(openssl rand -hex 32); printf %s "$KEY" | npx wrangler secret put ZOME_API_KEY && flyctl secrets set ZOME_AGENTS_KEY_SHA256=$(printf %s "$KEY" | shasum -a 256 | cut -d' ' -f1) -a myzome-api; unset KEY
```

Zome must be running the version with ADR-0072 (`treasury` merged into `main`
and deployed). To revoke access, unset `ZOME_AGENTS_KEY_SHA256` on Fly.

## Operations

Deploy order, migrations, what to watch, recovery and rollback are in
[docs/OPERATIONS.md](docs/OPERATIONS.md).

## Check it works
1. Open https://agents.usezome.com and sign in with the code that is emailed
   to you.
2. Connectors should show Groq and Email as connected.
3. Open Scout and ask it something. The steps appear as it works.

## Schedules

The Worker's cron runs every 30 minutes, on the hour and half hour (Lagos time is UTC+1). It was every 2 minutes, which kept Neon awake around the clock:
- each agent runs at its own time, if it has a standing task;
- the daily briefing runs on weekdays at 07:30;
- the weekly report runs on Mondays at 08:00.

## Tests

`cd api && npm test` needs a local Postgres. Set `DATABASE_URL_TEST`, or create
the role and database `za` / `zome_agents_test`. The tests replace Groq, Resend
and Places with stand-ins, so they send nothing.
