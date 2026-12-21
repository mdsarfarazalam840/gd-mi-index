# GD-Index — Production System Design

> **Scope:** End-to-end production design for the GD-Index website — a login-free
> "Netflix + Drive" browser over one shared Google Drive. Covers system
> architecture, the design system as it ships **today** (Tailwind v3.4.1 / React
> 18.3.1 / HSL tokens), and a **future v4 migration roadmap** (Tailwind v4 /
> React 19 / OKLCH) adapted from the `tailwind-design-system` skill.
>
> **Companion doc:** performance/edge work lives in `OPTIMIZATION_PROGRESS.md`.
> This doc owns UI architecture, the design system, and component contracts.
>
> **Status:** 2026-07-30 — stack reality is Tailwind **v3.4.1**, React **18.3.1**,
> HSL CSS variables, `next-themes`. The skill's v4/React 19/OKLCH guidance is
> treated as a migration target, not current truth.

---

## 1. System context

**One line:** anonymous visitors browse, stream (with seek), and download media
from a single shared Google Drive, served from Cloudflare's free edge.

```
                    ┌─────────────────────────────────────────┐
   Browser          │        Cloudflare Pages + Workers        │        Google
   (anon user)      │            (edge, global)                │        Drive API
 ─────────────      │ ────────────────────────────────────    │      ─────────────
  RSC HTML  ◀───────┤  Next.js App Router (RSC + client)       │
  hydrate           │                                          │
                    │  /api/files    ── list/paginate ─────────┼──▶ Drive REST v3
  fetch JSON ◀──────┤  /api/search   ── query ─────────────────┼──▶ (fetch + OAuth
                    │  /api/download ── redirect/proxy ─────────┼──▶  refresh token)
  Range 206 ◀───────┤  /api/stream   ── byte proxy (Range) ─────┼──▶ files.get?alt=media
   video seek       │                                          │
                    │  CDN Cache-Control (listings/search JSON) │
                    └─────────────────────────────────────────┘

  Client-only heavy work (lazy, opt-in): video.js player, image viewer,
  Phase 7 MKV pipeline (Web-Demuxer → WebCodecs → libass-wasm), ffmpeg.wasm fallback.
```

**Actors:** anonymous viewer (only actor). No accounts, no roles. The Drive
account owner is the operator, configured entirely via encrypted env vars.

**Trust boundary:** the browser is untrusted; the Worker holds the only
credentials (OAuth refresh token) and never exposes them. Drive is reached only
server-side (edge). The client never sees a Google token or a raw Drive URL —
it only ever talks to same-origin `/api/*`.

---

## 2. Quality attributes (what "production" means here)

| Attribute | Target | How it's met |
|---|---|---|
| **Cost** | $0, no credit card, ever | Cloudflare Pages free tier (100K req/day, unmetered bandwidth) |
| **Latency (first paint)** | Server-rendered listing, no spinner flash | RSC shell fetches page 1 server-side (Phase 3) |
| **Streaming** | Instant seek on large media | HTTP Range → 206 byte proxy (I/O, dodges 10ms CPU cap) |
| **Bundle** | Light first-load JS | Lazy-load player/viewers via `next/dynamic({ssr:false})` (Phase 2) |
| **Security** | No credential leak, no injection | Secrets in CF env; Drive `q` escaping; env-driven CORS (Phase 6) |
| **Accessibility** | Keyboard + SR usable | Semantic tokens, focus rings, ARIA on interactive components (§6) |
| **Resilience** | Degrade, don't crash | Codec/feature gating (`isConfigSupported`), fallbacks, error states |

Non-goals (explicitly out of scope): auth/accounts, watch history, server-side
transcoding, DRM, upload/write. All deferred or rejected in
`OPTIMIZATION_PROGRESS.md`.

## 3. Frontend architecture

### 3.1 Rendering model (Next.js 15 App Router)

