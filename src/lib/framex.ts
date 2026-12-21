// Shared frameX TV types + client-side URL helpers.
// Pure module: safe to import from either a server route or a client component.

export type FramexMediaType = 'movie' | 'tv';

export interface FramexProvider {
    id: string;
    name: string;
    tagline?: string;
    category?: string;
    status?: string;
}

export interface FramexAudioTrack {
    id: string;
    language?: string;
    label?: string;
    default?: boolean;
}

export interface FramexSource {
    url: string;
    quality?: string;
    type?: 'hls' | 'mp4' | 'dash' | string;
    server?: string;
    audio?: string;
    skipProxy?: boolean;
    hasMultipleAudio?: boolean;
    audioTracks?: FramexAudioTrack[];
}

export interface FramexSubtitle {
    url: string;
    label: string;
    lang?: string;
    language?: string;
    format?: string;
    source?: string;
    isDefault?: boolean;
}

export interface FramexStreamResponse {
    success: boolean;
    provider?: string;
    sources: FramexSource[];
    subtitles?: FramexSubtitle[];
    alternates?: string[];
    errors?: Record<string, unknown>;
    error?: string;
    code?: string;
}

export interface FramexMedia {
    id: string;
    title: string;
    type: FramexMediaType | string;
    year?: string;
    rating?: string;
    poster?: string;
    image?: string;
    backdrop?: string;
    overview?: string;
}

export interface FramexListResponse {
    success: boolean;
    page?: number;
    totalPages?: number;
    totalResults?: number;
    results: FramexMedia[];
    error?: string;
}

export interface FramexSeason {
    id?: number;
    number?: number;
    season_number: number;
    name: string;
    overview?: string;
    poster?: string;
    episode_count?: number;
    air_date?: string;
}

export interface FramexEpisode {
    id?: number;
    number?: number;
    episode_number: number;
    season_number?: number;
    name: string;
    overview?: string;
    still?: string;
    still_path?: string;
    air_date?: string;
    vote_average?: number;
}

export interface FramexTitleDetail extends FramexMedia {
    tagline?: string;
    genres?: string[];
    release_date?: string;
    number_of_seasons?: number;
    seasons?: FramexSeason[];
    cast?: unknown[];
}

export interface FramexSeasonDetail {
    success: boolean;
    season_number?: number;
    number?: number;
    name?: string;
    overview?: string;
    episodes?: FramexEpisode[];
}

// ---------------------------------------------------------------------------
// Official embed player (https://framextv.app/api — "API & Embed Documentation")
// ---------------------------------------------------------------------------
//
// frameX's server-side /api/stream no longer resolves real streams: it answers
// every title/provider with a placeholder `bumper.m3u8`. The official site
// resolves sources in the browser instead, and the documented integration is
// its embed player in an iframe plus the postMessage API below. So the playback
// surface in this app is the embed; our own bridge is only used for metadata
// (trending, search, details, seasons, providers).

export const FRAMEX_EMBED_ORIGINS = [
    'https://framextv.app',
    'https://framextv.tech',
    'https://framextv.fun',
    'https://framextv.pro',
] as const;

export interface FramexEmbedOptions {
    id: string;
    type: FramexMediaType | string;
    season?: number;
    episode?: number;
    title?: string;
    poster?: string;
    /** Resume position in seconds (sent as the `t` query parameter). */
    startSeconds?: number;
    /** Pre-selected extraction server (`server` query parameter). */
    provider?: string;
    autoplay?: boolean;
    muted?: boolean;
    /** Accent colour as 6 hex digits without the `#`. */
    color?: string;
    /** Show the Skip Intro / Recap / Outro pill (embed default: on). */
    skipIntro?: boolean;
    /** Auto-skip intros without the pill. */
    autoskip?: boolean;
    /** Fallback subtitle language code (e.g. 'en'). */
    defaultSub?: string;
}

