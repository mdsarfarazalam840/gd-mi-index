#!/usr/bin/env bash
# Local deploy: build for Cloudflare Pages and push to the gd-mi-index project.
# Prereqs: `npx wrangler login` once (uses YOUR Cloudflare session).
# Usage: ./scripts/deploy-local.sh [preview|production]
set -euo pipefail

ENV="${1:-preview}"
PROJECT="gd-mi-index"
BRANCH=$([ "$ENV" = "production" ] && echo "main" || echo "dev")

echo "==> Building (next-on-pages)"
npx --yes @cloudflare/next-on-pages@1

echo "==> Deploying to Cloudflare Pages ($ENV, branch=$BRANCH)"
npx --yes wrangler pages deploy .vercel/output/static \
    --project-name "$PROJECT" \
    --branch "$BRANCH"

echo "==> Done. Check the URL printed above."
