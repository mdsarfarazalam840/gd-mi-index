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
