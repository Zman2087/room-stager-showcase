# Room Stager: the only entry point for humans, agents and CI. GNU make 3.81 compatible.
# Follows the house web-app template; departures (Workers instead of nginx/Docker) are in docs/deploy.md.
SHELL := /bin/bash

.DEFAULT_GOAL := help
.PHONY: setup fmt lint test scan check run run-node build migrate upgrade docker-build deploy-dev clean help

setup: ## Install dependencies (npm ci) and pre-commit hooks; copy .dev.vars.example if needed
	npm ci
	@test -f .dev.vars || { cp .dev.vars.example .dev.vars && chmod 600 .dev.vars && echo "Created .dev.vars: fill in GEMINI_API_KEY and HASH_SECRET"; }
	@if command -v pre-commit >/dev/null 2>&1; then pre-commit install; else echo "pre-commit not found: skipping hooks (pipx install pre-commit)"; fi

fmt: ## Format and auto-fix
	npm run fmt

lint: ## Prettier check + eslint (recommended + security) on the Worker, tests and scripts
	npm run lint

test: ## lib tests (node:test) + Worker tests (vitest, Workers runtime, local D1)
	npm test

scan: ## Security scan: secrets, SAST, dependency CVEs (+ npm audit)
	bash scripts/security-scan.sh .

check: lint test scan ## What CI runs

run: ## wrangler dev on http://localhost:8787 with local D1 (run `make migrate` once first)
	npm run dev

run-node: ## The old dependency-free Node prototype server (no accounts), for quick prompt work
	npm run dev:node

build: ## Bundle the Worker without deploying (wrangler --dry-run) into dist/
	npm run build

migrate: ## Apply D1 migrations to the LOCAL dev database (remote: see docs/deploy.md)
	npm run db:migrate:local

upgrade: ## Update dependencies within their major versions, then re-check
	npx --yes npm-check-updates@23.1.1 --upgrade --target minor
	npm install
	npm audit --omit=dev
	$(MAKE) lint test

docker-build: ## Not used: Workers run on Cloudflare, not in a container (see docs/deploy.md)
	@echo "room-stager deploys to Cloudflare Workers; there is no image to build."

deploy-dev: ## Deploy the preview (env.dev, workers.dev). Production is manual and only on "go live".
	npx wrangler deploy --env dev

clean: ## Remove build output, coverage, local wrangler state and node_modules
	rm -rf dist coverage .wrangler node_modules

help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  %-14s %s\n", $$1, $$2}'
