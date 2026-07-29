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
   - **Build command**: `npm run build`
   - **Build output directory**: `.next/static`
5. Deploy — note your project URL (e.g., `gd-mi-index.pages.dev`)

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

| Secret | Description |
|--------|-------------|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token (from step 2) |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare Account ID |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `GOOGLE_ACCESS_TOKEN` | Google API access token |
| `GOOGLE_REFRESH_TOKEN` | Google API refresh token |
| `GOOGLE_REDIRECT_URI` | OAuth redirect URI (your production URL) |
| `NEXTAUTH_SECRET` | Random secret: `openssl rand -base64 32` |
| `NEXTAUTH_URL` | Your production URL |
| `TMDB_API_KEY` | TMDB API key for movie metadata |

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
> Three API routes (`/api/stream`, `/api/tracks`, `/api/subtitles`) use Node.js `child_process` for FFmpeg/ffprobe processing. These **will not work on Cloudflare Workers** since `child_process` is not available in the Workers runtime. All other routes (files, search, download, auth, metadata) work normally.

If you need streaming/subtitle extraction, consider:
- Using a separate Node.js backend (e.g., on Railway or Render free tier)
- Proxying those specific routes to a Node.js server
