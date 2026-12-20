# Deploying Room Stager (Cloudflare Workers)

Nothing in this repo has been created on Cloudflare yet: no Worker, no D1 database, no secrets, no Turnstile widget.
Everything below is run by a person with the Cloudflare account. **Production deploys only after the owner approves going live.**

## Architecture
```
browser ──https──▶ Worker "room-stager" (run_worker_first)
                    ├─ static: public/ (ASSETS binding), /legal/*, robots.txt
                    ├─ /api/auth/*  ── D1: users, sessions, terms_acceptances, signin_attempts ── Turnstile siteverify
                    ├─ /api/usage   ── D1: usage
                    ├─ /api/stage   ── rate limit → D1 reserve → Gemini (image) → D1 settle
                    ├─ /api/shop    ── rate limit → D1 reserve → Gemini (detect boxes) → Gemini (google_search) → store pages (allowlist, ≤40 fetches)
                    ├─ /api/shop/similar ── rate limit → D1 reserve (units = crops) → Cloud Vision WEB_DETECTION → store pages (allowlist, ≤40 fetches)
                    └─ cron daily   ── purge sessions/attempts, close stuck ledger rows
```
Secrets: `GEMINI_API_KEY`, `HASH_SECRET`, `TURNSTILE_SECRET`, and optionally `VISION_API_KEY`. Vars in `wrangler.jsonc`.

### Per-item image search (Cloud Vision), off until enabled
- The page crops each detected item in the browser and sends the crops (about 384 px JPEGs) to `/api/shop/similar`. The Worker sends them to Cloud Vision `images:annotate` (`WEB_DETECTION`) and returns only allowlisted, checked store pages. Crops are not stored anywhere.
- Key: `VISION_API_KEY` (Worker secret) if set, otherwise `GEMINI_API_KEY`. On 2026-12-19 the Gemini key was refused by Vision with HTTP 401 `API keys are not supported by this API. Expected OAuth2 access token or other authentication credentials that assert a principal.` To turn it on: in Google Cloud, enable the Cloud Vision API on a billed project, create an API key restricted to the Cloud Vision API, then `npx wrangler secret put VISION_API_KEY` (and `--env dev`), and set `SHOP_IMAGE_SEARCH` to `"on"` in `wrangler.jsonc`.
- Cost: first 1,000 Web Detection units a month free per project, then about US$3.50 per 1,000 (`VISION_COST_USD` 0.0035 per crop in the ledger). Per-agency cap: `VISION_MONTHLY_UNITS` crops a month (default 300). Vision costs also count toward the agency and global daily spend caps.
- Migration `0003_usage_units.sql` rebuilds the `usage` table to add kind `vision` and a `units` column. Apply it (`wrangler d1 migrations apply`) before deploying this Worker.

## One-time setup (preview first)
```bash
cd room-stager
npm ci
npx wrangler login

# 1. Databases (copy each printed database_id into wrangler.jsonc: top level = prod, env.dev = preview)
npx wrangler d1 create room-stager-dev
npx wrangler d1 create room-stager

# 2. Schema
npx wrangler d1 migrations apply room-stager-dev --remote --env dev
npx wrangler d1 migrations apply room-stager --remote

# 3. Turnstile: Cloudflare dashboard → Turnstile → Add widget (Managed), hostnames = the preview
#    workers.dev host and the production domain. Put the SITE key in wrangler.jsonc vars
#    (TURNSTILE_SITE_KEY, prod and env.dev); the SECRET goes in below.

# 4. Secrets (prompted, never echoed; never put them in files or commit them)
openssl rand -hex 32      # use as HASH_SECRET; keep a copy in the password manager: admin.mjs needs it
npx wrangler secret put GEMINI_API_KEY   --env dev
npx wrangler secret put HASH_SECRET      --env dev
npx wrangler secret put TURNSTILE_SECRET --env dev
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put HASH_SECRET
npx wrangler secret put TURNSTILE_SECRET

# 5. Preview deploy (workers.dev, noindex, no routes)
#    First set env.dev ALLOWED_HOSTS to the real room-stager-dev.<subdomain>.workers.dev host.
npx wrangler deploy --env dev
```