```
app/layout.tsx        RSC  — <html>, fonts, <ThemeProvider>, <WelcomeOverlay>, radial bg
  └ app/page.tsx      RSC  — async; fetches page 1 via driveClient (server-side)
      ├ Header        client
      ├ Breadcrumb    client
      └ FileBrowser   client — receives {initialFiles, initialNextPageToken} as props
          ├ ViewToggle / FilterPanel(dynamic) / FileGrid / FileList
          ├ ImageViewer  (next/dynamic, ssr:false)
          └ VideoPlayer  (next/dynamic, ssr:false)
```

The **server → client seam** is `page.tsx` → `FileBrowser`. The RSC shell fetches
the first listing with `driveClient.listFiles(...)` and hands it to the client
component as props; `FileBrowser` seeds the zustand store from those props and
**skips the first client fetch** (`skipNextFetchRef`), killing the
blank→spinner→data waterfall. This is Phase 3 in the optimization doc — **already
implemented** (checklist there is stale; see §8).

**Heavy components are lazily imported** (`next/dynamic`, `ssr:false`) inside
`FileBrowser`: `VideoPlayer` (video.js), `ImageViewer`, `FilterPanel`. Their
JS and CSS become separate chunks that never touch first-load. This is Phase 2 —
also **already implemented**.

### 3.2 State management (zustand)

Two stores keep view/data state out of the RSC tree and out of prop-drilling:

- **`useFileStore`** — `files`, `currentFolder`, `breadcrumbs`, `viewMode`,
  `isLoading`, `error`, `searchQuery`, `filters`, `selectedFiles`,
  `nextPageToken` + actions (`setFiles`, `appendFiles`, `setCurrentFolder`, …).
- **`useUIStore`** — ephemeral UI (open viewer, active media file, overlay flags).

`FileBrowser` orchestrates fetching: initial load reacts to `currentFolder` /
`searchQuery`; infinite scroll uses an `IntersectionObserver` against a sentinel
with **refs** (`nextPageTokenRef`, `isLoadingMoreRef`, …) so the observer isn't
recreated on every state tick. Client-side filter/sort runs over `files` into
`displayedFiles`.

**Rule:** RSC components never import a store (stores are `'use client'`).
Server data crosses the boundary only as props.

### 3.3 Data fetching contract

| Endpoint | Purpose | Shape |
|---|---|---|
| `GET /api/files?folderId&pageToken&pageSize` | Folder listing / pagination | `{ data: DriveFile[], nextPageToken }` |
| `GET /api/search?q=` | Search (no pagination path) | `{ data: DriveFile[] }` |
| `GET /api/stream/[fileId]` (Range) | Byte-proxy playback | `206` + `Content-Range`/`Accept-Ranges` |
| `GET /api/download/[fileId]` | Download | attachment stream |
| `GET /api/auth`, `/api/auth/callback` | One-time operator OAuth setup | redirect flow |

Client fetches are always **same-origin `/api/*`** — never Drive directly.

## 4. Backend / edge architecture

### 4.1 Runtime

Every `/api/*` route is `export const runtime = 'edge'` — they run in Cloudflare
Workers isolates, not Node. Consequences (all handled in Phase 4):

- **No `googleapis`** (Node-only). Drive is reached via **REST v3 over `fetch`**
  (`https://www.googleapis.com/drive/v3/files`) with an OAuth **refresh-token**
  flow (`https://oauth2.googleapis.com/token`).
- **In-memory `Map` cache does not survive across isolates** — they're ephemeral.
  Durable caching therefore comes from **CDN `Cache-Control` headers** on the
  listing/search JSON; the `Map` stays as an opportunistic isolate-local L1 (Phase 5).
- **128 MB isolate / 10 ms CPU** limits — never buffer a whole file; never do
  CPU-bound transcoding server-side.

### 4.2 `GoogleDriveClient` contract

A single `driveClient` singleton wraps Drive. Method names are frozen so call
sites (RSC `page.tsx`, API routes) don't change: `listFiles`, `searchFiles`,
`getFile`, `getFileStream`.

**`getFileStream(fileId, range)` returns a raw `fetch` `Response`** (Web
`ReadableStream` body). The route forwards the client's `Range` header upstream
to `files.get?alt=media`, then re-emits Drive's `206` with `Content-Range` /
`Accept-Ranges` verbatim. This is the crux of the streaming design: **the Worker
is a byte pipe, not a buffer** — memory stays flat regardless of file size, and
it's I/O-bound so the 10 ms CPU cap is never approached. (Recorded in memory as
`phase4-getfilestream-contract`.)

