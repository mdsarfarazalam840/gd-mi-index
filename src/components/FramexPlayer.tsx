'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, ExternalLink, RotateCcw, Loader2, Tv } from 'lucide-react';
import { useFramexStore, type FramexPlayRequest } from '@/store/useFramexStore';
import {
    type FramexEmbedEvent,
    framexEmbedUrl,
    isFramexEmbedOrigin,
} from '@/lib/framex';
import { recordWatch, removeWatchEntry } from '@/lib/user-library';

const HISTORY_WRITE_INTERVAL_MS = 4000;

// ---------------------------------------------------------------------------
// frameX TV player.
//
// Playback is the official frameXTV embed in an iframe
// (https://framextv.app/api — "API & Embed Documentation"):
//
//   https://framextv.app/embed/movie/<tmdbId>
//   https://framextv.app/embed/tv/<tmdbId>/<season>/<episode>
//
// frameX's server-side /api/stream now answers every request with a
// placeholder "bumper" playlist, so its stream JSON is no longer playable.
// The embed resolves real sources in the browser the way the official site
// does, ships its own controls, provider pills, subtitles and episode drawer,
// and reports playback through the documented postMessage API:
//
//   host → embed  { action: 'play' | 'pause' | 'seek' | 'setProvider' | … }
//   embed → host  frameXTV:ready | progress | play | pause | ended | episodechange
//
// We use those events to keep our own resume position (same localStorage keys
// the previous native player used) and rotate to a mirror host when an embed
// origin never comes up.
// ---------------------------------------------------------------------------

// The embed ships a large JS bundle, so `frameXTV:ready` can take a while on a
// cold start. Until then we show a spinner; after this long we also offer a
// retry / open-in-new-tab escape hatch. (Note: framextv.tech/.fun/.pro all
// 301 to framextv.app, so rotating hosts just restarts the same load.)
const SLOW_LOAD_MS = 20_000;

function progressKeyFor(request: FramexPlayRequest | null, season: number, episode: number): string {
    if (!request) return '';
    return request.type === 'tv'
        ? `framex_progress_${request.id}_s${season}e${episode}`
        : `framex_progress_${request.id}_movie`;
}

function readSavedProgress(key: string): number {
    if (!key || typeof window === 'undefined') return 0;
    try {
        const value = Number(window.localStorage.getItem(key) || '0');
        return Number.isFinite(value) && value > 5 ? value : 0;
    } catch {
        return 0;
    }
}

