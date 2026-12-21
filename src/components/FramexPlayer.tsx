'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    X,
    ExternalLink,
    RotateCcw,
    Loader2,
    Tv,
    ChevronLeft,
    ChevronRight,
    ListVideo,
    Server,
    Settings2,
    Check,
} from 'lucide-react';
import { useFramexStore, type FramexPlayRequest } from '@/store/useFramexStore';
import {
    type FramexEmbedEvent,
    type FramexEpisode,
    type FramexProvider,
    framexApiUrl,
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
// frameX's server-side /api/stream answers every request with a placeholder
// "bumper" playlist, so the embed resolves real sources in the browser. It
// ships its own controls/subtitles/episode drawer and talks to us through the
// documented postMessage API:
//
//   host → embed  play | pause | seek | setProvider | setEpisode | nextEpisode | …
//   embed → host  frameXTV:ready | progress | timeupdate | episodechange | ended
//
// On top of the embed we add our own episode strip (prev/next + episode
// drawer), a server picker and player settings (skip-intro / autoskip /
// default subtitle language — embed query parameters, applied by reloading at
// the current position).
// ---------------------------------------------------------------------------

// The embed ships a large JS bundle, so `frameXTV:ready` can take a while on a
// cold start. Until then we show a spinner; after this long we also offer a
// retry / open-in-new-tab escape hatch. (framextv.tech/.fun/.pro all 301 to
// framextv.app, so rotating hosts just restarts the same load.)
const SLOW_LOAD_MS = 20_000;

const SETTINGS_KEY = 'gd_framex_settings_v1';

const SUBTITLE_LANGUAGES: Array<{ code: string; label: string }> = [
    { code: '', label: 'Player default' },
    { code: 'en', label: 'English' },
    { code: 'hi', label: 'Hindi' },
    { code: 'ta', label: 'Tamil' },
    { code: 'te', label: 'Telugu' },
    { code: 'ml', label: 'Malayalam' },
];

interface FramexSettings {
    skipIntro: boolean;
    autoskip: boolean;
    defaultSub: string;
}

function readSettings(): FramexSettings {
    const fallback: FramexSettings = { skipIntro: true, autoskip: false, defaultSub: '' };
    if (typeof window === 'undefined') return fallback;
    try {
        const raw = window.localStorage.getItem(SETTINGS_KEY);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        return {
            skipIntro: parsed?.skipIntro !== false,
            autoskip: parsed?.autoskip === true,
            defaultSub: typeof parsed?.defaultSub === 'string' ? parsed.defaultSub : '',
        };
    } catch {
        return fallback;
    }
}

function writeSettings(settings: FramexSettings): void {
    try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
        /* storage blocked */
    }
}

function episodeNumber(episode: FramexEpisode): number {
    return Number(episode.episode_number ?? episode.number ?? 0);
}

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

type OpenMenu = 'none' | 'episodes' | 'providers' | 'settings';

