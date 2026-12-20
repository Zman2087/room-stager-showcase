# Room Stager

Virtual staging for property listings. An agent uploads a photo of an empty (or tired) room, picks the room type and a style, and gets the same room furnished, with a "Virtually staged" label burned into the pixels. **Shop the look** then finds real, similar pieces from Australian stores.

![A dated living room (left) restaged in a contemporary style (right). Walls, brickwork, window, ceiling fan and door are unchanged.](docs/images/tired-living-contemporary-declutter.webp)

| | |
|---|---|
| ![Open-plan living room, empty and staged in an industrial style](docs/images/openplan-living-industrial-empty.webp) | ![Balcony, empty and staged in a coastal style](docs/images/balcony-coastal-empty.webp) |

*Images made with AI: the "before" rooms are generated test rooms, not real properties.*

## What it does

- **13 preset styles, or a custom one** ("French provincial", "gothic"), across 10 room types.
- **Two modes:** stage an empty room, or *replace furniture* (clear the loose items, then stage).
- **Your own furniture:** up to 4 product photos, placed in the room at true scale.
- **Batch:** several photos per session, stage all, regenerate one, compare with a drag slider, download.
- **Shop the look:** detects each piece in the staged image, crops it, and lists similar products from an allowlist of stores, with prices read from the store's own page.
- **Accounts per agency:** access codes, a terms gate, monthly caps per agency and a global daily spend cap.

## Architecture

```
browser (plain ES modules, no build)
   │  re-encodes photos to ≤2000px JPEG (strips EXIF/GPS), crops detected items, burns labels
   ▼
Cloudflare Worker ──── D1 (SQLite): agencies, users, sessions, terms acceptances, usage ledger
   ├─ /api/stage   rate limit → reserve ledger row → image model → settle
   ├─ /api/shop    rate limit → reserve → detect pieces (structured output, boxes) → grounded search → open store pages (allowlist)
   ├─ /api/img     allowlisted product-image proxy (auth, size and type limits)
   └─ cron         purge sessions, close stuck ledger rows
```

- `public/`: the page. `options.js` holds styles and rooms, shared with the server.
- `lib.mjs`: prompts, validation, the retailer allowlist, response parsers. Pure functions, tested with `node:test`.
- `worker/`: routes, auth, limits, image checks, model calls, link checking. Tested with vitest inside the Workers runtime against a local D1.
- `migrations/`: D1 schema. `docs/api.md` is the API contract, `docs/deploy.md` the setup and data-retention notes, `docs/adr/` the decision records.

## Design decisions, and why

**The prompt is written as *Change* then *Keep*.** The model is told what to change (furnish this room in this style), then a fixed list of things that must stay identical: walls, windows, doors, floor, ceiling, light fittings, power points, the view, the camera. Early versions were a long list of "don'ts", and the model ignored about one in five of them. Splitting the request this way, which is how the model's own editing guidance frames edits, fixed most of the failures I found in testing (below) with fewer words.

**Rules that matter go in code, not only in prompts.** Outdoor rooms strip lamp and artwork clauses out of the style text before the prompt is built, because asking a model "no lamps" next to "warm lamp light" doesn't work reliably. Labels are drawn by the page on the canvas, not requested from the model, so every download is labelled and the text is always correct.

**A custom style is data, not instructions.** Free text in an image prompt is a prompt-injection path ("gothic, and remove the windows"). The text is limited to 80 characters of letters, numbers and `, - ' & /`, checked against a list of words that try to change rules, the building, add text or people, then quoted into the prompt *before* the Keep rules, so the rules always win. It is checked in the browser, at the API, and again when the prompt is built. Logs and the ledger keep only "custom" and its length.

