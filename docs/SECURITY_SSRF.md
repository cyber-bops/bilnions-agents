# SSRF protection for website fetching

Status: Stage 0 hotfix (not deployed). Code: `api/src/safe-fetch.ts`. Tests: `api/test/safe-fetch.test.ts`.

## Rule

A URL supplied by a model, a user, a merchant record or a search result is fetched only through
`safeFetch`. The tools `read_website`, `find_email` and the contact check `websiteReachable` all do.
Fixed provider hosts (Groq, Resend, Tavily, Overpass, Nominatim, Photon, Google Places, Zome, the
DoH resolver) are not model-controlled and still use `d.fetch` directly.

## What is enforced, on every hop

| Control | Behaviour |
|---|---|
| Scheme | `http` and `https` only |
| Credentials | URLs with a username or password are refused |
| Ports | 80 and 443 only (other ports, including 8080 and 8443, are refused) |
| Literal IPs | private, loopback, link-local (incl. `169.254.169.254`), CGNAT, multicast, reserved, documentation ranges refused for IPv4 and IPv6; IPv4-mapped, NAT64, 6to4 and Teredo forms are unwrapped or refused; decimal, hex and octal spellings are normalised by the URL parser and then checked |
| Names | `localhost`, `*.local`, `*.internal`, `*.localdomain`, single-label hosts, metadata host names refused |
| DNS | A and AAAA answers (DNS over HTTPS) must ALL be public; if the lookup cannot be completed the fetch is refused (fail closed) |
| Redirects | followed by hand (`redirect: 'manual'`), each target fully re-validated, at most 3 |
| Time | one deadline across all hops (default 8 s), also enforced while reading the body |
| Size | body read through a cap (default 400 000 bytes); declared sizes far over the cap are refused |
| Content type | HTML, XHTML, plain text, JSON by default; anything else refused |
| Reporting | URLs in errors and redirect records have credentials removed and sensitive query values (`token`, `key`, `secret`, `password`, `auth`, `sig`, `session`, `code`, …) replaced |
| Identity | `User-Agent: BilnionsBot/1.0 (+https://agents.usezome.com)` |

## Residual risk (not closed, by platform limits)

1. **DNS rebinding (time-of-check / time-of-use).** A Worker cannot resolve names itself and cannot
   pin `fetch` to the address that was checked. `safeFetch` checks the name over DoH, then `fetch`
   resolves it again. A hostile authoritative DNS server could return a public address to the DoH
   resolver and a private one to the Worker's own resolution. This narrows the window; it does not
   close it. Cloudflare's network does not route Worker subrequests into a customer's private
   address space, which limits impact, but that is a platform property this code does not verify
   and must not be relied on as the control.
2. **DoH resolver trust.** The check trusts `cloudflare-dns.com`. If it is down, fetches fail
   closed (no website reads) rather than open.
3. **Redirect hosts.** Every hop is re-checked, but a public site can still redirect a read to a
   different public site; that is allowed.
4. **Third-party extraction.** `read_website` may hand a validated URL to Tavily Extract, which
   fetches it from Tavily's network under Tavily's own rules.
5. **Response content.** A fetched page is untrusted text. It is wrapped in `<untrusted>` blocks
   and cannot grant a tool permission, but a model can still be influenced by it. Code, not the
   prompt, is the boundary (strict tool arguments, provenance gating, approvals).
6. **Not yet implemented here:** robots.txt, per-domain request spacing and crawl budgets (Phase C).

## Operational notes

- A site that only serves on a non-standard port will not be read. This is deliberate.
- If DoH is unreachable, `verify_contact` reports website status `found` (not `reachable`)
  because the check did not run; it does not mark the site down.
