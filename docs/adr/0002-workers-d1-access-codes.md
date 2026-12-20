# 2. Cloudflare Workers + D1, access codes for sign-in

Date: 2026-12-18. Status: accepted.

## Context
Room Stager needs accounts per agency, billing records and a public URL. The host is Cloudflare Workers (free plan, commercial use allowed). Each staging is one ~2–9 MB JSON request that waits 15–30 s for the image model.

## Decision
- One Worker serves `public/` as static assets (`run_worker_first`, so every response gets the same headers) and the JSON API.
- D1 (SQLite) holds agencies, users, sessions, terms acceptances and a usage ledger. Workers Rate Limiting bindings do per-user limits.
- Sign-in uses **access codes** issued by us (`scripts/admin.mjs`), not email magic links. Agencies are onboarded by hand, so we already talk to each user; codes need no email provider, no deliverability work and no extra secret. Codes are ~99 bits, stored only as a keyed SHA-256, guarded by Turnstile and a per-IP throttle (10 per 15 minutes). Sessions are random 256-bit tokens in a `__Host-` HttpOnly, Secure, SameSite=Strict cookie, stored hashed, 30 days.
- No images are stored. They pass through to the model and back.

## Consequences
- Lost codes are rotated by us (`admin.mjs rotate`). Magic links can be added later behind `POST /api/auth/request` (currently 501) once there is self-serve signup.
- CPU per request is tight on the free plan; see `docs/deploy.md`.
