# Room Stager: notes for coding agents

Run `make check` before you finish. Every change ends with tests, a security review, a CHANGELOG entry and a Conventional Commit on a branch.

- **Commands:** `make setup`, `make run` (wrangler dev), `make check` (must pass before you finish), `make scan`, `make migrate`, `make upgrade`.
- **Layout:** `public/` is the page (static assets). `lib.mjs` holds the prompts, style/room lists, retailer allowlist and price parser, shared with the old `server.mjs`. `worker/` is the Cloudflare Worker: `index.js` routes, `auth.js`, `limits.js`, `images.js`, `gemini.js`, `links.js`, `http.js`. `migrations/` is D1 SQL.
- **API:** contract in `docs/api.md`; errors are problem+json with a plain-words `error` field the page shows as-is.
- **Config:** `wrangler.jsonc` vars; secrets via `wrangler secret put` (prod) or `.dev.vars` (local, never committed).
- **Every change ends with:** tests, `make check`, a security review, CHANGELOG entry, Conventional Commit on a branch.

## Project facts
- Workers free plan has ~10 ms CPU per request. Never `JSON.stringify`/regex-scan the multi-MB image strings: `checkImage()` does cheap checks and the upstream body is built by string concatenation (`worker/gemini.js`). Benchmarks in `docs/deploy.md`.
- No images are stored server-side. Don't add storage without updating `docs/deploy.md` (retention) and the privacy page.
- Shop links: every hop must pass `allowedUrl()` from `lib.mjs`. Don't relax it.
- Usage rows are the billing record: a `pending` row is reserved before each paid call and settled after.
