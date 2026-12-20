# CI/CD Deployment Guide — Cloudflare Pages

The pipeline lives in `.github/workflows/deploy.yml` and does **build → secret
sync → deploy** in one run. Nothing has to be deployed by hand, and no
environment variables need to be typed into the Cloudflare dashboard: the
workflow pushes them from GitHub Secrets.

## Pipeline Architecture

```
Push to Feat-new-ui-and-tech-specific → Build & Lint → Deploy Preview
PR to master                          → Build & Lint → Deploy Preview
Push to master                        → Build & Lint → ⏸ approval → Deploy Production
Manual (workflow_dispatch)            → Build & Lint → Deploy Preview (on that ref)
```

| Job | What it does |
| --- | --- |
| `🔨 Build & Lint` | `npm ci` (runs `postinstall` → `scripts/copy-libass.mjs`), `next lint --max-warnings=0`, `npx @cloudflare/next-on-pages@1`, uploads `.vercel/output/static` as the `pages-build` artifact |
| `🚀 Deploy Preview` | ensures the Pages project exists, syncs runtime secrets, `wrangler pages deploy --branch=dev` |
| `🌍 Deploy Production` | same, `--branch=master` (the project's production branch); behind the `Production` environment approval gate |

### Live URLs

| Environment | URL |
| --- | --- |
| Production | https://gd-mi-index-150.pages.dev |
| Preview alias (branch `dev`) | https://dev.gd-mi-index-150.pages.dev |
| Per-deployment preview | `https://<hash>.gd-mi-index-150.pages.dev` (printed in the job summary) |

> [!NOTE]
> The Pages project is `gd-mi-index`, but its `*.pages.dev` subdomain is
> `gd-mi-index-150` because the plain name was already taken on Cloudflare.
> This is why `PAGES_URL` is set at the top of the workflow.

### What about "Workers"?

There are no standalone Cloudflare Workers in this repo — no `wrangler deploy`
target. The only worker is the **Pages Function** (`_worker.js`) that
`@cloudflare/next-on-pages` generates for the edge API routes. It is uploaded
together with the static assets by `wrangler pages deploy` (the log shows
`Compiled Worker successfully` / `Uploading Worker bundle`), so a single
deployment ships both the website and the worker.

## One-time Setup (already done)

1. **Cloudflare Pages project** `gd-mi-index`, production branch `master`. The
   workflow creates it automatically if it is missing.
2. **GitHub Secrets** (`Settings → Secrets and variables → Actions`):

| Secret | Required | Used for |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | yes | deploy + project/secret API calls (needs *Cloudflare Pages: Edit*) |
| `CLOUDFLARE_ACCOUNT_ID` | yes | target account |
| `GOOGLE_CLIENT_ID` | yes | Drive OAuth (runtime) |
| `GOOGLE_CLIENT_SECRET` | yes | Drive OAuth (runtime) |
| `GOOGLE_REFRESH_TOKEN` | yes | primary server credential (runtime) |
| `GOOGLE_ACCESS_TOKEN` | optional | static fallback token (runtime, expires ~1h) |
| `GOOGLE_REDIRECT_URI` | optional | defaults to `https://gd-mi-index-150.pages.dev/api/auth/callback` |
| `SITE_PASSWORD` | optional | **enables the access gate** (30-day signed cookie). If unset, the site is publicly readable |
| `ALLOWED_ORIGIN` | optional | passed to the build, see the CORS caveat below |

3. **GitHub Environments**: `Production` has a required reviewer; `Preview` has none.

## How runtime secrets reach Cloudflare

`scripts/sync-pages-secrets.mjs` turns the GitHub Secrets above into the JSON
payload for `wrangler pages secret bulk`, which the deploy jobs run for both the
`preview` and `production` environments of the Pages project. Only
`NEXT_PUBLIC_*` variables are inlined at build time — everything the edge routes
read (`GOOGLE_*`, `SITE_PASSWORD`) must exist as a Pages secret, which is exactly
what this step does. Required secrets missing from GitHub fail the job early
with a clear message.

After changing a secret in GitHub, re-run the workflow (or push) to sync it. No
redeploy is needed for the value to take effect once synced.

## Access gate ("Private Library" screen)

When `SITE_PASSWORD` is set, the site is private: `src/middleware.ts` gates
every page and API route behind a signed cookie.

- **Unset/empty `SITE_PASSWORD` ⇒ gate off**, the site is open to anyone with
the URL (`/api/access` returns `{"enabled":false}`).
- **Set `SITE_PASSWORD`** (GitHub Secret — the workflow syncs it to Pages
  preview + production). Visitors are redirected to `/unlock?next=<path+query>`;
  entering the password sets `gd_access = <expiry>.<HMAC-SHA256(expiry)>`
  (`HttpOnly`, `SameSite=Strict`, `Secure` on https, 30 days).
- `/unlock`, `/api/access` and `/api/health` stay reachable without a cookie;
  other `/api/*` calls answer `401 { "needsAccess": true }` instead of a
  redirect. Changing `SITE_PASSWORD` invalidates every existing session.
- **Lock site** (header lock icon) calls `DELETE /api/access` and returns to
  `/unlock`.

Hardening that ships with it:

- **No open redirect**: `next` is only honoured when it is a same-origin path
  (`/…`, never `//host` or `https://…`); anything else falls back to `/`.
- **Deep links survive unlock**: the redirect keeps the query, so
  `/?watch=550&type=movie` → `/unlock?next=%2F%3Fwatch%3D550%26type%3Dmovie` →
  the same URL after unlocking.
- **Brute-force damper**: `POST /api/access` is limited to 10 attempts per IP
  per minute (`429` + `Retry-After`).
- **Constant-time password check** over SHA-256 digests, and the HMAC key is
  `SHA-256("gd_index_access:" + SITE_PASSWORD)` — the raw password is never
  the key.
- **CI verifies the gate**: the post-deploy smoke test reads `SITE_PASSWORD`
  from GitHub Secrets, and when the gate is on it asserts the anonymous
  redirect, the `401` on APIs, the rejection of a wrong password, a successful
  login and the authenticated page.

For real per-user protection put **Cloudflare Access (Zero Trust)** in front of
the Pages project (Google/email OTP, per-user audit) or add a Google sign-in
allowlist; the shared password is a lightweight gate, not an account system.

## Compatibility Notes

> [!IMPORTANT]
> **Every `/api/*` route is edge-compatible** (`export const runtime = 'edge'`).
> There is no server-side FFmpeg or `child_process` anywhere. Drive access goes
> through REST v3 over `fetch`, and `/api/stream` is a pure HTTP-Range byte proxy
> (206).

- **`wrangler.toml` environments must be named `preview` / `production`.** Any
  other name (`dev`, `staging`, …) makes `wrangler pages deploy` abort with
  *"Configuration file contains the following environment names that are not
  supported by Pages projects"* — that was the original CI failure.
- **`ALLOWED_ORIGIN` does not produce a CORS header on `/api/*`.** `next.config.ts`
  defines it via `headers()`, but `@cloudflare/next-on-pages` only emits
  `_headers` entries for static assets, and Cloudflare `_headers` never applies to
  Function responses. Same-origin use is unaffected (no header = same-origin
  only). If cross-origin API access is needed, set the header inside
  `src/middleware.ts` (which runs in the worker) instead.
- **Subtitles & multi-audio are 100% client-side** (client-side ffmpeg +
  libass-wasm + web-demuxer, single-threaded → no `SharedArrayBuffer`, so no
  COOP/COEP headers are required). The `postinstall` / `prebuild` hook vendors
  `libass` into `public/libass/` before the build.

## Manual / Local Deploy

```bash
npx wrangler login                 # once, uses your own Cloudflare session
./scripts/deploy-local.sh preview  # or: production
```

## Rollback

Cloudflare dashboard → Workers & Pages → `gd-mi-index` → **Deployments** → pick
the previous working deployment → **Rollback to this deployment**.
