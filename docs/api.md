# Room Stager API

The contract between the page (`public/api.js`) and the Worker (`worker/index.js`). JSON in and out, same origin, a session cookie.

## Conventions
- **Errors:** any non-2xx is `application/problem+json` with `{ type, title, status, detail, error }`. `error` (= `detail`) is plain words for an agent; the page shows it as-is.
- **Status codes:** 400 bad input · 401 signed out · 402 plan used up · 403 terms not accepted / wrong origin / failed challenge · 409 old terms version · 413 too big · 415 not JSON · 421 wrong host · 422 the model gave no image or refused the photo · 429 slow down · 501 not offered · 502/503/504 upstream trouble.
- **CSRF:** every non-GET API call must send an `Origin` header equal to the site's own origin, else 403. Requests to any host not in `ALLOWED_HOSTS` get 421 (DNS-rebinding guard).
- **Session:** cookie `__Host-rs_session` (HttpOnly, Secure, SameSite=Strict, 30 days). Not readable by page script.
- **Headers on every response:** strict CSP (`default-src 'self'`; scripts from self and `https://challenges.cloudflare.com` for Turnstile; no inline scripts; `frame-ancestors 'none'`), nosniff, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, COOP, Permissions-Policy, `X-Robots-Tag: noindex`, HSTS over https. API responses are `no-store`.

## Static files
`/`, `/app.js`, `/api.js`, `/options.js`, `/image.js`, `/app.css` from `public/`. `lib.mjs` imports `public/options.js`, so the Worker validates against the same style, room and mode lists the page shows (wrangler bundles it).
`/legal/terms`, `/legal/privacy`, `/legal/acceptable-use` serve `public/legal/<name>.html`; until those files exist they return a 404 "not published yet" page. `/robots.txt` disallows everything. `/healthz` → `{ ok: true }`.

## Auth
| Call | Body | Returns |
|---|---|---|
| `GET /api/auth/session` | – | `{ signedIn, email?, agency?, accepted?, methods: ["code"], termsVersion, turnstileSiteKey? }` |
| `POST /api/auth/code` | `{ code, turnstile }` | `{ ok: true, ...session }` + cookie. 401 wrong code, 403 challenge failed, 429 too many tries |
| `POST /api/auth/request` | `{ email, turnstile }` | **501** "Email sign-in isn't available. Use the access code you were sent." (magic links are not offered yet) |
| `POST /api/auth/accept` | `{ version }` | `{ accepted: version }`. 409 if `version` isn't the current `TERMS_VERSION` ("2026-12-18") |
| `POST /api/auth/signout` | – | `{ ok: true, signedIn: false }` and the session is deleted server-side |

- `accepted` is the version the user accepted, or `null`. The page compares it with `ACCEPT_VERSION` in `options.js`.
- Acceptance is stored in D1 with user, agency, terms version, timestamp and a keyed hash of the IP.
- Codes are case- and separator-insensitive (`abcde fghjk…` works).

## Usage
`GET /api/usage` → `{ used, limit, remaining, period: "this month", periodStart, searches, searchLimit }`.
`used` counts this agency's stagings since the 1st of the month (Sydney time), including ones in progress; failed stagings don't count. `limit` is the agency's monthly cap. `searches` / `searchLimit` are the same for shop-the-look.

