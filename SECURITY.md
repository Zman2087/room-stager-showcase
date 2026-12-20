# Security policy

## Reporting a vulnerability
Please report privately via GitHub Security Advisories ("Report a vulnerability" on the Security tab) rather than a public issue. You'll get an acknowledgement within 3 working days and a fix plan within 14 days for confirmed issues.

## Supported versions
Only the latest release on `main` receives security fixes.

## How this project stays secure
- Every change runs `make check` (lint, tests, security scan) locally and in CI.
- Dependencies are updated automatically (Renovate) and scanned nightly for known CVEs.
- Secrets are never committed; configuration comes from environment variables.