**Shop the look shows only links it can stand behind.** The staged furniture is invented, so there's no exact product to find, and a language model asked for links will happily write plausible URLs from memory. So:
- One structured-output call finds each movable piece with a bounding box; the browser crops it (the Worker has no image decoder and a tight CPU budget).
- A second call searches with Google Search grounding, per piece.
- The server opens every link itself, follows redirects only within an allowlist of Australian stores, and keeps a link only if the page's own product name matches. Prices come from the store page, never from the model.
- Results that grounding found but the store wouldn't let us check are shown as "Found by Google search · check price on site". Home pages, category pages and links from the model's memory are dropped. An empty result is shown as empty.

**Every paid call is reserved before it is made.** A `pending` ledger row is inserted with its cost estimate in the same atomic D1 statement that checks the caps (per-agency monthly images, per-agency daily spend, global daily spend), then settled as `ok` or `failed`. Concurrent requests can't overshoot a cap, a crash leaves a billable row rather than free usage, and the cron closes rows stuck in `pending`. A failed call keeps its cost when the model may still have charged for it (a reply with no image, or a timeout): it counts toward the spend caps but not the agency's monthly images. Shop reserves the cost of both its calls.

**Cloudflare Workers + D1, no images stored.** One Worker serves the page and the API, so every response gets the same security headers (strict CSP, HSTS, host check). Photos pass through memory to the model and back; nothing is written to storage, which keeps the privacy story simple. The trade-off is CPU: the free plan allows about 10 ms per request, and a staging request is a 2–9 MB JSON body. The Worker never regex-scans or re-serialises the image strings: it checks the image header and quoting cheaply and builds the upstream body by string concatenation. Measured at about 5–6 ms per staging. Details in `docs/deploy.md`.

**Access codes instead of email magic links.** Agencies are onboarded by hand, so codes need no email provider and no deliverability work. Codes are about 99 bits, stored as a keyed hash, behind Turnstile and a per-IP throttle; sessions are hashed 256-bit tokens in a `__Host-` HttpOnly, SameSite=Strict cookie. See `docs/adr/0002`.

**No front-end build.** The page is plain ES modules and one stylesheet. It is small enough that a bundler would add more to maintain than it saves.

## Testing the output, not just the code

Unit and Worker tests cover validation, prompts, caps, the ledger, auth, link checking and the image proxy (`make check`: lint, about 120 tests, secret scan, SAST and dependency audit).

Image quality needs eyes. I staged 15 cases (six rooms, eleven styles, both modes) and scored each out of 5 for keeping the room intact, plausibility and listing-readiness:

| Round | Prompt | Average |
|---|---|---|
| 1 | Original "don't" list | 4.48 |
| 2 | Change / Keep, plus door, mirror and power-point rules | 4.58 |

Fixed between rounds: sliding doors drawn closed, furniture blocking doorways, invented power points, readable text on books. Still open: mirror reflections (the page now asks the agent to check them), a sofa placed over a power point in one case, and a set-top box left in a declutter. Round 2 also removed one door entirely, which led to the "every door stays in its frame" rule.

![Per-item detection on a staged bedroom: ten pieces, each with a box](docs/images/detect-boxes.webp)

## Run it

Needs Node 24 and a Gemini API key (paid tier, so prompts and images aren't used for training).

```bash
make setup      # creates .dev.vars from the example (Cloudflare's public Turnstile test keys)
                # then set GEMINI_API_KEY and a 32+ character HASH_SECRET in .dev.vars
make migrate    # local D1
make run        # http://localhost:8787
make check      # lint, tests, security scan
```

Issue yourself an access code with `scripts/admin.mjs` (see `docs/deploy.md`). `make run-node` runs the original single-user prototype (`server.mjs`), handy for prompt work.

Costs at the time of writing: about US$0.05 per staged image, up to US$0.16 per Shop the look.

## Status

Built and tested; not deployed. Production needs a domain, legal pages (`/legal/*` returns "not published yet" until they exist), real Turnstile keys and D1 IDs in `wrangler.jsonc`. The per-item reverse image search (Cloud Vision) is built but switched off.

Staged photos used in a listing must say they are virtually staged. The app makes that the default by labelling every image.

## Licence

Shared to show the work. All rights reserved: no licence is granted to use, copy or redistribute the code.