### 4.3 Streaming sequence

```
Browser <video>            Worker /api/stream/[id]         Google Drive
    │  GET Range: bytes=N-      │                                │
    ├──────────────────────────▶  forward Range ────────────────▶ files.get?alt=media
    │                           │                                │  206 + Content-Range
    │  206 + Content-Range      │◀── stream body (ReadableStream)┤
    │◀──────── piped ───────────┤   (never fully buffered)       │
    │  seek → new Range ...     │                                │
```

### 4.4 Caching strategy (Phase 5) ✅

Two tiers, no hand-rolled Cache API plumbing:

- **Durable, cross-isolate layer — CDN response headers.** Listings/search JSON
  carry `Cache-Control: public, s-maxage=60, stale-while-revalidate=300`. This
  lets Cloudflare's edge cache serve and revalidate on our behalf — idiomatic for
  Pages Functions, and avoids the sharp edges of manually driving `caches.default`
  (cache-key management, `waitUntil` writes). Applied on `/api/files` and
  `/api/search`.
- **Opportunistic L1 — `src/lib/cache.ts` in-memory `Map`.** Kept **as-is**. It's
  a best-effort, isolate-local cache (60 s TTL) that spares repeat Drive round-trips
  *within* a warm isolate. It does **not** survive across isolates — that's the CDN
  layer's job, above — so it's deliberately left unchanged rather than promoted to
  `caches.default`.
- **OAuth access token in KV — deferred.** A shared-token KV binding adds a
  namespace + write path for marginal benefit at current scale; revisit only if
  token-refresh contention appears. No `[[kv_namespaces]]` in `wrangler.toml` today.
- `/api/stream` and `/api/download`: **not** cached at app layer (Range-varying,
  large); rely on Drive + CDN.

### 4.5 Security posture

| Concern | Control | Phase |
|---|---|---|
| Credential exposure | OAuth `client_id`/`client_secret`/`refresh_token` + `ALLOWED_ORIGIN` as **CF encrypted env / wrangler secrets**; `.dev.vars` (gitignored) locally; never in repo | 6 |
| Drive query injection | Escape single quotes in `q`: `value.replace(/'/g, "\\'")` in `searchFiles`/`listFiles` | 6 |
| Secret-presence leak | Remove env-presence `console.log`s (they reveal which secrets are set) | 6 |
| CORS | Replace `Access-Control-Allow-Origin: *` with env-driven `ALLOWED_ORIGIN` | 6 |
| No auth on public endpoints | **By design** — read-only, single shared public Drive. Documented, not a defect. There is no write/upload/delete surface. |  — |

> **Security note:** because there is no auth layer, the *only* thing standing
> between the public and the Drive account is (a) scoping the OAuth token to a
> single read-only shared folder and (b) the routes never exposing raw Drive URLs
> or tokens. Both must hold. Anyone with the site URL can enumerate and download
> everything the token can see — that is the intended product, so the shared
> Drive must contain *only* content meant to be public.

## 5. Design system — current (Tailwind v3.4.1 / React 18 / HSL)

This is the system that **builds and ships today**. The `tailwind-design-system`
skill targets v4 (OKLCH, `@theme`, React 19 ref-as-prop); its *patterns* (semantic
tokens, CVA variants, compound components, focus/disabled utilities) are adopted
here, but re-expressed on the real stack. The v4 end-state is §9.

### 5.1 Token hierarchy

```
Brand intent (neon / glass / Apple-clean)
   └── Semantic HSL tokens   (--primary, --muted, --border, --ring, --radius …)
        └── Tailwind mapping  (tailwind.config → colors.primary: hsl(var(--primary)))
             └── Utility usage  (bg-primary, text-muted-foreground, ring-ring)
```

