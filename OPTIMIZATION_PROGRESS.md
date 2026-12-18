# GD-Index — Optimization Progress & Handoff

> **Status as of 2026-07-31:** **Phases 1–8 complete** (7a, 7b, and the 7c
> **enumeration slice** all shipped). Phase 7's server-ffmpeg deletions +
> VideoPlayer cleanup were pulled forward into Phase 4 (edge routes can't run
> server ffmpeg). **7a shipped** (on-demand SRT/VTT subtitle extraction via
> single-threaded `ffmpeg.wasm`). **7b shipped** (faithful ASS/SSA rendering via
> libass-wasm/SubtitlesOctopus, with embedded-font extraction and a VTT fallback
> — isolation-free). **7c shipped as track enumeration + selectable tracks**
> (web-demuxer probes the container's audio/subtitle streams; user picks which
> subtitle to extract, and which native audio track is active where the browser
> exposes it). The **full WebCodecs decode/composite/sync player was deliberately
> not built** — descoped by the user in favour of the verifiable enumeration
> slice. That remains the one optional future extension.

---

## Goal (locked)

Turn `gd-index` into a **Netflix + Drive** experience — anyone can **browse, watch (stream + seek), and download** files from one shared Google Drive, **no login**.

**Hard constraints:**
- 100% **free, no credit card ever** (Oracle Cloud rejected for requiring a card).
- **Fast / low-latency.**
- Light bundles, everything optimized, open-source only.

## Architecture (locked decisions)