export default function FramexPlayer() {
    const request = useFramexStore((s) => s.request);
    const closePlayer = useFramexStore((s) => s.closePlayer);
    const nonce = useFramexStore((s) => s.nonce);

    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [reloadCount, setReloadCount] = useState(0);
    const [ready, setReady] = useState(false);
    const [slow, setSlow] = useState(false);
    const [menu, setMenu] = useState<OpenMenu>('none');

    // Episode the embed is currently on. Starts at the requested episode and
    // follows frameXTV:episodechange, so progress is stored against the right
    // episode without reloading the frame.
    const [season, setSeason] = useState(request?.season ?? 1);
    const [episode, setEpisode] = useState(request?.episode ?? 1);

    const [episodes, setEpisodes] = useState<FramexEpisode[]>([]);
    const [providers, setProviders] = useState<FramexProvider[]>([]);
    const [provider, setProvider] = useState<string | undefined>(request?.provider);
    const [settings, setSettings] = useState<FramexSettings>(() => readSettings());
    // One-off resume position used when a settings change reloads the iframe.
    const [resumeAt, setResumeAt] = useState<number | null>(null);

    // Continue Watching: last playhead seen from the embed, plus a throttle so
    // the embed's frequent timeupdate events do not write storage every tick.
    const lastWatchWriteRef = useRef(0);
    const latestProgressRef = useRef<{ time: number; duration?: number; season: number; episode: number; title: string; poster?: string } | null>(null);

    const sendCommand = useCallback((action: Record<string, unknown>) => {
        // The embed always ends up on framextv.app after mirror redirects; the
        // payload carries no secrets, so a wildcard target is safe.
        iframeRef.current?.contentWindow?.postMessage(action, '*');
    }, []);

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
            provider,
            startSeconds: resumeAt ?? startSeconds,
            color: '3b82f6',
            skipIntro: settings.skipIntro,
            autoskip: settings.autoskip,
            defaultSub: settings.defaultSub || undefined,
        });
    }, [request, startSeconds, resumeAt, provider, settings]);

    // A new title/episode (or store.reload()) starts from a clean slate.
    useEffect(() => {
        setReady(false);
        setSlow(false);
        setMenu('none');
        setProvider(request?.provider);
        setResumeAt(null);
        setEpisodes([]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [request?.id, request?.type, request?.season, request?.episode, nonce]);

    // Episode list of the current season (for the drawer + prev/next).
    useEffect(() => {
        if (!request || request.type !== 'tv') {
            setEpisodes([]);
            return;
        }
        let cancelled = false;
        fetch(framexApiUrl(`tv/${request.id}/season/${season}`))
            .then((response) => response.json())
            .then((data) => {
                if (!cancelled && Array.isArray(data?.episodes)) setEpisodes(data.episodes);
            })
            .catch(() => {
                /* drawer falls back to numeric stepping */
            });
        return () => {
            cancelled = true;
        };
    }, [request, season]);

    // Extraction servers (the ones the API reports as available).
    useEffect(() => {
        if (!request) return;
        let cancelled = false;
        fetch(framexApiUrl('providers'))
            .then((response) => response.json())
            .then((data) => {
                if (cancelled) return;
                const list: FramexProvider[] = Array.isArray(data?.providers) ? data.providers : [];
                setProviders(list.filter((item) => (item.status || '').toLowerCase() === 'available'));
            })
            .catch(() => {
                /* server menu stays empty */
            });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [request?.id]);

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

    const goToEpisode = useCallback(
        (nextSeason: number, nextEpisode: number) => {
            sendCommand({ action: 'setEpisode', season: nextSeason, episode: nextEpisode });
            setSeason(nextSeason);
            setEpisode(nextEpisode);
            setMenu('none');
        },
        [sendCommand]
    );

    const stepEpisode = useCallback(
        (delta: number) => {
            if (!request || request.type !== 'tv') return;
            const list = episodes;
            const index = list.findIndex((item) => episodeNumber(item) === episode);
            if (index >= 0) {
                const target = list[index + delta];
                if (target) {
                    goToEpisode(season, episodeNumber(target));
                    return;
                }
            }
            const fallback = episode + delta;
            if (fallback >= 1) goToEpisode(season, fallback);
        },
        [request, episodes, episode, season, goToEpisode]
    );

    const chooseProvider = useCallback(
        (id: string) => {
            setProvider(id);
            sendCommand({ action: 'setProvider', provider: id });
            setMenu('none');
        },
        [sendCommand]
    );

    const updateSettings = useCallback(
        (patch: Partial<FramexSettings>) => {
            const next = { ...settings, ...patch };
            setSettings(next);
            writeSettings(next);
            // These are embed query parameters: reload the frame and resume at
            // the last known playhead so the viewer keeps their place.
            const resume = latestProgressRef.current?.time ?? 0;
            setResumeAt(resume > 5 ? resume : null);
            setReady(false);
            setSlow(false);
            setReloadCount((n) => n + 1);
        },
        [settings]
    );

    useEffect(() => {
        if (!request) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                if (menu !== 'none') setMenu('none');
                else closePlayer();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [request, closePlayer, menu]);

    if (!request) return null;

    const isTv = request.type === 'tv';
    const episodeLabel = isTv ? `S${season} · E${episode}` : '';
    const currentEpisode = episodes.find((item) => episodeNumber(item) === episode) ?? null;

    const closeMenu = () => setMenu('none');

    return (
        <div className="fixed inset-0 z-[100] bg-black flex flex-col">
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-neutral-950/95 border-b border-white/10">
                <div className="min-w-0 flex items-center gap-2">
                    <Tv className="h-4 w-4 text-primary shrink-0" />
                    <h3 className="text-white text-sm font-medium truncate">{request.title}</h3>
                    {episodeLabel && <span className="text-white/50 text-xs shrink-0">{episodeLabel}</span>}
                    {isTv && currentEpisode?.name && (
                        <span className="text-white/40 text-xs truncate hidden sm:inline">· {currentEpisode.name}</span>
                    )}
                    {provider && provider !== 'auto' && (
                        <span className="hidden md:inline text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-white/60 border border-white/10">
                            {providers.find((item) => item.id === provider)?.name || provider}
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                    {isTv && (
                        <>
                            <button
                                onClick={() => stepEpisode(-1)}
                                className="p-2 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                                title="Previous episode"
                                aria-label="Previous episode"
                            >
                                <ChevronLeft className="h-4 w-4" />
                            </button>
                            <button
                                onClick={() => stepEpisode(1)}
                                className="p-2 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                                title="Next episode"
                                aria-label="Next episode"
                            >
                                <ChevronRight className="h-4 w-4" />
                            </button>
                            <div className="relative">
                                <button
                                    onClick={() => setMenu(menu === 'episodes' ? 'none' : 'episodes')}
                                    className={`p-2 rounded-lg transition-colors ${menu === 'episodes' ? 'text-white bg-white/10' : 'text-white/70 hover:text-white hover:bg-white/10'}`}
                                    title="Episodes"
                                    aria-label="Episodes"
                                >
                                    <ListVideo className="h-4 w-4" />
                                </button>
                                {menu === 'episodes' && (
                                    <div className="absolute right-0 mt-1 w-72 max-h-80 overflow-y-auto rounded-xl bg-neutral-900/95 backdrop-blur-md border border-white/10 shadow-2xl py-1 z-[130]">
                                        <div className="px-3 py-1.5 text-[10px] uppercase tracking-wide text-white/40">
                                            Season {season} · {episodes.length} episodes
                                        </div>
                                        {episodes.map((item) => {
                                            const number = episodeNumber(item);
                                            const active = number === episode;
                                            return (
                                                <button
                                                    key={`${number}-${item.name || ''}`}
                                                    onClick={() => goToEpisode(season, number)}
                                                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${active ? 'bg-primary/20 text-white' : 'text-white/80 hover:bg-white/10'}`}
                                                >
                                                    <span className="min-w-0 truncate">
                                                        <span className="text-white/50 mr-1.5">E{number}</span>
                                                        {item.name || `Episode ${number}`}
                                                    </span>
                                                    {active && <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                                                </button>
                                            );
                                        })}
                                        {episodes.length === 0 && (
                                            <div className="px-3 py-2 text-xs text-white/50">No episode list for this season.</div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </>
                    )}

                    <div className="relative">
                        <button
                            onClick={() => setMenu(menu === 'providers' ? 'none' : 'providers')}
                            className={`p-2 rounded-lg transition-colors ${menu === 'providers' ? 'text-white bg-white/10' : 'text-white/70 hover:text-white hover:bg-white/10'}`}
                            title="Extraction server"
                            aria-label="Extraction server"
                        >
                            <Server className="h-4 w-4" />
                        </button>
                        {menu === 'providers' && (
                            <div className="absolute right-0 mt-1 w-60 max-h-80 overflow-y-auto rounded-xl bg-neutral-900/95 backdrop-blur-md border border-white/10 shadow-2xl py-1 z-[130]">
                                <div className="px-3 py-1.5 text-[10px] uppercase tracking-wide text-white/40">
                                    Servers ({providers.length} available)
                                </div>
                                <button
                                    onClick={() => chooseProvider('auto')}
                                    className={`w-full flex items-center justify-between px-3 py-2 text-left text-xs transition-colors ${!provider || provider === 'auto' ? 'bg-primary/20 text-white' : 'text-white/80 hover:bg-white/10'}`}
                                >
                                    <span>Auto (best available)</span>
                                    {(!provider || provider === 'auto') && <Check className="h-3.5 w-3.5 text-emerald-400" />}
                                </button>
                                {providers.map((item) => (
                                    <button
                                        key={item.id}
                                        onClick={() => chooseProvider(item.id)}
                                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${provider === item.id ? 'bg-primary/20 text-white' : 'text-white/80 hover:bg-white/10'}`}
                                        title={item.tagline || item.name}
                                    >
                                        <span className="min-w-0 truncate">{item.name}</span>
                                        {provider === item.id && <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                                    </button>
                                ))}
                                {providers.length === 0 && (
                                    <div className="px-3 py-2 text-xs text-white/50">No server list available.</div>
                                )}
                            </div>
                        )}
                    </div>

                    <div className="relative">
                        <button
                            onClick={() => setMenu(menu === 'settings' ? 'none' : 'settings')}
                            className={`p-2 rounded-lg transition-colors ${menu === 'settings' ? 'text-white bg-white/10' : 'text-white/70 hover:text-white hover:bg-white/10'}`}
                            title="Player settings"
                            aria-label="Player settings"
                        >
                            <Settings2 className="h-4 w-4" />
                        </button>
                        {menu === 'settings' && (
                            <div className="absolute right-0 mt-1 w-64 rounded-xl bg-neutral-900/95 backdrop-blur-md border border-white/10 shadow-2xl py-2 z-[130]">
                                <div className="px-3 py-1 text-[10px] uppercase tracking-wide text-white/40">Player settings</div>
                                <label className="flex items-center justify-between px-3 py-2 text-xs text-white/80 cursor-pointer">
                                    <span>Skip-intro button</span>
                                    <input
                                        type="checkbox"
                                        checked={settings.skipIntro}
                                        onChange={(event) => updateSettings({ skipIntro: event.target.checked })}
                                        className="accent-blue-500"
                                    />
                                </label>
                                <label className="flex items-center justify-between px-3 py-2 text-xs text-white/80 cursor-pointer">
                                    <span>Auto-skip intros</span>
                                    <input
                                        type="checkbox"
                                        checked={settings.autoskip}
                                        onChange={(event) => updateSettings({ autoskip: event.target.checked })}
                                        className="accent-blue-500"
                                    />
                                </label>
                                <label className="block px-3 py-2 text-xs text-white/80">
                                    Subtitle language
                                    <select
                                        value={settings.defaultSub}
                                        onChange={(event) => updateSettings({ defaultSub: event.target.value })}
                                        className="mt-1 w-full rounded-lg bg-white/10 border border-white/10 px-2 py-1.5 text-xs text-white"
                                    >
                                        {SUBTITLE_LANGUAGES.map((language) => (
                                            <option key={language.code} value={language.code} className="bg-neutral-900">
                                                {language.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <p className="px-3 pb-1 text-[10px] text-white/40">
                                    These are embed parameters — changing one reloads the player at your current position.
                                </p>
                            </div>
                        )}
                    </div>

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

            <div className="relative flex-1 bg-black" onClick={() => (menu !== 'none' ? closeMenu() : undefined)}>
                <iframe
                    ref={iframeRef}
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
