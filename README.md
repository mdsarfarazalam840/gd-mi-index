# Google Drive Index

A modern, feature-rich Google Drive index application built with Next.js 15, TypeScript, and Tailwind CSS. Browse, search, preview, and download files from Google Drive with a beautiful, responsive interface.

![GD-Index](https://img.shields.io/badge/Next.js-15-black?style=flat-square&logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue?style=flat-square&logo=typescript)
![Tailwind CSS](https://img.shields.io/badge/Tailwind-3.4-38bdf8?style=flat-square&logo=tailwind-css)
![Cloudflare Pages](https://img.shields.io/badge/Deploy-Cloudflare%20Pages-f38020?style=flat-square&logo=cloudflare)

## ✨ Features

### 🗂️ File Management
- **Browse Folders**: Navigate through your Google Drive folder structure with breadcrumb navigation
- **Multiple View Modes**: Switch between Grid, List, and Details views
- **Smart Search**: Real-time search across all your files and folders
- **Advanced Filtering**: Filter by file type (images, videos, documents, etc.)
- **Flexible Sorting**: Sort by name, size, or date (ascending/descending)

### 🧠 Media-Aware Library
- **Quality badges**: filenames are parsed (scene-style names) into resolution, codec + bit depth, HDR, fps, audio layout, languages, year, S/E — shown as chips on each video card
- **Quick filter chips**: one tap narrows the folder by 4K / 1080p / HEVC / AVC / 10-bit / 60fps / Multi-audio / Hindi / English … with live counts (AND across active chips)
- **Versions**: different releases of the same title (same parsed title + year, or same S/E) are grouped in a "Versions" sheet to pick the best copy
- **Continue Watching**: every Drive video and frameX title writes a playhead (throttled) and appears in a home shelf with a progress bar, time left and one-click resume; **My List** pins files/folders/titles to a second shelf and cards show a progress bar + star

### 🖼️ Media Viewing
- **Image Viewer**: Full-screen lightbox with zoom, pan, and gallery navigation
- **Video Player**: Custom video player with playback controls, volume, and fullscreen
- **Subtitles & Tracks**: Extract and render embedded ASS/SSA/SRT subtitles on demand, pick between subtitle tracks, and switch audio tracks where the browser supports it — all client-side
- **Smooth Streaming**: No buffering issues with optimized video delivery
- **Keyboard Shortcuts**: Navigate efficiently with keyboard controls

### ⬇️ Downloads
- **Direct Downloads**: Download any file with a single click
- **Batch Downloads**: Select multiple files (coming soon)
- **Download Progress**: Track download status (coming soon)

### 🎨 User Experience
- **Dark/Light Mode**: Beautiful themes for day and night
- **Responsive Design**: Works perfectly on desktop, tablet, and mobile
- **Smooth Animations**: Polished transitions and micro-interactions
- **Glassmorphism UI**: Modern, premium design aesthetic

## 🚀 Tech Stack

- **Frontend**: Next.js 15 (App Router, RSC), React 18, TypeScript
- **Styling**: Tailwind CSS 3.4, HSL CSS-variable tokens, `next-themes`
- **State Management**: Zustand
- **Icons**: Lucide React
- **Runtime**: Cloudflare Pages/Workers **edge** (`runtime = 'edge'` on every API route)
- **Drive access**: Google Drive REST v3 over `fetch` + OAuth refresh-token flow (no `googleapis`)
- **Streaming**: HTTP Range → 206 byte-proxy (no server transcoding)
- **Video Player**: video.js (lazy-loaded)
- **Image Viewer**: Custom lightbox implementation
- **Client media**: `@ffmpeg/ffmpeg` (single-threaded) + `libass-wasm` for on-demand subtitle extraction/rendering, and `web-demuxer` for audio/subtitle track enumeration
- **Deployment**: Cloudflare Pages via `@cloudflare/next-on-pages`

## 📦 Installation

### Prerequisites

- Node.js 20+ and npm 9+
- Google Cloud Project with Drive API enabled + an OAuth **refresh token**

### Local Development

1. **Clone the repository**
   ```bash
   git clone <your-repo-url>
   cd gd-index
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```
   > `postinstall` runs `scripts/copy-libass.mjs`, which copies the libass-wasm
   > worker + wasm into `public/libass/` (used for client-side subtitle rendering).

3. **Set up environment variables**

   For local dev, put these in `.env` (or `.dev.vars` for `wrangler pages dev`):
   ```env
   GOOGLE_CLIENT_ID=your_client_id
   GOOGLE_CLIENT_SECRET=your_secret
   GOOGLE_REFRESH_TOKEN=your_refresh_token
   GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/callback
   # Optional: restrict CORS on /api/* to a single origin
   ALLOWED_ORIGIN=http://localhost:3000
   ```
   > There is **no NextAuth** — the app is login-free. The only server credential
   > is the Google OAuth refresh token; the edge client mints access tokens from it.
   > If you don't have a refresh token yet, run the one-time `/api/auth` flow.

4. **Run development server**
   ```bash
   npm run dev
   ```

5. **Open your browser**
   Navigate to [http://localhost:3000](http://localhost:3000)

## 🔐 Google Drive API Setup

### Step 1: Create Google Cloud Project

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project or select an existing one
3. Enable the Google Drive API

### Step 2: Configure OAuth Consent Screen

1. Navigate to "OAuth consent screen"
2. Select "External" user type
3. Fill in the required information
4. Add the following scopes:
   - `https://www.googleapis.com/auth/drive.readonly`
   - `https://www.googleapis.com/auth/drive.metadata.readonly`

### Step 3: Create OAuth 2.0 Credentials

1. Go to "Credentials" → "Create Credentials" → "OAuth Client ID"
2. Select "Web application"
3. Add authorized redirect URIs:
   - `http://localhost:3000/api/auth/callback` (development)
   - `https://your-project.pages.dev/api/auth/callback` (production)
4. Save your Client ID and Client Secret

### Step 4: Mint a Refresh Token

Run the app locally (or the deployed one-time `/api/auth` flow) and authorize with
the Google account that owns the shared Drive. Capture the returned **refresh
token** — this is the single durable server credential. The edge client exchanges
it for short-lived access tokens on every request; there is no user login.

### Step 5: Set Environment Variables

Add your credentials to `.env` (local) or Cloudflare Pages env vars (production):
```env
GOOGLE_CLIENT_ID=your_client_id_here
GOOGLE_CLIENT_SECRET=your_client_secret_here
GOOGLE_REFRESH_TOKEN=your_refresh_token_here
```

## 🌐 Deployment to Cloudflare Pages

The app is deployed **100% free (no credit card)** to Cloudflare Pages/Workers on
the edge runtime. See **[DEPLOYMENT.md](./DEPLOYMENT.md)** for the full CI/CD guide
(GitHub Actions + manual approval gate); the essentials:

### Build settings

| Setting | Value |
|---------|-------|
| Framework preset | Next.js |
| Build command | `npx @cloudflare/next-on-pages@1` |
| Build output directory | `.vercel/output/static` |
| Node version | 20 (`NODE_VERSION=20`) |

The `postinstall` hook (`scripts/copy-libass.mjs`) vendors the libass-wasm worker
+ wasm into `public/libass/` during the build, so client-side subtitle rendering
works in production.

### Steps

1. **Push code to GitHub.**
2. **Connect the repo** in the Cloudflare dashboard: **Workers & Pages → Create →
   Pages → Connect to Git**, and apply the build settings above.
3. **Set runtime secrets** in **Settings → Environment Variables** (Production +
   Preview) — these are runtime-only; the build needs none of them:
   ```
   GOOGLE_CLIENT_ID=your_google_client_id
   GOOGLE_CLIENT_SECRET=your_google_client_secret
   GOOGLE_REFRESH_TOKEN=your_google_refresh_token
   GOOGLE_REDIRECT_URI=https://your-project.pages.dev/api/auth/callback
   ALLOWED_ORIGIN=https://your-project.pages.dev
   ```
4. **Deploy** — your app goes live at `https://your-project.pages.dev` with auto HTTPS.

> There is **no NextAuth** — `NEXTAUTH_URL` / `NEXTAUTH_SECRET` are not used.
> For local `wrangler pages dev`, put the same secrets in a gitignored `.dev.vars`.

## 📁 Project Structure

```
gd-index/
├── src/
│   ├── app/
│   │   ├── api/              # API routes (all edge runtime)
│   │   │   ├── auth/         # One-time OAuth flow + callback
│   │   │   ├── files/        # List files endpoint
│   │   │   ├── search/       # Search endpoint
│   │   │   ├── download/     # Download endpoint ([fileId])
│   │   │   └── stream/       # Range video streaming ([fileId])
│   │   ├── globals.css       # Global styles
│   │   ├── layout.tsx        # Root layout
│   │   └── page.tsx          # Main application page
│   ├── components/           # React components
│   │   ├── Header.tsx
│   │   ├── Breadcrumb.tsx
│   │   ├── ViewToggle.tsx
│   │   ├── FilterPanel.tsx
│   │   ├── FileCard.tsx
│   │   ├── FileGrid.tsx
│   │   ├── FileList.tsx
│   │   ├── ImageViewer.tsx
│   │   └── VideoPlayer.tsx   # video.js + client-side subtitle overlay
│   ├── lib/
│   │   ├── google-drive.ts       # Google Drive REST v3 client (fetch/OAuth)
│   │   ├── cache.ts              # In-memory L1 cache
│   │   ├── subtitle-extractor.ts # ffmpeg.wasm ASS/VTT + font extraction
│   │   ├── media-tracks.ts       # web-demuxer audio/subtitle track enumeration
│   │   └── utils.ts              # Utility functions
│   ├── store/                # Zustand stores
│   │   ├── useFileStore.ts
│   │   └── useUIStore.ts
│   ├── types/                # TypeScript types
│   │   ├── index.ts
│   │   └── libass-wasm.d.ts  # SubtitlesOctopus type shim
│   └── utils/                # Helper functions
│       ├── constants.ts
│       └── fileHelpers.ts
├── scripts/
│   └── copy-libass.mjs       # Vendors libass-wasm worker/wasm → public/libass/
├── public/                   # Static assets (+ generated public/libass/)
├── .env.example              # Environment variables template
├── next.config.ts            # Next.js configuration
├── tailwind.config.ts        # Tailwind CSS configuration
├── tsconfig.json             # TypeScript configuration
├── wrangler.toml             # Cloudflare Pages deployment config
└── package.json              # Dependencies
```

## 🎯 Usage

### Navigation
- Click on folders to navigate into them
- Use breadcrumbs to navigate back to parent folders
- Click "Home" icon to return to root

### Search
- Type in the search bar to filter files in real-time
- Search works across file names

### Filtering & Sorting
- Click "Filters" button to open filter panel
- Select file type to filter (images, videos, documents, etc.)
- Choose sorting options (name, size, date)

### Viewing Media
- **Images**: Click on any image to open the lightbox viewer
  - Use arrow keys or navigation buttons to browse
  - Zoom in/out with zoom controls
  - Download from the viewer
- **Videos**: Click on any video to open the player
  - Full playback controls
  - Volume control
  - Fullscreen mode
  - Download option

### Downloading
- Click the download button on any file
- Files will download directly to your device

### Keyboard Shortcuts

#### Image Viewer
- `Esc`: Close viewer
- `←`: Previous image
- `→`: Next image

#### Video Player
- `Space` or `K`: Play/Pause
- `M`: Mute/Unmute
- `F`: Fullscreen
- `Esc`: Close player (when not in fullscreen)

## 🎨 Customization

### Changing Theme Colors

Edit `tailwind.config.ts` to customize the color palette:

```typescript
theme: {
  extend: {
    colors: {
      primary: 'your-color',
      // ... other colors
    }
  }
}
```

### Modifying File Type Icons

Edit `src/utils/constants.ts` to change file type icons and categories.

## 🐛 Troubleshooting

### Application not loading
- Check if all environment variables are set correctly
- Verify Google Drive API is enabled
- Check browser console for errors

### Authentication issues
- Verify OAuth redirect URIs match exactly
- Check if Google Cloud Project has correct scopes
- Ensure credentials are valid

### Build errors
- Run `npm install` to ensure all dependencies are installed
- Check Node.js version (20+ required)
- Clear `.next` folder and rebuild

## 📝 Development Notes

### Current Implementation
- Live Google Drive REST v3 integration (no mock data) — login-free, refresh-token based
- All `/api/*` routes run on the Cloudflare **edge runtime**
- Range-based (206) video streaming via a server byte-proxy
- CDN `Cache-Control` headers + an in-memory L1 cache (`src/lib/cache.ts`)
- Client-side subtitle rendering (ffmpeg.wasm extraction + libass-wasm overlay) —
  fully lazy-loaded, no `SharedArrayBuffer` / cross-origin isolation required
- Selectable audio/subtitle tracks: `web-demuxer` probes the container header
  (HTTP-range reads, no full download) to enumerate tracks; the player lets you
  pick a subtitle track to extract and switch native audio tracks where the
  browser exposes them (also lazy-loaded, isolation-free)

### Production Considerations
- Keep OAuth secrets as Cloudflare-encrypted env vars / `wrangler` secrets (never commit)
- Restrict CORS with `ALLOWED_ORIGIN` (no `Access-Control-Allow-Origin: *`)
- Optional: promote the L1 cache to Cloudflare KV for cross-request persistence
- Pagination is already implemented (`pageSize` 50)

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## 📄 License

MIT License - feel free to use this project for personal or commercial purposes.

## 🙏 Acknowledgments

- Next.js team for the amazing framework
- Cloudflare Pages/Workers for free edge hosting
- Radix UI for accessible components
- Unsplash for sample images

---

**Made with ❤️ using Next.js and TypeScript**
