# CI/CD Deployment Guide — Cloudflare Pages

## Pipeline Architecture

```
Push to develop → Build & Lint → Auto Deploy Preview
Push to main    → Build & Lint → ⏸️ Manual Approval → Deploy Production
PR to main      → Build & Lint → Auto Deploy Preview
```

---

## Setup Instructions

### 1. Create a Cloudflare Pages Project

1. Sign up at [dash.cloudflare.com](https://dash.cloudflare.com) (free plan)
2. Go to **Workers & Pages → Create → Pages → Connect to Git**
3. Select your repo `mdsarfarazalam840/gd-mi-index`
4. Set build settings:
   - **Framework preset**: Next.js
   - **Build command**: `npx @cloudflare/next-on-pages@1`
   - **Build output directory**: `.vercel/output/static`
   - **Node version**: 20 (set `NODE_VERSION=20` env var if needed)
5. Deploy — note your project URL (e.g., `gd-mi-index.pages.dev`)

> The `postinstall` hook (`scripts/copy-libass.mjs`) vendors the libass-wasm
> worker + wasm into `public/libass/` during the build so client-side subtitle
> rendering works in production.

### 2. Get a Cloudflare API Token

1. Go to [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens)
2. Click **Create Token**
3. Use the **"Edit Cloudflare Workers"** template
4. Add **Cloudflare Pages: Edit** permission
5. Copy the token

### 3. Get Your Account ID

1. Go to any domain in Cloudflare dashboard
2. Scroll down on the **Overview** page → right sidebar → **Account ID**
3. Copy it

### 4. Add GitHub Secrets

Go to your repo → **Settings → Secrets and variables → Actions** → add:

| Secret | Required? | Description |
|--------|-----------|-------------|
| `CLOUDFLARE_API_TOKEN` | yes | Cloudflare API token (from step 2) |
| `CLOUDFLARE_ACCOUNT_ID` | yes | Your Cloudflare Account ID |
| `GOOGLE_CLIENT_ID` | yes | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | yes | Google OAuth client secret |
| `GOOGLE_REFRESH_TOKEN` | yes | Google OAuth refresh token (the primary credential; the client mints access tokens from it) |
| `GOOGLE_REDIRECT_URI` | for OAuth setup | OAuth redirect URI (e.g. `https://gd-mi-index.pages.dev/api/auth/callback`); only needed to run the one-time `/api/auth` flow |
| `GOOGLE_ACCESS_TOKEN` | optional | Static access-token fallback used only when no refresh token is set (expires in ~1h; not recommended for production) |
| `ALLOWED_ORIGIN` | recommended | Locks CORS on `/api/*` to this origin; unset ⇒ no cross-origin header is emitted |

> **Auth model (post Phase 4/6):** there is **no NextAuth** — the app is
> login-free. The only server credential is the Google OAuth **refresh token**;
> `src/lib/google-drive.ts` exchanges it for short-lived access tokens at the
> edge. `NEXTAUTH_SECRET` / `NEXTAUTH_URL` are **no longer used** — do not set them.
> The build step needs none of these; they are **runtime** secrets only.

### 5. Set Up the Approval Gate

1. Go to repo → **Settings → Environments**
2. Create environment: **`Production`**
3. Enable **Required reviewers** → add yourself
4. Optionally create **`Preview`** (no approval needed)

### 6. Add Environment Variables to Cloudflare

In Cloudflare dashboard → your Pages project → **Settings → Environment Variables**:

Add all the same secrets from the table above for both **Production** and **Preview** environments.

---

## Usage

### Preview (Dev) Deployment
Push to `develop` — deploys automatically:
```bash
git checkout develop
git add . && git commit -m "feature: new thing"
git push origin develop
```
URL: `https://dev.gd-mi-index.pages.dev`

### Production Deployment
Merge to `main` — requires approval:
```bash
git checkout main
git merge develop
git push origin main
# → Go to GitHub Actions → click "Review deployments" → Approve
```
URL: `https://gd-mi-index.pages.dev`

### Rollback
In Cloudflare dashboard → Pages project → **Deployments** → find the previous working deployment → click **"Rollback to this deployment"**.

---

## Compatibility Notes

> [!IMPORTANT]
> **Every `/api/*` route is edge-compatible** (`export const runtime = 'edge'`).
> There is **no server-side FFmpeg or `child_process`** anywhere — that was
> removed in Phase 4. Drive access goes through REST v3 over `fetch`, and
> `/api/stream` is a pure HTTP-Range byte proxy (206), so nothing hits the
> Workers CPU/Node limits.

**Subtitle & multi-audio work is 100% client-side** (Phase 7), so it needs no
special backend:
- **7a/7b (shipped):** on click, the browser lazy-loads single-threaded
  `@ffmpeg/ffmpeg` to extract embedded subtitle tracks + fonts, then renders
  ASS/SSA via `libass-wasm` (SubtitlesOctopus) with a WebVTT fallback. The
  single-threaded core means **no `SharedArrayBuffer`**, so **no COOP/COEP
  cross-origin-isolation headers are required** — the Drive byte-proxy keeps
  working unchanged.
- **7c (shipped — enumeration slice):** opening the subtitle menu lazy-loads
  `web-demuxer` to probe the container's audio/subtitle streams via **HTTP-range
  reads of the header** (no whole-file download) through `/api/stream`. The user
  picks which subtitle track to extract, and which native audio track is active
  where the browser exposes it. web-demuxer's worker is an inlined Blob and its
  wasm loads from the jsDelivr CDN, so **there is nothing extra to vendor**; it is
  also single-threaded → still **no COOP/COEP** needed. The wasm CDN fetch is the
  only third-party runtime request; everything else stays same-origin.
- **Full WebCodecs decode player (not built):** MKV-native multi-audio via
  Web-Demuxer + WebCodecs decode/composite/sync. Optional; gated on
  `VideoDecoder/AudioDecoder.isConfigSupported()`.

The `postinstall`/`prebuild` hook copies the libass worker + wasm into
`public/libass/`; make sure it runs in CI (it's wired into `package.json`).