- **Host:** Cloudflare Pages/Workers (free: 100K req/day, unmetered bandwidth, global edge, no card).
- **Streaming:** proxy bytes **through the app** (HTTP Range → 206). This is I/O, not CPU, so the 10ms-CPU Worker limit is never hit.
- **ffmpeg:** runs **client-side via `ffmpeg.wasm`** (edge can't run server ffmpeg; no free/no-card ffmpeg host exists).
- **Upstash / Supabase:** future-only (rate-limiting, accounts, watch history). NOT part of this plan.

### Edge-runtime consequences
- `googleapis` (Node-only) **must** be replaced by Drive REST v3 via `fetch`.
- In-memory `Map` cache does **not** survive across isolates (they're ephemeral), so durable caching must come from the CDN layer (`Cache-Control` headers) — the Map stays only as an opportunistic isolate-local L1. See Phase 5.
- Every `/api/*` route needs `export const runtime = 'edge'`.

---

## Phase checklist (8 phases)

- [x] **Phase 1 — Dependency & bundle cleanup** ✅ done 2026-07-30
  - [x] `shaka-player` + `axios` removed from `package.json` (also `framer-motion`, `date-fns`, `googleapis` — deps block is now lean: react/next/video.js/zustand/lucide/next-themes/clsx/tailwind-merge/react-virtual only).
  - [x] `framer-motion` dropped: `src/components/WelcomeOverlay.tsx` runs on pure CSS transitions + existing Tailwind keyframes (`fade-in`, `slide-in-bottom`, `pulse-glow`).
  - [x] `date-fns` dropped: `formatDate`/`formatRelativeDate` in `src/utils/fileHelpers.ts` use `Intl.DateTimeFormat`.
  - [x] Stale `src/pages/**` glob removed from `tailwind.config.ts` (content = `src/components` + `src/app` only).
  - _Fixed while here: `pulse-glow` keyframe + WelcomeOverlay button-dot glow used invalid `rgba(var(--primary), …)` on HSL channels (rendered colorless); corrected to `hsl(var(--primary) / <alpha>)`._
  - _Note: `npm install` / `npm run build` / `tsc --noEmit` not run (Bash classifier unavailable); verified by read-review + repo-wide grep for pruned imports (only Drive REST URL literals remain)._
- [x] **Phase 2 — Lazy-load heavy client components** ✅ done 2026-07-31
  - `VideoPlayer`, `ImageViewer`, `FilterPanel` are loaded via `next/dynamic` with `{ ssr: false }` in `src/components/FileBrowser.tsx` (the client child). The viewers mount only when `imageViewerOpen`/`videoPlayerOpen` is true, so their chunks (incl. `video.js` CSS) load on demand.
- [x] **Phase 3 — Server-render initial listing** ✅ done 2026-07-31
  - `page.tsx` is an RSC shell that server-fetches the first page via `driveClient.listFiles('root', undefined, 50)` and renders `<Header/><Breadcrumb/><FileBrowser .../>` + footer. `FileBrowser.tsx` is the `'use client'` child; it seeds the store from the server listing and skips the first client fetch (`skipNextFetchRef`), killing the blank→spinner→data waterfall.
- [x] **Phase 4 — Rewrite data layer for edge (REQUIRED)** ✅ done 2026-07-30
  - Replace `googleapis` with Drive REST v3 `fetch` (`https://www.googleapis.com/drive/v3/files`) + OAuth refresh `fetch` (`https://oauth2.googleapis.com/token`).
  - `getFileStream(fileId, range)` → returns the raw fetch `Response` (Web `ReadableStream` body); forwards `Range`, re-emits `206` with `Content-Range`/`Accept-Ranges`. Never buffers whole file (128MB isolate).
  - **Preserve** `GoogleDriveClient` method names (`listFiles`, `searchFiles`, `getFile`, `getFileStream`) + `driveClient` singleton → no call-site changes.
  - Add `export const runtime = 'edge'` to every `/api/*` route.
  - **Pulled forward from Phase 7** (edge-incompatible): deleted `/api/tracks/[fileId]` + `/api/subtitles/[fileId]/[trackIndex]`, removed the `?audioTrack=` remux branch from `/api/stream`, and stripped `fetchTracks`/audio-selector wiring from `VideoPlayer.tsx`.
  - Removed `googleapis` from `package.json`.
  - _Note: `npx tsc --noEmit` not yet run (Bash classifier unavailable this session); verified by full read-review + repo-wide grep._
- [x] **Phase 5 — Edge caching & pagination correctness** ✅ done 2026-07-30
  - **Caching strategy (decided):** use the **Cloudflare CDN via `Cache-Control` response headers** as the durable, cross-isolate cache layer — idiomatic for Pages Functions and avoids hand-driving `caches.default`. Keep `src/lib/cache.ts`'s `Map` as an **opportunistic isolate-local L1** (ephemeral, best-effort within a single isolate). KV-for-OAuth-token **deferred** (adds a binding + write path for marginal gain at current scale; revisit if token-refresh contention shows up).
    - `src/lib/cache.ts` **intentionally unchanged** — the Map is the L1; the CDN header is the durable layer. No `caches.default` plumbing.
  - [x] Fix `/api/files` default `pageSize` `10 → 50`; update stale comment. _(done)_
  - [x] Add `Cache-Control: public, s-maxage=60, stale-while-revalidate=300` to listing/search JSON. _(done — `/api/files` + `/api/search`)_
  - [x] KV binding in `wrangler.toml` (`[[kv_namespaces]]`) — **not added**, KV deferred (see above).
  - _Opportunistically pulled forward from Phase 6:_ removed the env-presence `console.log` in `/api/files` (leaked which secrets are set). Remaining Phase 6 items (q-escape, `google-drive.ts` logs, CORS) still open.
- [x] **Phase 6 — Security hardening** ✅ done 2026-07-31
  - [x] Escape single quotes **and backslashes** in Drive `q` (`searchFiles`/`listFiles`) via `escapeDriveQueryValue()` (backslash first, then quote). Prevents `q`-clause injection.
  - [x] Env-presence `console.log`s removed from `google-drive.ts` and the files route (the files-route one was pulled forward in Phase 5). Remaining `[Cache Hit]`/`[API Call]` logs are diagnostic only — they leak no secrets.
  - [x] CORS tightened in `next.config.ts`: no `Access-Control-Allow-Origin` emitted unless `ALLOWED_ORIGIN` is set (same-origin default), replacing the previous `*`.
  - Store OAuth secrets + `ALLOWED_ORIGIN` as Cloudflare-encrypted env vars / wrangler secrets. `.dev.vars` (gitignored) for local dev. Never in repo. _(deploy-time operator step — not a code change)_
- [x] **Phase 7 — MKV multi-audio + subtitles client-side (`ffmpeg.wasm` + friends, best-effort)** — **7a + 7b + 7c(enumeration slice) done; full WebCodecs player optional/open**
  - ~~Delete server ffmpeg branches~~ ✅ **done in Phase 4** (`/api/tracks`, `/api/subtitles`, `?audioTrack=` remux removed; `/api/stream` is byte-proxy + Range/206 only; automatic `fetchTracks` removed from `VideoPlayer.tsx`).
  - **Subtitle extraction (practical, ship first):** add on-demand "Extract subtitles" button in `VideoPlayer.tsx` → lazy-load single-threaded `@ffmpeg/ffmpeg`, `ffmpeg -i in.mkv -map 0:s:0 out.vtt`, attach `<track>`. Good enough for SRT→VTT. **Not** faithful for styled ASS/SSA — see below.

  #### Tool research (2026-07-30) — 9 browser MKV/subtitle libraries evaluated

  MSE **cannot ingest the Matroska container** (only ISO-BMFF/MP4 + WebM), so "just remux and `<video>.src`" is impossible. Two viable all-client pipelines exist; the tool list splits cleanly into MKV-native vs not.

  | Tool | MKV direct | Multi-audio (MKV) | ASS/SSA render | Needs SAB/COOP-COEP | Weight | Verdict |
  |---|---|---|---|---|---|---|
  | **Web-Demuxer** (bilibili) | ✅ | ✅ (select stream idx) | extract only | **No** | ~0.5–1.1 MB wasm | **Adopt — demux stage** |
  | **libass-wasm** (SubtitlesOctopus) | N/A | N/A | ✅ (the only one) | No | moderate | **Adopt — ASS render** |
  | **FFmpeg.wasm** `@ffmpeg/ffmpeg` v0.12.15 | ✅ | ✅ (`-map 0:a:N`) | extract/burn | ST core: no · MT core: **yes** | very heavy, 1 GB cap | **Fallback — extract/transcode only** |
  | mkv-web (ilian) | ✅ (remux) | weak | ❌ | via ffmpeg.wasm | heavy | Reference architecture, not a dep (not on npm) |
  | Shaka Player | ❌ | manifest only | ❌ (VTT/TTML) | No | large | **Reject** — DASH/HLS, no Matroska (already slated for removal in Phase 1) |
  | hls.js v1.7 | ❌ | HLS only | ❌ | No | ~70 KB | **Reject** — needs HLS we can't package server-side |
  | dash.js v5 | ❌ | DASH only | ❌ | No | large | **Reject** — needs DASH manifests |
  | MP4Box.js | ❌ (MP4 only) | MP4 only | ❌ | No | light | **Reject** — MP4 counterpart of Web-Demuxer; source is MKV |
  | mux.js | ❌ (TS only) | ❌ | ❌ | No | light | **Reject** — TS→fMP4 transmux only |

  - **Primary architecture (MKV-native, isolation-free, $0):**
    `Range fetch (edge proxy) → Web-Demuxer (MKV → EncodedChunks) → WebCodecs VideoDecoder/AudioDecoder → canvas video + Web Audio → libass-wasm ASS overlay canvas.`
    - **Multi-audio switching** = Web-Demuxer selects a different audio stream index + swap the `AudioDecoder` config. Fully client-side, MKV-native (no whole-file download).
    - **Subtitles** = extract embedded ASS + attached fonts (Web-Demuxer or ffmpeg.wasm), hand to **libass-wasm** → desktop-fidelity styling/karaoke on an overlay canvas. **Nothing else on the list renders ASS.**
    - Cost: you build a mini pipeline (demux → decode → **A/V sync** → composite → seek-to-keyframe). Non-trivial.
  - **`ffmpeg.wasm` = targeted fallback, not the decode loop:** on-demand ASS+font extraction, and segment transcode for codecs WebCodecs can't do. Use the **single-threaded core** to stay isolation-free.
  - **Biggest real risk is codec support, not the container.** Always gate on `VideoDecoder.isConfigSupported()` / `AudioDecoder.isConfigSupported()`:
    - Safe: H.264, VP8/VP9/AV1 video; AAC/Opus/FLAC/Vorbis/MP3 audio.
    - **HEVC/H.265:** inconsistent (OS/hardware-gated) — don't assume.
    - **AC3/E-AC3 (Dolby) & DTS:** generally **unsupported** (licensing) — exactly the MKV audio tracks that fail. Fall back to ffmpeg.wasm transcode of that track/segment, or surface "track not playable, try another."
  - **COOP/COEP lever:** the multi-threaded ffmpeg.wasm core needs `SharedArrayBuffer` → cross-origin isolation (`COOP: same-origin` + `COEP: require-corp` via CF Pages `_headers`), which then forces `Cross-Origin-Resource-Policy: cross-origin` on the Drive-proxy bytes and can break iframes/3rd-party widgets. **Web-Demuxer + libass-wasm + ST ffmpeg core avoid SAB entirely → skip isolation and its headaches.** Strongly prefer that path.
  - **Phasing:**
    1. **7a (ship):** ✅ **done 2026-07-30.** On-demand "Extract subtitles" button in `VideoPlayer.tsx` → lazy `import('@/lib/subtitle-extractor')` → single-threaded `@ffmpeg/ffmpeg` core (loaded from unpkg CDN via `toBlobURL`, no SAB/COOP-COEP) → fetch container bytes through `/api/stream/<id>` (abortable, progress-tracked) → `ffmpeg -i input.mkv -map 0:s:0 output.vtt` → attach via `player.addRemoteTextTrack(...)` set to `showing`. Object URL revoked + state reset on file change/close. `@ffmpeg/ffmpeg` + `@ffmpeg/util` added to deps; wasm stays out of the initial bundle (dynamic import).
    2. **7b:** ✅ **done 2026-07-30.** Faithful ASS/SSA rendering via `libass-wasm` (SubtitlesOctopus 4.1). Extractor extended: single ffmpeg MEMFS load now dumps embedded attachment fonts (`-dump_attachment:t "" -i input.mkv` → discover via `listDir` → blob URLs) and extracts the subtitle stream as **both** `.ass` (styling preserved) and `.vtt` (fallback). `VideoPlayer.tsx` instantiates `new SubtitlesOctopus({ video, subContent: assContent, fonts, workerUrl, legacyWorkerUrl, onReady, onError })` over the video.js `<video>`; on `onError`/no-video it falls back to attaching the native VTT track. Worker + wasm vendored to `public/libass/` by `scripts/copy-libass.mjs` (postinstall/prebuild/predev; gitignored). ST ffmpeg core → **no SAB, no COOP/COEP**. All object URLs (VTT + fonts) revoked and the octopus disposed on file change/close. `next build` passes; deps stay out of the initial bundle (dynamic imports).
    3. **7c — track enumeration + selectable tracks:** ✅ **done 2026-07-31** (scoped slice; user chose this over the full decode loop). New `src/lib/media-tracks.ts` lazy-imports **`web-demuxer@4.0.0`**; `probeTracks()` does `new WebDemuxer({ wasmFilePath: <jsDelivr CDN> })` → `load('/api/stream/<id>')` (**range-reads the header only**, no whole-file download) → `getAVStreams()` → maps audio/subtitle streams to `MediaTrack[]` (kind-relative `ordinal`, ISO-639 language, codec, channel layout, label). `VideoPlayer.tsx` turns the subtitle button into a dropdown that lazily probes on open and lists **Off + each subtitle track**; selecting one runs the 7a/7b libass pipeline with the chosen `-map 0:s:<ordinal>`. A separate audio menu (shown only when the browser exposes >1 native track via `player.audioTracks()`) switches the active audio track by toggling `AudioTrack.enabled`. web-demuxer's worker is an **inlined Blob** + wasm from CDN ⇒ **nothing to vendor**, no webpack worker plugin, single-threaded ⇒ **no SAB/COOP-COEP**; its types ship with the package. `tsc --noEmit` + `next build` pass; web-demuxer stays in **lazy chunks** (`/` first-load unchanged at **127 kB**).
       - **Not built (optional future):** the full MKV-native decode pipeline (Web-Demuxer → WebCodecs `VideoDecoder`/`AudioDecoder` → canvas + Web Audio → A/V sync → seek-to-keyframe), gated on `isConfigSupported`. Native audio switching only works where the browser decodes+exposes the container's tracks (MP4/WebM commonly; raw MKV audio often isn't surfaced, and AC3/DTS are unplayable). That whole-player build is the remaining open item, if ever desired.
  - **Audio-track switching via ffmpeg.wasm remux (old plan): still impractical** on large files (whole-file download). The Web-Demuxer/WebCodecs path (7c) is the correct MKV-native replacement; keep the ffmpeg.wasm remux route OFF.
- [x] **Phase 8 — Repo & deploy cleanup** ✅ done 2026-07-31
  - [x] Deleted `rm`, `ts_errors.log`, `tsconfig.tsbuildinfo`; `.gitignore` now covers both (`*.tsbuildinfo` was already there; added `ts_errors.log`).
  - [x] Kept `wrangler.toml`; removed `vercel.json`. GitHub Action rewritten to build with `npx @cloudflare/next-on-pages@1` and deploy `.vercel/output/static` (matches `wrangler.toml` `pages_build_output_dir`) via `wrangler pages deploy`. Dropped the now-unused build-time `TMDB_API_KEY`/`GOOGLE_*`/`NEXTAUTH_*` env from the build step (runtime secrets come from Cloudflare, not the build). Bumped CI Node 18 → 20.
  - [x] `output: 'standalone'` NOT set (confirmed absent from `next.config.ts`).
  - [x] `layout.tsx` already carries the Next 15 `viewport` export (migration in place).
  - [x] Removed orphaned `src/lib/tmdb.ts` + `/api/metadata` route + unused `getDownloadUrl()` (verified zero call-sites first).

---

## Deploy ($0 / no card) — Cloudflare Pages + Workers

1. `npm i -D @cloudflare/next-on-pages`; build with `npx @cloudflare/next-on-pages` → output in `.vercel/output/static` (matches `wrangler.toml` `pages_build_output_dir`).
2. `wrangler pages deploy .vercel/output/static` (or connect repo in CF dashboard). Served at free `*.pages.dev` w/ auto HTTPS.
3. Secrets (encrypted, Pages settings): OAuth `client_id` / `client_secret` / `refresh_token`, `ALLOWED_ORIGIN`. Local: `.dev.vars`.
4. Optional KV namespace for shared OAuth token.
5. ffmpeg runs client-side — nothing server-side to install.

## Verification (run after edits)

1. `npm install` → `npm run build`; compare first-load JS (shared chunk shrinks; video.js/viewers become lazy chunks).
2. `npx @cloudflare/next-on-pages` builds w/o "Node.js runtime" errors; preview `wrangler pages dev .vercel/output/static`.
3. `npm run lint` + `tsc --noEmit` clean.
4. Functional smoke: first-paint data (no spinner flash), infinite scroll, folder nav/breadcrumbs, search with `it's` (injection check), image viewer lazy-loads, video 206 seek + resume, download filename with special chars, "Extract subtitles" lazy-loads wasm (not on page load).
5. `curl -I /api/files` → restricted `Access-Control-Allow-Origin` (not `*`) + `Cache-Control` header; no env-presence logs.
6. Cold `curl /` returns server-rendered HTML; Range to `/api/stream/<id>` → 206 with `Content-Range`/`Accept-Ranges`.

---

## Key file references

- `src/lib/google-drive.ts` — `GoogleDriveClient` + `driveClient` singleton. Phase 4 rewrite (keep method names). Also Phase 6 (q-escape, remove logs).
- `src/lib/cache.ts` — Phase 5: **intentionally unchanged.** Map is the opportunistic isolate-local L1; durable cross-isolate caching is the CDN `Cache-Control` header on `/api/files` + `/api/search`. KV deferred.
- `src/app/page.tsx` — Phase 2 (lazy imports) + Phase 3 (RSC split). `PAGE_SIZE = 50`.
- `src/components/VideoPlayer.tsx` — Phase 7 (drop server ffmpeg calls; subtitle/audio track dropdown menus; libass overlay).
- `src/lib/subtitle-extractor.ts` — Phase 7a/7b: single ffmpeg.wasm load → `{ assContent, vttUrl, fontUrls, label }`; accepts `trackIndex`.
- `src/lib/media-tracks.ts` — Phase 7c: `probeTracks()`/`isProbeableContainer()` via lazy `web-demuxer` (header-only range reads → audio/subtitle `MediaTrack[]`).
- `src/components/WelcomeOverlay.tsx` — Phase 1 (drop framer-motion).
- `src/utils/fileHelpers.ts` — Phase 1 (`formatDate` → `Intl`).
- `src/lib/tmdb.ts`, `/api/metadata` — Phase 8 (remove).
- `src/app/layout.tsx` — staged `viewport` migration, commit in Phase 8.
- `wrangler.toml` — keep (name `gd-mi-index`, `nodejs_compat`, `pages_build_output_dir = ".vercel/output/static"`).
- `package.json` — prune `axios`, `date-fns`, `framer-motion`, `shaka-player`; replace `googleapis`.

Full approved plan: `C:\Users\kekeb\.claude\plans\goofy-munching-beacon.md`