## Issue an access code
```bash
export HASH_SECRET=...            # the same value as the Worker secret for that environment
node scripts/admin.mjs agency --name "Example Realty" --cap 200 > /tmp/agency.sql
npx wrangler d1 execute room-stager --remote --file /tmp/agency.sql      # prints the new agency id
node scripts/admin.mjs user --agency 1 --email agent@example.com > /tmp/user.sql   # prints the code once, to stderr
npx wrangler d1 execute room-stager --remote --file /tmp/user.sql
rm /tmp/agency.sql /tmp/user.sql
```
`rotate --email` issues a new code and signs the user out everywhere; `suspend --email` blocks them.
Send codes privately (not in the same email as the URL if you can avoid it).

## Go-live checklist (production, only on "go live")
1. **Gemini key is a PAID-tier key.** On the free tier Google may use prompts and images to improve its products, which the privacy page must not allow. Check in Google AI Studio → API keys that the key's project has billing enabled (paid tier) before `secret put`.
2. **Legal pages exist:** `public/legal/terms.html`, `privacy.html`, `acceptable-use.html`. `TERMS_VERSION` in `wrangler.jsonc` and `ACCEPT_VERSION` in `public/options.js` both equal the version in the published terms.
3. **Domain chosen** and set: in `wrangler.jsonc` set top-level `routes` to `[{ "pattern": "<domain>", "custom_domain": true }]` and `ALLOWED_HOSTS` to `<domain>`. Leave `env.dev.routes` as `[]`.
4. `TURNSTILE_SITE_KEY` set to the real site key; production secrets set (step 4 above).
5. Caps agreed: `DAILY_SPEND_CAP_USD` (default 10 = about 200 stagings a day across all agencies), `AGENCY_DAILY_USD` (default 3 per agency per day), `SHOP_MONTHLY_CAP` (default 100 searches per agency per month; per-agency override in `agencies.monthly_shop_cap`).
6. Workers plan decided (see below).
7. Check what is live before replacing anything: `npx wrangler deployments list`.
8. Deploy: `npx wrangler deploy`
9. After deploy:
   ```bash
   curl -sI https://<domain>/ | grep -iE "^(HTTP|strict-transport|content-security|x-robots)"
   curl -s https://<domain>/robots.txt                 # Disallow: / (it's a signed-in tool, not a marketing page)
   curl -s https://<domain>/api/auth/session          # {"methods":["code"],...,"signedIn":false}
   curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: evil.example' https://<domain>/   # 421 or a Cloudflare error, never the app
   ```
   Then sign in with a test code, accept the terms, stage one photo, check `/api/usage`, and delete the test user.

Rollback: `npx wrangler rollback` (previous version). D1 migrations are forward-only; keep them additive.

## Local development
```bash
make setup                  # creates .dev.vars from .dev.vars.example (Turnstile always-pass test keys)
# fill GEMINI_API_KEY (a paid-tier key) and a 32+ char HASH_SECRET in .dev.vars
make migrate                # local D1
make run                    # http://localhost:8787
node scripts/admin.mjs agency --name Test > /tmp/a.sql && npx wrangler d1 execute room-stager-dev --local --env dev --file /tmp/a.sql
HASH_SECRET=<same as .dev.vars> node scripts/admin.mjs user --agency 1 --email you@example.com > /tmp/u.sql && npx wrangler d1 execute room-stager-dev --local --env dev --file /tmp/u.sql
make test                   # node:test (lib) + vitest in the Workers runtime (mocks Gemini, Turnstile, stores)
```
`make run-node` still runs the old single-user Node prototype (`server.mjs`) on 127.0.0.1:8787 for prompt work; the page treats a 404 from `/api/auth/session` as that mode.