/** Build the official embed URL for a title, optionally on a mirror origin. */
export function framexEmbedUrl(options: FramexEmbedOptions, originIndex: number = 0): string {
    const origin = FRAMEX_EMBED_ORIGINS[originIndex] ?? FRAMEX_EMBED_ORIGINS[0];
    const path = options.type === 'tv'
        ? `/embed/tv/${encodeURIComponent(options.id)}/${options.season ?? 1}/${options.episode ?? 1}`
        : `/embed/movie/${encodeURIComponent(options.id)}`;

    const params = new URLSearchParams();
    params.set('autoplay', options.autoplay === false ? '0' : '1');
    params.set('muted', options.muted ? '1' : '0');
    if (options.title) params.set('title', options.title);
    if (options.poster) params.set('poster', options.poster);
    if (options.provider && options.provider !== 'auto') params.set('server', options.provider);
    if (options.color) params.set('color', options.color);
    params.set('controls', '1');

    if (options.type === 'tv') {
        params.set('episodeSelector', '1');
        params.set('nextEpisode', '1');
    }
    if (options.skipIntro === false) params.set('skipIntro', '0');
    if (options.autoskip) params.set('autoskip', '1');
    if (options.defaultSub) params.set('defaultSub', options.defaultSub);

    // We keep our own resume position (`t`). When there is one, turn the
    // embed's own history off so the two cannot disagree; otherwise leave its
    // default (resume=1) in place.
    if (options.startSeconds && options.startSeconds > 5) {
        params.set('t', String(Math.floor(options.startSeconds)));
        params.set('resume', '0');
    }

    return `${origin}${path}?${params.toString()}`;
}

/** True for a postMessage origin belonging to the embed player. */
export function isFramexEmbedOrigin(origin: string): boolean {
    return (FRAMEX_EMBED_ORIGINS as readonly string[]).includes(origin);
}

/** Payload shape the embed posts to the host page (docs: postMessage API). */
export interface FramexEmbedEvent {
    event: string;
    mediaType?: string;
    id?: string;
    title?: string;
    poster?: string;
    /** `timeupdate` carries currentTime, `progress` carries timestamp. */
    currentTime?: number;
    timestamp?: number;
    time?: number;
    duration?: number;
    percent?: number;
    completed?: boolean;
    season?: number;
    episode?: number;
    paused?: boolean;
    played?: boolean;
}

/** Route every frameX metadata call through our same-origin bridge. */
export function framexApiUrl(path: string, search?: string): string {
    const clean = path.replace(/^\/+/, '');
    const query = search ? (search.startsWith('?') ? search : `?${search}`) : '';
    return `/api/framex/${clean}${query}`;
}

/** Same-origin URL that relays a playlist or media file with the right referer. */
export function relayUrl(url: string, referer?: string, origin?: string): string {
    const params = new URLSearchParams({ u: url });
    if (referer) params.set('ref', referer);
    if (origin) params.set('origin', origin);
    return `/api/framex/relay?${params.toString()}`;
}

/** Same-origin URL that converts an upstream SRT/VTT cue file into WebVTT. */
export function subtitleUrl(url: string): string {
    return `/api/framex/subtitle?u=${encodeURIComponent(url)}`;
}

/** Derive a referer/origin pair for providers whose edges demand one. */
export function sourceReferer(server?: string): { referer: string; origin: string } | null {
    if (!server) return null;
    const s = server.toLowerCase();
    if (s.includes('films365')) return { referer: 'https://www.films365.org/', origin: 'https://www.films365.org' };
    if (s.includes('rivestream')) return { referer: 'https://www.rivestream.app/', origin: 'https://www.rivestream.app' };
    if (s.includes('vidlink')) return { referer: 'https://vidlink.pro/', origin: 'https://vidlink.pro' };
    if (s.includes('filmboom')) return { referer: 'https://filmboom.top/', origin: 'https://filmboom.top' };
    return null;
}