Tokens are **space-separated HSL channels** in `globals.css` — `--primary: 190 90% 60%`
— so alpha works through Tailwind's slash syntax (`bg-primary/40`, `ring-primary/40`).
Two themes only: `:root` (light, Apple-blue `--primary: 220 90% 50%`, `--radius: 0.75rem`)
and `.dark` (futuristic neon, `--background: 240 10% 4%`, `--primary: 190 90% 60%`).
`next-themes` toggles the `.dark` class; no token is hardcoded in a component.

### 5.2 Semantic tokens (the vocabulary)

| Token | Role | Light | Dark |
|---|---|---|---|
| `--background` / `--foreground` | page canvas / body text | white / near-black | `240 10% 4%` / white |
| `--card` / `--card-foreground` | surface / text on surface | white | `240 10% 6%` |
| `--primary` / `--primary-foreground` | brand action, focus, glow | Apple blue `220 90% 50%` | neon cyan `190 90% 60%` |
| `--secondary` / `--muted` | quiet surfaces, disabled | `220 10% 92%` / `95%` | `220 30% 16%` / `240 10% 12%` |
| `--accent` | gradient partner, highlights | violet `260 70% 65%` | violet `260 70% 65%` |
| `--destructive` | errors, delete | pink-red `340 80% 60%` | same |
| `--border` / `--input` / `--ring` | hairlines / field edge / focus ring | `220 10% 90%` | `240 10% 14%` / ring = primary |
| `--radius` | corner scale (`rounded-lg` = var) | `0.75rem` | inherited |

**Rule:** components reference tokens, never raw palette (`bg-primary`, not
`bg-blue-500`). This is what lets the whole neon/light duality flip from one class.

### 5.3 Component classes (glassmorphism / neon layer)

Defined once in `globals.css @layer components`, consumed everywhere:

- `.glass` — core panel: `bg-background/40 backdrop-blur-2xl` + inset highlight shadow.
- `.glass-panel` — brighter overlay/card variant with light+dark shadow pairs.
- `.card-hover` — lift-on-hover (`-translate-y-1`, glow shadow, cubic-bezier).
- `.glow-ring` — active/selected neon ring. **⚠ contains a token bug — see §7.**
- `.smooth-transition` — shared 300ms ease.
- `.skeleton` — shimmer loader (keyframed gradient sweep).
- `.masonry-grid` / `.masonry-item` — CSS-grid masonry for the image view.

These are deliberately CSS classes (not React components): they're
presentation-only, reused across server and client trees, and carry no state.

### 5.4 Component patterns (CVA, adapted to React 18)

The skill's CVA/compound patterns are the right structure for the interactive
primitives (Button, Card, Input, Label, Grid, Container). Two **required
adaptations** vs the skill's verbatim code:

1. **React 18 → keep `forwardRef`.** The skill drops `forwardRef` because it
   assumes React 19 ref-as-prop. This project is React **18.3.1**, so a ref-taking
   primitive MUST use `React.forwardRef`. Using the skill's ref-as-prop signature
   here silently drops the ref.
2. **HSL tokens, existing `cn`.** Variant class strings stay identical to the
   skill (`bg-primary text-primary-foreground hover:bg-primary/90` …) because our
   Tailwind mapping already resolves those names to `hsl(var(--…))`. Reuse the
   existing `cn` from `src/lib/utils.ts`.

```tsx
// src/components/ui/button.tsx — CVA + React 18 forwardRef
import { forwardRef } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium smooth-transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
        outline: 'border border-border bg-background hover:bg-accent hover:text-accent-foreground',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: { default: 'h-10 px-4 py-2', sm: 'h-9 px-3', lg: 'h-11 px-8', icon: 'h-10 w-10' },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button ref={ref} className={cn(buttonVariants({ variant, size, className }))} {...props} />
  )
)
Button.displayName = 'Button'
```

> Note: `size: 'icon'` uses `h-10 w-10`, **not** the skill's `size-10` — the
> `size-*` utility is v4. Same for Card/Input/Label/Grid/Container: copy the
> skill's variant tables from `references/details.md` verbatim, but wrap each in
> `forwardRef` and swap any `size-*` for `h-* w-*`. `@radix-ui/react-slot`
> (`asChild`) and CVA are **not yet installed** — add `class-variance-authority`
> before introducing these, and only pull in Radix if a real dialog/menu needs it.