**Caps** (checked and reserved in one atomic D1 statement, so parallel requests can't overshoot; in-progress calls count):
- per agency per month: stagings (`agencies.monthly_image_cap`) and searches (`agencies.monthly_shop_cap`, else `SHOP_MONTHLY_CAP`, default 100) → 402 `plan-limit` / `search-limit`
- per agency per day: estimated spend ≤ `AGENCY_DAILY_USD` (default 3) → 402 `daily-limit`
- whole service per day: estimated spend ≤ `DAILY_SPEND_CAP_USD` (default 10) → 503 `busy`

## Stage
`POST /api/stage` (signed in, current terms accepted)
```json
{ "image": "<base64 JPEG>", "mime": "image/jpeg", "style": "hamptons", "room": "living room",
  "mode": "empty",
  "refs": [ { "image": "<base64>", "mime": "image/jpeg" } ] }
```
- `mode`: `"empty"` (default) or `"declutter"`. `style`, `room`, `mode` must be in `public/options.js`.
- Custom style: send `"style": "custom"` with `"customStyle": "French provincial"`. `cleanCustomStyle()` in `public/options.js` checks it in the browser and again on the server:
  - it trims the text and collapses whitespace;
  - it allows 2–80 characters of letters (accented letters too), digits, spaces and `, - ' & /`;
  - it rejects any word in `CUSTOM_STYLE_BANNED`, which covers rule-changing words, building parts, text and logos, people, unsafe content and URL parts.
  - Anything else returns 400 `bad-choice` with a message the agent can read, and nothing is reserved.
  - The cleaned text goes into the prompt as quoted data: `Style: furnish in a "<text>" interior style, interpreted as furniture, soft furnishings and decor only, tasteful and suitable for a property listing.` The Keep and never rules follow it unchanged, so they always win.
  - The ledger and logs record only `style: "custom"`, plus `customLen` in the `stage_ok` log. The text itself is never stored or logged.
- `image` and each ref: base64 (no data: prefix), `image/jpeg`, `image/png` or `image/webp`, at most ~3 MB decoded each, long edge at most **2600 px** (read from the file header). The browser sends ≤2000 px JPEGs.
- `refs`: optional, up to 4. Whole body at most 9 MB.
- The Worker does not call `lib.validate()`: its full base64 regex costs ~30 ms of CPU on a 3 MB photo, over the Workers budget. `checkImage()` in `worker/images.js` enforces the same rules cheaply (type, size, no characters that could break the JSON, header decodes as the stated type).
- Prompt: `buildPrompt(style, room, mode, refs.length, customStyle)`. Outdoor rooms (`OUTDOOR_ROOMS`) get no lamps, cords, wall art or electronics, and lamp and art clauses are removed from the style text. Parts sent upstream: `[text, room, ...refs]` as `inline_data`.
- Returns `{ image: "<base64>", mime, used, max }`. The page labels the image before it shows or downloads it.
- Order of checks: sign-in → terms → rate limit (6/min per user) → body → choices → images → caps (one atomic reservation: monthly 402, agency daily 402, global daily 503) → model call. A ledger row is reserved before the model call and marked ok (charged) or error (cost 0) after.

## Shop the look
`POST /api/shop` with `{ image, mime, style, room }`, plus `customStyle` when `style` is `"custom"` (checked the same way as for staging), using the staged, unlabelled image →
```json
{ "items": [ { "piece": "sofa", "look": "linen slipcover",
    "matches": [ { "name": "Montauk Sofa", "store": "Temple & Webster",
                   "url": "https://www.templeandwebster.com.au/…", "price": { "amount": 999, "currency": "AUD" } } ] } ],
  "checkedAt": "2026-12-18T07:00:02.573Z" }
```
- One search per call (3/min per user), logged in the ledger as `shop` and counted against the agency's monthly search cap and daily spend share.
- Every link is opened by the Worker before it is returned: the grounding redirect is followed, every hop must be on the retailer allowlist (`RETAILERS` in `lib.mjs`), dead links (404/410) and off-list redirects are dropped, items left with no links are dropped. `price` appears only when read from the store's own page. Up to 40 link fetches per call.

**Per item (since 2026-12-19).** The same call first asks the model to list every movable piece with a box (structured output, validated), then runs the text search per item id. When detection works, each item also has `id`, `category` and `box` (`[ymin, xmin, ymax, xmax]`, 0–1000), items with no links are kept (the page shows their crop), and the response has `imageSearch: true|false`. If detection fails, the old text-only answer is returned. Detection and search are one `shop` row in the ledger.
- Each match has `verified`. `true`: we opened the store's product page (product JSON-LD or `og:type` product, not a listing) and its own name matches; `name`, `price` and `image` (the store's product picture) come from that page. `false`: the URL came from Google Search grounding (a grounding redirect or `groundingChunks`) but the store blocked our check, so there is no price. Every other link is dropped, including links the model wrote from memory, home pages and listings.
- `searched: false` means the reply had no grounding (no chunks and no grounding redirects). No text links are used, and items come back with empty `matches`.

`GET /api/img?u=<picture URL>` (signed in, 60/min) → the picture, `cache-control: private, max-age=86400`. Accepts only https URLs on a listed store's domain or subdomain, or a listed store CDN path (`IMAGE_CDNS`), re-checked on every redirect; raster image types only; 2 MB cap and 6 s timeout. Errors: 400 off-list, 415 not an image, 413 too big, 502/504 upstream.

`POST /api/shop/similar` with `{ crops: [ { id, image, mime } ] }` (1–10 crops, ≤300 KB each, `id` from `/api/shop`) →
`{ items: [ { id, matches: [ { name, store, url, price? } ] } ], checkedAt }`, or `{ items: [], unavailable: true }` when image search is off or Vision refuses (the page keeps the text results). Reverse image search per crop (Cloud Vision `WEB_DETECTION`): only `https` pages on the allowlist (and the Australian section of global stores), served as HTML, checked like text links. Billed as one `vision` ledger row with `units` = crops, reserved atomically against the agency's monthly `VISION_MONTHLY_UNITS` and the daily spend caps. The page shows image matches first, then text matches, deduped by URL, each labelled "Similar item".

`POST /api/shop/check` with `{ url }` → `{ status: "live", url, price? }` or `{ status: "gone" | "unchecked", url? }`. Re-checks one link (60/min per user).

## Account
`DELETE /api/account` with `{ "confirm": true }` → `{ ok: true, deleted: true }` and the cookie is cleared.
- Deletes the user, their sessions, and their failed (`error`, cost 0) usage rows.
- Keeps the minimum for billing and consent records: billable usage rows (`ok`, `pending`, `unknown`: kind, cost, date, agency) with the user, style and room removed, and terms acceptances with the user removed.
- If no users remain in the agency, the agency is marked deleted and its name replaced with "Deleted agency".
