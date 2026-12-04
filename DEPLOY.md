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

## 5. Replies (Cloudflare Email Routing)

1. Open usezome.com → Email → Email Routing. Add the subdomain
   `reply.usezome.com`; Cloudflare adds its MX records. This does not affect
   mail to `@usezome.com`.
2. Under Destination addresses, add and verify `bops@usezome.com`.
3. Add a routing rule for `reply.usezome.com`: catch-all → **Send to a
   Worker** → `zome-agents-api`.

Each outreach email's Reply-To is `replies+<id>@reply.usezome.com`. A reply is
stored against its thread, the contact moves to Replied, and a copy is
forwarded to `bops@usezome.com`. A "stop" reply puts the sender on the
do-not-contact list.

## Check it works

1. Open https://agents.usezome.com and sign in with the code that is emailed
   to you.
2. Connectors should show Groq and Email as connected.
3. Open Scout and ask it something. The steps appear as it works.

## Schedules

The Worker's cron runs every 15 minutes (Lagos time is UTC+1):
- each agent runs at its own time, if it has a standing task;
- the daily briefing runs on weekdays at 07:30;
- the weekly report runs on Mondays at 08:00.

## Tests

`cd api && npm test` needs a local Postgres. Set `DATABASE_URL_TEST`, or create
the role and database `za` / `zome_agents_test`. The tests replace Groq, Resend
and Places with stand-ins, so they send nothing.