Optional, low-cost win: add the skill's `focusRing` and `disabled` string
helpers to `src/lib/utils.ts` so every custom control shares one focus/disabled
contract instead of re-typing the classes.

## 6. Accessibility

No-login, media-heavy sites still have to be keyboard- and screen-reader-usable.
The token system does most of the heavy lifting; the rest is discipline on
interactive elements.

- **Focus is always visible.** Every interactive primitive carries
  `focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2`
  (the `focusRing` helper from §5.4). `--ring` is bound to `--primary`, so focus
  reads as brand neon in dark, Apple-blue in light. Never `outline-none` without
  a replacement ring.
- **Contrast.** Body text uses `--foreground` on `--background`; the dark theme
  (`0 0% 100%` on `240 10% 4%`) clears WCAG AA comfortably. The one thing to
  watch is `--muted-foreground` on glass surfaces — verify AA (4.5:1) for any
  small text placed over `.glass` (the blur lowers effective contrast). Full WCAG
  conformance needs manual AT testing + expert review; this covers the mechanics.
- **Keyboard.** File grid/list items are real focusable controls (button/link
  semantics), Tab-reachable in DOM order; the video/image viewers trap focus while
  open and restore it on close; Escape closes overlays. Infinite scroll must not
  steal focus when new rows append.