## Data and retention
| Data | Where | Kept |
|---|---|---|
| Room photos, furniture photos, staged images | Not stored. Held in Worker memory for the request, sent to the Gemini API, returned to the browser. | 0 days on our side. Google's paid-tier API terms govern their side (not used for training; kept briefly for abuse monitoring per their terms). |
| Logs (Workers Logs) | Cloudflare | Event, user id, agency id, style, room, status, timings. Never image data, emails, codes, cookies or keys (a test checks this). Cloudflare keeps Workers Logs for a few days (3 on free, 7 on paid at the time of writing), well inside the 90-day maximum in the privacy terms. |
| Accounts, sessions | D1 | Sessions 30 days, purged daily after expiry. Users until deleted (`DELETE /api/account` or by us). |
| Sign-in attempts | D1 | Keyed IP hash + time, purged after 1 day. |
| Terms acceptances | D1 | User, agency, version, time, keyed IP hash. Kept as the consent record; the user link is removed on account deletion. |
| Usage ledger | D1 | One row per staging/search with cost estimate: the billing record. Kept (ATO record-keeping is 5 years). On account deletion billable rows (pending, ok, unknown) are kept with the user, style and room removed; only failed rows (cost 0) are deleted. |

`RETENTION_DAYS` (default 30): the auto-delete period for any image that is ever stored server-side. Nothing is stored today, so the cron has nothing image-related to purge. If image storage is added (e.g. R2 for a gallery), the daily cron must delete objects older than `RETENTION_DAYS` and the privacy page must say so first.

## Free plan or Workers Paid?
**Measured CPU** (Node on an M-series Mac, which is roughly comparable to Workers' V8; production CPU may be higher):

| Step | 2 MB room photo |
|---|---|
| Read + decode request text | ~0.7 ms |
| `JSON.parse` request | ~1.7 ms |
| `checkImage` (quote scan + header) | ~0.3 ms |
| Build upstream body (concat) + encode | ~1.1 ms |
| `JSON.parse` model response (~3 MB) | ~1.7 ms |
| Build our response | ~0.4 ms |
| **Total per staging** | **~5–6 ms** |

For comparison, `lib.validate()`'s base64 regex alone costs ~33 ms, which is why the Worker doesn't use it.
With 4 furniture refs (~9 MB body) a staging is ~11 ms or more. Shop the look parses up to 40 store pages (up to 1 MB each, ~0.2 ms per MB for the price scan), plus the request parse, so ~5–12 ms.

**Verdict:**
- Free (10 ms CPU, 50 subrequests, 100k requests/day) runs the plain staging flow with little margin. It was used for the local end-to-end test and works.
- Stagings with furniture refs and shop-the-look are likely to go over 10 ms some of the time. Cloudflare tolerates occasional overruns, but that isn't guaranteed; when it doesn't, the user gets an error after the model has already been paid for.
- Shop the look used 27 of the 50 free subrequests in the real test, which is fine, but there is no room to raise the link-check budget.
- **Recommendation: Workers Paid (US$5/month) before selling it.** Paid gives 30 s of CPU by default and far more subrequests. That is the owner's call; nothing here needs changing except optionally adding `"limits": { "cpu_ms": 1000 }` to cap runaway CPU.

## Departures from the house web-app template
- **No Dockerfile, nginx or compose:** the app runs on Cloudflare Workers, so there's no container. `make docker-build` explains this and exits. Security headers and CSP that nginx sets in the template are set by `worker/http.js` on every response instead.
- **No Vite/TypeScript/React build:** the page is plain ES modules in `public/` (built by the frontend work), and the Worker is plain JS bundled by wrangler. `make build` is `wrangler deploy --dry-run`.
- **Tests:** vitest runs inside the Workers runtime (`@cloudflare/vitest-plugin`, local D1) rather than jsdom; `lib.mjs` keeps its `node:test` tests. No coverage gate yet.
- **`make migrate`** applies D1 migrations locally; remote migrations are a deliberate manual step (above).
- **Dev container:** not added; `make setup` + Node 24 (`.nvmrc`) is all that's needed.
- **CI** runs lint, tests, the dry-run build and `npm audit`; it never deploys.
