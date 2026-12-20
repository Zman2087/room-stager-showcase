# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - 2026-12-20
First public version.

### Added
- Staging: 13 preset styles or a custom style, 10 room types, empty-room and replace-furniture modes, up to 4 furniture reference photos, batch staging, drag-slider compare, labelled downloads.
- Shop the look: per-item detection with boxes, browser-side crops, grounded search per piece, store pages checked against an allowlist, prices read from the store page, product-image proxy.
- Cloudflare Worker backend: access-code sign-in with Turnstile, terms gate, D1 usage ledger with atomic cap reservation, per-agency and global caps, rate limits, daily housekeeping, strict security headers.
- Failed model calls that may still have been billed keep their cost for the spend caps.
- Original single-user Node prototype (`server.mjs`) for prompt work.