- **Screen readers / ARIA.** Icon-only controls (theme toggle, view toggle, close)
  need `aria-label` or an `.sr-only` label — icons alone announce nothing.
  Loading states use `aria-busy`/`role="status"`; error states use `role="alert"`
  (already the pattern in the skill's `Input`). Decorative glow/blur elements are
  `aria-hidden`.
- **Motion.** Honor `prefers-reduced-motion` for the shimmer, `card-hover` lift,
  and overlay transitions — gate the animations, keep the layout.

## 7. Known defect — the `rgba(var(--primary), …)` glow bug

**Severity: cosmetic but silent.** Because tokens are stored as *space-separated
HSL channels* (`--primary: 190 90% 60%`), wrapping them in `rgba()` produces
invalid CSS and the effect renders **nothing** — no error, just a missing glow.

Two confirmed sites:

| File | Line | Current (broken) | Fix |
|---|---|---|---|
| `src/app/globals.css` | `.glow-ring` (~84) | `shadow-[0_0_15px_rgba(var(--primary),0.3)]` | `shadow-[0_0_15px_hsl(var(--primary)/0.3)]` |
| `src/components/FileBrowser.tsx` | 234 | `drop-shadow-[0_0_15px_rgba(var(--primary),0.8)]` | `drop-shadow-[0_0_15px_hsl(var(--primary)/0.8)]` |

Rule going forward: **an HSL-channel token is only valid inside `hsl(…)`.** For
alpha, use `hsl(var(--primary) / <alpha>)` in arbitrary values, or Tailwind's
slash on a mapped color (`shadow-primary/30`) where a color utility exists.
Grep for `rgba(var(` before shipping — any hit is this bug. (Any `pulse-glow`
keyframe using the same `rgba(var(--…))` form is broken identically.)

## 8. Doc vs code reconciliation (checklist drift)

`OPTIMIZATION_PROGRESS.md` marks Phases 2 and 3 as unchecked, but the code proves
both are **already done**:

- **Phase 3 (server-render initial listing):** `src/app/page.tsx` is an async RSC
  shell — `await driveClient.listFiles('root', undefined, 50)` — passing
  `initialFiles` / `initialNextPageToken` into `FileBrowser`, which seeds the
  store and skips the first client fetch (`skipNextFetchRef`). ✅ implemented.
- **Phase 2 (lazy-load heavy client components):** `FileBrowser.tsx` `next/dynamic`
  imports `FilterPanel`, `ImageViewer`, `VideoPlayer` with `{ ssr: false }`. ✅
  implemented (the optimization doc still describes doing this in `page.tsx`, but
  the RSC split moved it into `FileBrowser`).

**Action:** tick Phases 2 & 3 in `OPTIMIZATION_PROGRESS.md` and note the Phase-2
location moved to `FileBrowser`. This doc treats them as done. Phases 1, 5, 6, 8
remain genuinely open there; Phase 7 (MKV) is future work.

## 9. Future roadmap — Tailwind v4 / React 19 / OKLCH

This is the end-state the `tailwind-design-system` skill describes. It is **not**
required to ship, and it is decoupled from the edge/streaming work in
`OPTIMIZATION_PROGRESS.md` — treat it as a separate, later track. Do it only when
there's a reason (React 19 upgrade, wanting OKLCH gamut, dropping config/plugins).

### 9.1 Why migrate (and why not yet)

- **Upside:** CSS-first config (no `tailwind.config.ts`), OKLCH perceptual
  uniformity (smoother neon gradients, predictable lightness), native animations
  (drop `tailwindcss-animate`), `@utility`/`color-mix()` for the alpha scale,
  simpler component code once React 19 lands (`forwardRef` gone).
- **Why hold:** v4 needs React 19 for the ref-as-prop pattern the skill uses;
  video.js / next-themes / @tanstack/react-virtual compatibility must be verified
  on React 19 first. OKLCH reauthoring of the whole neon palette is a design pass,
  not a mechanical swap. None of it improves the $0/edge/streaming goals.

### 9.2 Sequenced migration (safe order, each step buildable)

1. **Upgrade React 18.3 → 19** *first, independently.* Verify video.js,
   next-themes, zustand, react-virtual all mount. This unblocks the ref changes;
   until it's green, stay on v3.
2. **Directives:** `@tailwind base/components/utilities` → `@import "tailwindcss"`.
3. **Config → CSS:** port `tailwind.config.ts` `theme.extend` into a CSS `@theme`
   block; delete the config once nothing references it.
4. **Dark mode:** `darkMode: "class"` → `@custom-variant dark (&:where(.dark, .dark *))`.
   `next-themes` keeps toggling `.dark` — no change to the provider.
5. **Colors → OKLCH:** reauthor `--primary`/`--accent`/etc. as OKLCH in `@theme`.
   **This is the biggest task** — re-tune the neon dark palette by eye; don't
   auto-convert HSL→OKLCH and assume it looks the same. Do light and dark together.
6. **Animations:** move `@keyframes` (shimmer, fade/slide, float, pulse-glow) into
   `@theme` as `--animate-*`; remove `tailwindcss-animate` if present.
7. **Alpha scale:** replace ad-hoc `/40` glass opacities and the (now-fixed) glow
   with `color-mix()`-generated `--color-primary-*` variants where it clarifies.
8. **Components:** drop `forwardRef` for ref-as-prop; swap `h-* w-*` → `size-*`;
   custom plugins → `@utility` (e.g. a `text-gradient` for the neon headings).

### 9.3 Risk callouts

- **Don't** start v4 before React 19 is green — the skill's component signatures
  assume ref-as-prop and will silently drop refs on React 18.
- **OKLCH is a redesign, not a find-replace.** Budget design time; keep the HSL
  values in git history as the reference.
- **Re-audit the glow bug in the new syntax.** In v4 the correct alpha form is
  still `oklch(var(--primary) / <alpha>)` or a `color-mix()` token — never
  `rgba(var(--…))`. §7's rule survives the migration.
- Migrate **incrementally on a branch**; v3 and v4 config cannot coexist, so this
  is a single cutover PR, fully built and smoke-tested (both themes, all viewers)
  before merge.

---

## Appendix — document map

| Concern | Lives in |
|---|---|
| Performance, edge, streaming, MKV pipeline, phase checklist | `OPTIMIZATION_PROGRESS.md` |
| System context, quality attributes, FE/edge architecture | §1–§4 here |
| Design system as-shipped (v3/HSL) + component contracts | §5 here |
| Accessibility | §6 here |
| Known defects | §7 here |
| Doc/code drift reconciliation | §8 here |
| Tailwind v4 / React 19 / OKLCH future | §9 here |