export default function FramexPlayer() {
    const request = useFramexStore((s) => s.request);
    const closePlayer = useFramexStore((s) => s.closePlayer);
    const nonce = useFramexStore((s) => s.nonce);

    const [reloadCount, setReloadCount] = useState(0);
    const [ready, setReady] = useState(false);
    const [slow, setSlow] = useState(false);

    // Episode the embed is currently on. Starts at the requested episode and
    // follows frameXTV:episodechange (the embed's own Next Episode button), so
    // progress is stored against the right episode without reloading the frame.
    const [season, setSeason] = useState(request?.season ?? 1);
    const [episode, setEpisode] = useState(request?.episode ?? 1);
    // Continue Watching: last playhead seen from the embed, plus a throttle so
    // the embed's frequent timeupdate events do not write storage every tick.
    const lastWatchWriteRef = useRef(0);
    const latestProgressRef = useRef<{ time: number; duration?: number; season: number; episode: number; title: string; poster?: string } | null>(null);

    useEffect(() => {
        setSeason(request?.season ?? 1);
        setEpisode(request?.episode ?? 1);
    }, [request?.id, request?.season, request?.episode]);

    // Resume position for the *requested* episode. Kept on the request (not on
    // the episode state above) so an in-player episode change never alters the
    // iframe URL and restarts playback.
    const startSeconds = useMemo(() => {
        if (!request) return 0;
        return readSavedProgress(progressKeyFor(request, request.season ?? 1, request.episode ?? 1));
    }, [request]);

    const embedUrl = useMemo(() => {
        if (!request) return '';
        return framexEmbedUrl({
            id: request.id,
            type: request.type,
            season: request.season ?? 1,
            episode: request.episode ?? 1,
            title: request.title,
            poster: request.poster,
            provider: request.provider,
            startSeconds,
            color: '3b82f6',
        });
    }, [request, startSeconds]);

    // A new title/episode (or store.reload()) starts from a clean slate.
    useEffect(() => {
        setReady(false);
        setSlow(false);
    }, [request?.id, request?.type, request?.season, request?.episode, nonce]);

    // postMessage API — only from an embed origin, only frameXTV:* events.
    useEffect(() => {
        if (!request) return;

        const onMessage = (event: MessageEvent) => {
            if (!isFramexEmbedOrigin(event.origin)) return;
            const data = event.data as FramexEmbedEvent | null;
            if (!data || typeof data !== 'object' || typeof data.event !== 'string') return;
            if (!data.event.startsWith('frameXTV:')) return;

            switch (data.event) {
                case 'frameXTV:ready':
                    setReady(true);
                    setSlow(false);
                    break;
                case 'frameXTV:progress':
                case 'frameXTV:timeupdate': {
                    // progress events use `timestamp`, timeupdate uses `currentTime`.
                    const time = Number(data.currentTime ?? data.timestamp ?? data.time ?? 0);
                    const s = data.season ? Number(data.season) : season;
                    const e = data.episode ? Number(data.episode) : episode;
                    const key = progressKeyFor(request, s, e);
                    try {
                        if (data.completed) window.localStorage.removeItem(key);
                        else if (time > 0) window.localStorage.setItem(key, String(time));
                    } catch {
                        /* storage full or unavailable */
                    }

                    const isTv = request.type === 'tv';
                    const title = data.title || request.title;
                    const poster = data.poster || request.poster;
                    const duration = Number.isFinite(Number(data.duration)) && Number(data.duration) > 0 ? Number(data.duration) : undefined;
                    latestProgressRef.current = { time, duration, season: s, episode: e, title, poster };

                    if (data.completed) {
                        latestProgressRef.current = null;
                        removeWatchEntry('framex', request.id, isTv ? s : undefined, isTv ? e : undefined);
                    } else if (time > 0) {
                        const now = Date.now();
                        if (now - lastWatchWriteRef.current > HISTORY_WRITE_INTERVAL_MS) {
                            lastWatchWriteRef.current = now;
                            recordWatch({
                                kind: 'framex',
                                id: request.id,
                                title,
                                poster,
                                season: isTv ? s : undefined,
                                episode: isTv ? e : undefined,
                                time,
                                duration,
                            });
                        }
                    }
                    break;
                }
                case 'frameXTV:episodechange':
                    if (data.season) setSeason(Number(data.season));
                    if (data.episode) setEpisode(Number(data.episode));
                    break;
                case 'frameXTV:ended':
                    latestProgressRef.current = null;
                    try {
                        window.localStorage.removeItem(progressKeyFor(request, season, episode));
                    } catch {
                        /* ignore */
                    }
                    removeWatchEntry(
                        'framex',
                        request.id,
                        request.type === 'tv' ? season : undefined,
                        request.type === 'tv' ? episode : undefined
                    );
                    break;
                default:
                    break;
            }
        };

        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [request, season, episode]);

    // When the player closes, keep the last playhead in Continue Watching.
    useEffect(() => {
        lastWatchWriteRef.current = 0;
        latestProgressRef.current = null;
        return () => {
            const last = latestProgressRef.current;
            if (!last || last.time <= 5) return;
            recordWatch({
                kind: 'framex',
                id: request?.id ?? '',
                title: last.title,
                poster: last.poster,
                season: request?.type === 'tv' ? last.season : undefined,
                episode: request?.type === 'tv' ? last.episode : undefined,
                time: last.time,
                duration: last.duration,
            });
        };
    }, [request?.id, request?.type, request?.season, request?.episode]);

    // If the embed never reports ready, surface a retry / open-in-new-tab hint.
    useEffect(() => {
        if (!request || ready) return;
        const timer = window.setTimeout(() => setSlow(true), SLOW_LOAD_MS);
        return () => window.clearTimeout(timer);
    }, [request, ready, reloadCount]);

    const reload = useCallback(() => {
        setReady(false);
        setSlow(false);
        setReloadCount((n) => n + 1);
    }, []);

    useEffect(() => {
        if (!request) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') closePlayer();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [request, closePlayer]);

    if (!request) return null;

    const episodeLabel = request.type === 'tv' ? `S${season} · E${episode}` : '';

    return (
        <div className="fixed inset-0 z-[100] bg-black flex flex-col">
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-neutral-950/95 border-b border-white/10">
                <div className="min-w-0 flex items-center gap-2">
                    <Tv className="h-4 w-4 text-primary shrink-0" />
                    <h3 className="text-white text-sm font-medium truncate">{request.title}</h3>
                    {episodeLabel && <span className="text-white/50 text-xs shrink-0">{episodeLabel}</span>}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <button
                        onClick={reload}
                        className="p-2 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                        title="Reload player"
                    >
                        <RotateCcw className="h-4 w-4" />
                    </button>
                    <a
                        href={embedUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="p-2 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                        title="Open in a new tab"
                    >
                        <ExternalLink className="h-4 w-4" />
                    </a>
                    <button
                        onClick={closePlayer}
                        className="p-2 rounded-lg text-white/80 hover:text-white bg-red-500/20 hover:bg-red-500/40 transition-colors"
                        title="Close (Esc)"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            </div>

            <div className="relative flex-1 bg-black">
                <iframe
                    key={`${embedUrl}|${reloadCount}|${nonce}`}
                    src={embedUrl}
                    title={request.title || 'frameX player'}
                    className="absolute inset-0 h-full w-full border-0"
                    allow="autoplay; fullscreen; picture-in-picture; encrypted-media; clipboard-write"
                    allowFullScreen
                    referrerPolicy="origin"
                />
                {!ready && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/60 text-center pointer-events-none">
                        <Loader2 className="h-8 w-8 animate-spin text-white/80" />
                        <p className="text-xs text-white/70">Starting frameX player…</p>
                        {slow && (
                            <div className="pointer-events-auto mt-2 flex flex-col items-center gap-2">
                                <p className="text-xs text-white/60">Taking longer than expected.</p>
                                <div className="flex items-center gap-2">
                                    <button
                                        onClick={reload}
                                        className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs"
                                    >
                                        Retry
                                    </button>
                                    <a
                                        href={embedUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs"
                                    >
                                        Open in a new tab
                                    </a>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
