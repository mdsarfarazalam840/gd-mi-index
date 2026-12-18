'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    X,
    Play,
    Pause,
    Volume2,
    VolumeX,
    Maximize,
    Minimize,
    Loader2,
    Captions,
    AudioLines,
    Server,
    Check,
    SkipBack,
    SkipForward,
    RotateCcw,
    ListVideo,
} from 'lucide-react';
import { useFramexStore } from '@/store/useFramexStore';
import {
    type FramexStreamResponse,
    type FramexSource,
    type FramexSubtitle,
    type FramexProvider,
    type FramexSeason,
    type FramexEpisode,
    framexApiUrl,
    relayUrl,
    subtitleUrl,
    sourceReferer,
} from '@/lib/framex';

// ---------------------------------------------------------------------------
// frameX TV player — HLS + progressive playback, provider cascade, subtitle
// tracks, alternate audio, episode switching, resume.
// ---------------------------------------------------------------------------

interface HlsInstance {
    destroy: () => void;
    attachMedia: (el: HTMLMediaElement) => void;
    loadSource: (url: string) => void;
    on: (event: string, cb: (event: string, data: any) => void) => void;
    audioTracks: Array<{ id: number; name?: string; lang?: string; default?: boolean }>;
    audioTrack: number;
    subtitleTracks: Array<{ id: number; name?: string; lang?: string; details?: string }>;
    subtitleTrack: number;
    subtitleDisplay: boolean;
    currentLevel: number;
    levels: Array<{ height?: number; bitrate?: number }>;
    nextLevel: number;
}

const CONTROLS_IDLE_MS = 3200;

function formatTime(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
        : `${m}:${String(s).padStart(2, '0')}`;
}

/** Build the playable URL for a source, relaying when the edge needs headers. */
function resolveSourceUrl(source: FramexSource): string {
    const { referer, origin } = sourceReferer(source.server) ?? { referer: undefined, origin: undefined };

    let host = '';
    try {
        host = new URL(source.url).hostname;
    } catch {
        return source.url;
    }

    // Edges known to answer with permissive CORS + range support (worker
    // fronts and the API's own proxy) play direct — no relay hops, no cost.
    const directHosts = [
        'crap.hybrows.workers.dev',
        'frappe.hybrows.workers.dev',
        'framextv-downloads.hybrows.workers.dev',
        'api.framextv.cc',
        'api.framextv.xyz',
        'api.framextv.tech',
        'api.framextv.pro',
    ];
    if (directHosts.includes(host)) return source.url;

    // Signed CDN edges (hscow, films365 direct, themoviebox...) are safe to hit
    // directly only when the host itself issues CORS; otherwise relay.
    const corsFriendly = ['img1.hscow.com', 'themoviebox.uk'];
    if (corsFriendly.includes(host) && source.skipProxy !== false) return source.url;

    if (source.skipProxy === false) {
        return relayUrl(source.url, referer, origin);
    }

    // Default: try direct first when the source advertises skipProxy, else relay.
    return source.skipProxy ? source.url : relayUrl(source.url, referer, origin);
}

export default function FramexPlayer() {
    const { request, closePlayer, setProvider, setEpisode, reload, nonce } = useFramexStore();

    const containerRef = useRef<HTMLDivElement>(null);
    const videoRef = useRef<HTMLVideoElement>(null);
    const hlsRef = useRef<HlsInstance | null>(null);
    const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [stream, setStream] = useState<FramexStreamResponse | null>(null);
    const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
    const [loadError, setLoadError] = useState<string>('');
    const [sourceIndex, setSourceIndex] = useState(0);

    const [providers, setProviders] = useState<FramexProvider[]>([]);
    const [seasons, setSeasons] = useState<FramexSeason[]>([]);
    const [episodes, setEpisodes] = useState<FramexEpisode[]>([]);

    const [activeSub, setActiveSub] = useState<string | null>(null);
    const [subTrackId, setSubTrackId] = useState<number>(-1);
    const [audioTrackId, setAudioTrackId] = useState<number>(-1);
    const [hlsAudioTracks, setHlsAudioTracks] = useState<Array<{ id: number; label: string }>>([]);

    const [openMenu, setOpenMenu] = useState<'none' | 'subs' | 'audio' | 'server' | 'episodes'>('none');

    const [playing, setPlaying] = useState(false);
    const [buffering, setBuffering] = useState(true);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [volume, setVolume] = useState(1);
    const [muted, setMuted] = useState(false);
    const [controlsVisible, setControlsVisible] = useState(true);
    const [isFullscreen, setIsFullscreen] = useState(false);
    /** Shown when the browser refuses to autoplay with sound. */
    const [needsGesture, setNeedsGesture] = useState(false);
    /** Diagnostic: the video plays but the browser reports no audio output. */
    const [audioSilent, setAudioSilent] = useState(false);

    const progressKey = useMemo(() => {
        if (!request) return '';
        return request.type === 'tv'
            ? `framex_progress_${request.id}_s${request.season ?? 1}e${request.episode ?? 1}`
            : `framex_progress_${request.id}_movie`;
    }, [request]);

    // --- Provider list ------------------------------------------------------
    useEffect(() => {
        let cancelled = false;
        fetch(framexApiUrl('providers'))
            .then((r) => r.json())
            .then((data) => {
                if (cancelled) return;
                const list: FramexProvider[] = Array.isArray(data?.providers) ? data.providers : [];
                setProviders(list.filter((p) => (p.status || '').toLowerCase() === 'available'));
            })
            .catch(() => { /* provider menu simply stays empty */ });
        return () => {
            cancelled = true;
        };
    }, []);

    // --- Season + episode lists for series ---------------------------------
    useEffect(() => {
        if (!request || request.type !== 'tv') {
            setSeasons([]);
            setEpisodes([]);
            return;
        }
        let cancelled = false;

        fetch(framexApiUrl(`tv/${request.id}`))
            .then((r) => r.json())
            .then((data) => {
                if (cancelled) return;
                const list: FramexSeason[] = Array.isArray(data?.seasons) ? data.seasons : [];
                setSeasons(list.filter((s) => (s.season_number ?? 0) > 0));
            })
            .catch(() => { /* episode menu stays empty */ });

        return () => {
            cancelled = true;
        };
    }, [request?.id, request?.type]);

    useEffect(() => {
        if (!request || request.type !== 'tv') return;
        const season = request.season ?? 1;
        let cancelled = false;

        fetch(framexApiUrl(`tv/${request.id}/season/${season}`))
            .then((r) => r.json())
            .then((data) => {
                if (cancelled) return;
                const list: FramexEpisode[] = Array.isArray(data?.episodes) ? data.episodes : [];
                setEpisodes(list);
            })
            .catch(() => setEpisodes([]));

        return () => {
            cancelled = true;
        };
    }, [request?.id, request?.type, request?.season]);

    // --- Stream lookup ------------------------------------------------------
    useEffect(() => {
        if (!request) return;
        let cancelled = false;
        const controller = new AbortController();

        setLoadState('loading');
        setLoadError('');
        setStream(null);
        setSourceIndex(0);
        setActiveSub(null);
        setHlsAudioTracks([]);

        const params = new URLSearchParams({ id: request.id, type: request.type });
        if (request.type === 'tv') {
            params.set('season', String(request.season ?? 1));
            params.set('episode', String(request.episode ?? 1));
        }
        if (request.provider) params.set('provider', request.provider);

        fetch(framexApiUrl('stream', params.toString()), { signal: controller.signal })
            .then(async (response) => {
                const data: FramexStreamResponse = await response.json();
                if (cancelled) return;
                if (!data.success || !Array.isArray(data.sources) || data.sources.length === 0) {
                    setLoadState('error');
                    setLoadError(data.error || 'No playable source for this title.');
                    return;
                }
                setStream(data);
                setLoadState('ready');
                const preferred = data.subtitles?.find((s) => s.isDefault) || data.subtitles?.[0] || null;
                if (preferred) setActiveSub(preferred.url);
            })
            .catch((error) => {
                if (cancelled || controller.signal.aborted) return;
                setLoadState('error');
                setLoadError(error instanceof Error ? error.message : 'Stream lookup failed.');
            });

        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [request?.id, request?.type, request?.season, request?.episode, request?.provider, nonce]);

    const activeSource: FramexSource | null = stream?.sources?.[sourceIndex] ?? null;

    // --- Attach the source to the video element ----------------------------
    useEffect(() => {
        const video = videoRef.current;
        if (!video || !activeSource) return;

        let cancelled = false;
        setBuffering(true);
        setHlsAudioTracks([]);

        const url = resolveSourceUrl(activeSource);
        const isHls = (activeSource.type || '').toLowerCase() === 'hls' || url.includes('.m3u8');

        const teardownHls = () => {
            if (hlsRef.current) {
                try {
                    hlsRef.current.destroy();
                } catch { /* already gone */ }
                hlsRef.current = null;
            }
        };

        const attachNative = () => {
            video.src = url;
            video.load();
            // Progressive MP4 path also needs the muted-fallback treatment;
            // autoPlay on the element is left off so we own the decision.
            video.addEventListener(
                'loadedmetadata',
                () => {
                    if (!cancelled) kickoffPlayback();
                },
                { once: true }
            );
        };

        // Autoplay with sound is blocked unless the user has already interacted
        // with the origin. Try unmuted first; if the promise rejects, fall back
        // to muted playback and surface a one-tap "unmute" affordance — this is
        // the single most common cause of "video plays, no sound".
        const kickoffPlayback = () => {
            video.muted = false;
            const attempt = video.play();
            if (attempt && typeof attempt.catch === 'function') {
                attempt.catch(() => {
                    video.muted = true;
                    setMuted(true);
                    setNeedsGesture(true);
                    video.play().catch(() => { /* user will press play */ });
                });
            }
        };

        if (isHls) {
            import('hls.js')
                .then(({ default: Hls }) => {
                    if (cancelled) return;
                    teardownHls();

                    if (!Hls.isSupported()) {
                        // Safari / iOS path: the element plays HLS natively.
                        attachNative();
                        return;
                    }

                    const hls = new Hls({
                        enableWorker: true,
                        lowLatencyMode: false,
                        backBufferLength: 60,
                        maxBufferLength: 30,
                        manifestLoadingTimeOut: 20000,
                        manifestLoadingMaxRetry: 3,
                        // Some providers expose audio as a separate rendition
                        // group; without this the player binds video only and
                        // the picture is silent.
                        audioPreference: { audioCodec: 'mp4a' },
                    }) as unknown as HlsInstance;

                    hlsRef.current = hls;

                    hls.on('hlsManifestParsed', (_event: string, data: any) => {
                        const tracks = (hls.audioTracks || []).map((t, index) => ({
                            id: t.id ?? index,
                            label: t.name || t.lang || `Audio ${index + 1}`,
                        }));
                        setHlsAudioTracks(tracks);

                        if (tracks.length > 0) {
                            // Prefer the rendition the manifest marks DEFAULT, else
                            // the first, and force hls.js to actually bind it.
                            const preferredIndex = Math.max(
                                0,
                                (hls.audioTracks || []).findIndex((t) => t.default)
                            );
                            hls.audioTrack = preferredIndex;
                            setAudioTrackId(preferredIndex);
                            if (typeof data?.audioTracks !== 'undefined') {
                                // Newer hls.js: explicit track selection is honoured.
                                hls.audioTrack = preferredIndex;
                            }
                        }

                        // A manifest whose variants declare no audio and whose
                        // rendition list is empty means this stream is picture
                        // only — say so instead of leaving the user guessing.
                        const declaresAudio =
                            Array.isArray(data?.audioTracks) && data.audioTracks.length > 0;
                        if (tracks.length === 0 && !declaresAudio) {
                            setAudioSilent(true);
                        } else {
                            setAudioSilent(false);
                        }
                    });
                    hls.on('hlsError', (_event: string, data: any) => {
                        if (data?.fatal) {
                            setLoadError('This server stopped responding — pick another server.');
                            setLoadState('error');
                        }
                    });
                    hls.loadSource(url);
                    hls.attachMedia(video);

                    // Bind the media element, then start playback ourselves so we
                    // control the muted fallback rather than the browser's guess.
                    hls.on('hlsMediaAttached', () => {
                        kickoffPlayback();
                    });
                })
                .catch(() => {
                    if (!cancelled) attachNative();
                });
        } else {
            teardownHls();
            attachNative();
        }

        return () => {
            cancelled = true;
            teardownHls();
        };
    }, [activeSource]);

    // --- Resume position per title/episode ---------------------------------
    useEffect(() => {
        const video = videoRef.current;
        if (!video || !progressKey) return;

        const handleLoaded = () => {
            const saved = Number(localStorage.getItem(progressKey) || '0');
            if (saved > 5 && Number.isFinite(video.duration) && saved < video.duration - 15) {
                video.currentTime = saved;
            }
        };

        video.addEventListener('loadedmetadata', handleLoaded, { once: true });
        return () => video.removeEventListener('loadedmetadata', handleLoaded);
    }, [progressKey, activeSource]);

    // --- Media element event wiring ---------------------------------------
    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;

        const onPlay = () => setPlaying(true);
        const onPause = () => setPlaying(false);
        const onTime = () => {
            setCurrentTime(video.currentTime);
            if (progressKey && video.currentTime > 0) {
                localStorage.setItem(progressKey, String(video.currentTime));
            }
        };
        const onDuration = () => setDuration(video.duration || 0);
        const onWaiting = () => setBuffering(true);
        const onPlaying = () => {
            setBuffering(false);
            // Autoplay may have been coerced to muted by the browser; if the
            // element is playing, audible and unmuted, drop the prompt.
            if (!video.muted && video.volume > 0) setNeedsGesture(false);
        };
        const onEnded = () => {
            setPlaying(false);
            if (progressKey) localStorage.removeItem(progressKey);
        };

        // Fires when the browser attaches an audio track from the media
        // resource. Its absence on a playing element is the "silent video"
        // signature (AC-3/E-AC3 payloads Chrome decodes as nothing).
        const onLoadedMetadata = () => {
            const anyVideo = video as HTMLVideoElement & {
                webkitAudioDecodedByteCount?: number;
                mozHasAudio?: boolean;
                audioTracks?: { length: number };
            };
            const tracks = anyVideo.audioTracks;
            const hasTracks = tracks ? tracks.length > 0 : undefined;
            if (hasTracks === false) setAudioSilent(true);
            else if (hasTracks === true) setAudioSilent(false);
        };

        video.addEventListener('play', onPlay);
        video.addEventListener('pause', onPause);
        video.addEventListener('timeupdate', onTime);
        video.addEventListener('durationchange', onDuration);
        video.addEventListener('waiting', onWaiting);
        video.addEventListener('playing', onPlaying);
        video.addEventListener('canplay', onPlaying);
        video.addEventListener('ended', onEnded);
        video.addEventListener('loadedmetadata', onLoadedMetadata);

        return () => {
            video.removeEventListener('play', onPlay);
            video.removeEventListener('pause', onPause);
            video.removeEventListener('timeupdate', onTime);
            video.removeEventListener('durationchange', onDuration);
            video.removeEventListener('waiting', onWaiting);
            video.removeEventListener('playing', onPlaying);
            video.removeEventListener('canplay', onPlaying);
            video.removeEventListener('ended', onEnded);
            video.removeEventListener('loadedmetadata', onLoadedMetadata);
        };
    }, [progressKey]);

    // --- Fullscreen tracking ----------------------------------------------
    useEffect(() => {
        const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
        document.addEventListener('fullscreenchange', onChange);
        return () => document.removeEventListener('fullscreenchange', onChange);
    }, []);

    // --- Controls auto-hide ------------------------------------------------
    const bumpControls = useCallback(() => {
        setControlsVisible(true);
        if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
        hideTimerRef.current = setTimeout(() => {
            setControlsVisible(false);
            setOpenMenu('none');
        }, CONTROLS_IDLE_MS);
    }, []);

    useEffect(() => {
        bumpControls();
        return () => {
            if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
        };
    }, [bumpControls]);

    const togglePlay = useCallback(() => {
        const video = videoRef.current;
        if (!video) return;
        if (video.paused) void video.play().catch(() => { /* autoplay gate */ });
        else video.pause();
    }, []);

    const seekBy = useCallback((delta: number) => {
        const video = videoRef.current;
        if (!video) return;
        video.currentTime = Math.max(0, Math.min(video.duration || 0, video.currentTime + delta));
    }, []);

    const toggleMute = useCallback(() => {
        const video = videoRef.current;
        if (!video) return;
        video.muted = !video.muted;
        setMuted(video.muted);
        if (!video.muted) setNeedsGesture(false);
    }, []);

    const changeVolume = useCallback((value: number) => {
        const video = videoRef.current;
        if (!video) return;
        video.volume = value;
        video.muted = value === 0;
        setVolume(value);
        setMuted(value === 0);
    }, []);

    const toggleFullscreen = useCallback(() => {
        const container = containerRef.current;
        if (!container) return;
        if (!document.fullscreenElement) {
            void container.requestFullscreen().catch(() => { /* denied */ });
        } else {
            void document.exitFullscreen();
        }
    }, []);

    // --- Keyboard shortcuts ------------------------------------------------
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.target instanceof HTMLInputElement) return;
            switch (event.key) {
                case ' ':
                case 'k':
                    event.preventDefault();
                    togglePlay();
                    break;
                case 'ArrowLeft':
                    seekBy(-10);
                    break;
                case 'ArrowRight':
                    seekBy(10);
                    break;
                case 'ArrowUp':
                    changeVolume(Math.min(1, volume + 0.1));
                    break;
                case 'ArrowDown':
                    changeVolume(Math.max(0, volume - 0.1));
                    break;
                case 'm':
                    toggleMute();
                    break;
                case 'f':
                    toggleFullscreen();
                    break;
                case 'Escape':
                    if (!document.fullscreenElement) closePlayer();
                    break;
                default:
                    break;
            }
            bumpControls();
        };

        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [togglePlay, seekBy, changeVolume, toggleMute, toggleFullscreen, closePlayer, bumpControls, volume]);

    // --- Subtitle selection ------------------------------------------------
    const chooseSubtitle = (subtitle: FramexSubtitle | null) => {
        setOpenMenu('none');
        setActiveSub(subtitle ? subtitle.url : null);
        setSubTrackId(-1);
    };

    const chooseAudioTrack = (id: number) => {
        setOpenMenu('none');
        const hls = hlsRef.current;
        if (!hls) return;
        hls.audioTrack = id;
        setAudioTrackId(id);
    };

    const nextEpisode = () => {
        if (!request || request.type !== 'tv') return;
        const season = request.season ?? 1;
        const episode = request.episode ?? 1;
        const idx = episodes.findIndex((e) => (e.episode_number ?? e.number) === episode);
        if (idx >= 0 && idx < episodes.length - 1) {
            const next = episodes[idx + 1];
            setEpisode(season, next.episode_number ?? next.number ?? episode + 1);
            return;
        }
        const seasonIdx = seasons.findIndex((s) => s.season_number === season);
        if (seasonIdx >= 0 && seasonIdx < seasons.length - 1) {
            setEpisode(seasons[seasonIdx + 1].season_number, 1);
        }
    };

    const prevEpisode = () => {
        if (!request || request.type !== 'tv') return;
        const season = request.season ?? 1;
        const episode = request.episode ?? 1;
        const idx = episodes.findIndex((e) => (e.episode_number ?? e.number) === episode);
        if (idx > 0) {
            const prev = episodes[idx - 1];
            setEpisode(season, prev.episode_number ?? prev.number ?? episode - 1);
            return;
        }
        const seasonIdx = seasons.findIndex((s) => s.season_number === season);
        if (seasonIdx > 0) {
            setEpisode(seasons[seasonIdx - 1].season_number, 1);
        }
    };

    if (!request) return null;

    const title =
        request.type === 'tv'
            ? `${request.title} — S${request.season ?? 1}E${request.episode ?? 1}`
            : request.title;

    const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;

    const menuButton = 'w-full flex items-center justify-between gap-3 px-4 py-2 text-left text-sm hover:bg-white/10 transition-colors';
    const menuPanel = 'absolute right-0 top-full mt-2 w-72 max-h-[60vh] overflow-y-auto rounded-xl bg-neutral-950/95 backdrop-blur-xl border border-white/10 shadow-2xl py-2 z-[130]';
    const iconButton = 'p-2.5 rounded-full border border-white/10 bg-white/10 hover:bg-white/20 backdrop-blur-md transition-all duration-200 hover:scale-105';

    return (
        <div
            ref={containerRef}
            onMouseMove={bumpControls}
            onTouchStart={bumpControls}
            className="fixed inset-0 z-[120] bg-black text-white flex flex-col"
        >
            {/* Backdrop for dismissing menus */}
            {openMenu !== 'none' && (
                <div className="fixed inset-0 z-[125]" onClick={() => setOpenMenu('none')} />
            )}

            {/* Top bar */}
            <div
                className={`absolute top-0 left-0 right-0 z-[126] bg-gradient-to-b from-black/90 via-black/50 to-transparent px-4 sm:px-6 py-4 flex items-start justify-between gap-4 transition-opacity duration-300 ${controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
            >
                <div className="min-w-0">
                    <h2 className="text-base sm:text-lg font-semibold truncate drop-shadow">{title}</h2>
                    <p className="text-xs text-white/60 truncate">
                        {activeSource?.server || stream?.provider || 'auto cascade'}
                        {activeSource?.quality ? ` • ${activeSource.quality}` : ''}
                        {stream?.sources && stream.sources.length > 1 ? ` • ${sourceIndex + 1}/${stream.sources.length}` : ''}
                    </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                    {/* Servers */}
                    <div className="relative">
                        <button
                            onClick={() => setOpenMenu(openMenu === 'server' ? 'none' : 'server')}
                            className={iconButton}
                            title="Video server"
                        >
                            <Server className="h-5 w-5" />
                        </button>
                        {openMenu === 'server' && (
                            <div className={menuPanel}>
                                <div className="px-4 py-1.5 text-[11px] uppercase tracking-wide text-white/40">Mirrors</div>
                                {stream?.sources?.map((source, index) => (
                                    <button
                                        key={`${source.url}-${index}`}
                                        onClick={() => {
                                            setSourceIndex(index);
                                            setOpenMenu('none');
                                        }}
                                        className={menuButton}
                                    >
                                        <span className="truncate">
                                            {source.server || `Mirror ${index + 1}`}
                                            {source.quality ? ` · ${source.quality}` : ''}
                                        </span>
                                        {index === sourceIndex && <Check className="h-4 w-4 shrink-0 text-emerald-400" />}
                                    </button>
                                ))}

                                {providers.length > 0 && (
                                    <>
                                        <div className="mt-2 px-4 py-1.5 text-[11px] uppercase tracking-wide text-white/40">
                                            Providers
                                        </div>
                                        <button
                                            onClick={() => {
                                                setProvider(undefined);
                                                setOpenMenu('none');
                                            }}
                                            className={menuButton}
                                        >
                                            <span>Auto cascade</span>
                                            {!request.provider && <Check className="h-4 w-4 shrink-0 text-emerald-400" />}
                                        </button>
                                        {providers.map((provider) => (
                                            <button
                                                key={provider.id}
                                                onClick={() => {
                                                    setProvider(provider.id);
                                                    setOpenMenu('none');
                                                }}
                                                className={menuButton}
                                            >
                                                <span className="truncate">
                                                    {provider.name}
                                                    {provider.tagline ? ` · ${provider.tagline}` : ''}
                                                </span>
                                                {request.provider === provider.id && (
                                                    <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                                                )}
                                            </button>
                                        ))}
                                    </>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Subtitles */}
                    <div className="relative">
                        <button
                            onClick={() => setOpenMenu(openMenu === 'subs' ? 'none' : 'subs')}
                            className={`${iconButton} ${activeSub ? 'bg-emerald-500/30 border-emerald-400/40' : ''}`}
                            title="Subtitles"
                        >
                            <Captions className="h-5 w-5" />
                        </button>
                        {openMenu === 'subs' && (
                            <div className={menuPanel}>
                                <div className="px-4 py-1.5 text-[11px] uppercase tracking-wide text-white/40">Subtitles</div>
                                <button onClick={() => chooseSubtitle(null)} className={menuButton}>
                                    <span>Off</span>
                                    {!activeSub && <Check className="h-4 w-4 shrink-0 text-emerald-400" />}
                                </button>
                                {(stream?.subtitles || []).map((subtitle, index) => (
                                    <button
                                        key={`${subtitle.url}-${index}`}
                                        onClick={() => chooseSubtitle(subtitle)}
                                        className={menuButton}
                                    >
                                        <span className="truncate">{subtitle.label || subtitle.language || `Track ${index + 1}`}</span>
                                        {activeSub === subtitle.url && (
                                            <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                                        )}
                                    </button>
                                ))}
                                {(!stream?.subtitles || stream.subtitles.length === 0) && (
                                    <div className="px-4 py-2 text-xs text-white/50">No subtitle tracks for this source.</div>
                                )}
                                {subTrackId >= 0 && (
                                    <div className="px-4 pt-2 text-[11px] text-white/40">
                                        Embedded track selected from the stream.
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Audio */}
                    <div className="relative">
                        <button
                            onClick={() => setOpenMenu(openMenu === 'audio' ? 'none' : 'audio')}
                            className={iconButton}
                            title="Audio tracks"
                        >
                            <AudioLines className="h-5 w-5" />
                        </button>
                        {openMenu === 'audio' && (
                            <div className={menuPanel}>
                                <div className="px-4 py-1.5 text-[11px] uppercase tracking-wide text-white/40">Audio</div>
                                {hlsAudioTracks.length > 0 ? (
                                    hlsAudioTracks.map((track) => (
                                        <button
                                            key={track.id}
                                            onClick={() => chooseAudioTrack(track.id)}
                                            className={menuButton}
                                        >
                                            <span className="truncate">{track.label}</span>
                                            {audioTrackId === track.id && (
                                                <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                                            )}
                                        </button>
                                    ))
                                ) : (
                                    <div className="px-4 py-2 text-xs text-white/50">
                                        This stream exposes a single audio track.
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Episodes */}
                    {request.type === 'tv' && (
                        <div className="relative">
                            <button
                                onClick={() => setOpenMenu(openMenu === 'episodes' ? 'none' : 'episodes')}
                                className={iconButton}
                                title="Episodes"
                            >
                                <ListVideo className="h-5 w-5" />
                            </button>
                            {openMenu === 'episodes' && (
                                <div className={menuPanel}>
                                    {seasons.map((season) => (
                                        <div key={season.season_number}>
                                            <button
                                                onClick={() => setEpisode(season.season_number, 1)}
                                                className="w-full px-4 py-2 text-left text-[11px] uppercase tracking-wide text-white/50 hover:text-white"
                                            >
                                                {season.name}
                                            </button>
                                            {seasons.length > 0 &&
                                                season.season_number === (request.season ?? 1) &&
                                                episodes.map((episode) => (
                                                    <button
                                                        key={episode.id ?? episode.episode_number}
                                                        onClick={() => {
                                                            setEpisode(
                                                                season.season_number,
                                                                episode.episode_number ?? episode.number ?? 1
                                                            );
                                                            setOpenMenu('none');
                                                        }}
                                                        className={menuButton}
                                                    >
                                                        <span className="truncate">
                                                            E{episode.episode_number ?? episode.number} · {episode.name}
                                                        </span>
                                                        {(episode.episode_number ?? episode.number) === (request.episode ?? 1) && (
                                                            <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                                                        )}
                                                    </button>
                                                ))}
                                        </div>
                                    ))}
                                    {seasons.length === 0 && (
                                        <div className="px-4 py-2 text-xs text-white/50">Episode list unavailable.</div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    <button onClick={closePlayer} className={iconButton} title="Close (Esc)">
                        <X className="h-5 w-5" />
                    </button>
                </div>
            </div>

            {/* Video surface */}
            <div className="flex-1 relative flex items-center justify-center bg-black" onClick={togglePlay}>
                <video
                    ref={videoRef}
                    className="w-full h-full bg-black"
                    playsInline
                    crossOrigin="anonymous"
                    poster={request.backdrop || request.poster}
                    onClick={(event) => event.stopPropagation()}
                >
                    {activeSub && (
                        <track
                            key={activeSub}
                            kind="subtitles"
                            src={subtitleUrl(activeSub)}
                            srcLang="und"
                            label="Selected"
                            default
                        />
                    )}
                </video>

                {buffering && loadState === 'ready' && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                        <Loader2 className="h-12 w-12 animate-spin text-white/80" />
                    </div>
                )}

                {/* Autoplay was blocked with sound — one tap to restore audio. */}
                {needsGesture && loadState === 'ready' && (
                    <button
                        onClick={(event) => {
                            event.stopPropagation();
                            const video = videoRef.current;
                            if (!video) return;
                            video.muted = false;
                            setMuted(false);
                            setNeedsGesture(false);
                            void video.play().catch(() => { /* still blocked */ });
                        }}
                        className="absolute top-20 left-1/2 -translate-x-1/2 z-[127] flex items-center gap-2 px-5 py-2.5 rounded-full bg-white text-black font-medium text-sm shadow-lg hover:scale-105 transition-transform"
                    >
                        <Volume2 className="h-4 w-4" /> Tap to enable sound
                    </button>
                )}

                {/* The stream genuinely carries no audio track. */}
                {audioSilent && loadState === 'ready' && (
                    <div className="absolute bottom-28 left-1/2 -translate-x-1/2 z-[127] flex items-center gap-2 px-4 py-2 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 text-xs backdrop-blur-md">
                        <VolumeX className="h-3.5 w-3.5" />
                        This server is video-only — switch to another server
                    </div>
                )}

                {loadState === 'loading' && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70">
                        <Loader2 className="h-10 w-10 animate-spin text-white/80" />
                        <p className="text-sm text-white/70">Finding a working server…</p>
                    </div>
                )}

                {loadState === 'error' && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/85 px-6 text-center">
                        <p className="text-sm text-white/70 max-w-md">{loadError}</p>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => {
                                    setProvider(undefined);
                                    reload();
                                }}
                                className="flex items-center gap-2 px-4 py-2 rounded-full bg-white/10 border border-white/15 hover:bg-white/20 text-sm"
                            >
                                <RotateCcw className="h-4 w-4" /> Retry with auto cascade
                            </button>
                            <button
                                onClick={closePlayer}
                                className="px-4 py-2 rounded-full bg-red-500/20 border border-red-500/30 hover:bg-red-500/40 text-sm"
                            >
                                Close
                            </button>
                        </div>
                    </div>
                )}
            </div>

            {/* Bottom controls */}
            <div
                className={`absolute bottom-0 left-0 right-0 z-[126] bg-gradient-to-t from-black/95 via-black/60 to-transparent px-4 sm:px-6 pb-4 pt-10 transition-opacity duration-300 ${controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                onClick={(event) => event.stopPropagation()}
            >
                {/* Seek */}
                <div className="flex items-center gap-3">
                    <span className="text-xs tabular-nums text-white/70 w-12 text-right">{formatTime(currentTime)}</span>
                    <input
                        type="range"
                        min={0}
                        max={duration || 0}
                        step={0.1}
                        value={currentTime}
                        onChange={(event) => {
                            const next = Number(event.target.value);
                            setCurrentTime(next);
                            if (videoRef.current) videoRef.current.currentTime = next;
                        }}
                        className="flex-1 h-1.5 appearance-none rounded-full cursor-pointer"
                        style={{
                            background: `linear-gradient(to right, #34d399 ${progressPercent}%, rgba(255,255,255,0.2) ${progressPercent}%)`,
                        }}
                        aria-label="Seek"
                    />
                    <span className="text-xs tabular-nums text-white/70 w-12">{formatTime(duration)}</span>
                </div>

                {/* Buttons */}
                <div className="mt-2 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <button onClick={togglePlay} className={iconButton} title="Play / pause (space)">
                            {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
                        </button>
                        <button onClick={() => seekBy(-10)} className={iconButton} title="Back 10s">
                            <SkipBack className="h-5 w-5" />
                        </button>
                        <button onClick={() => seekBy(10)} className={iconButton} title="Forward 10s">
                            <SkipForward className="h-5 w-5" />
                        </button>

                        {request.type === 'tv' && (
                            <>
                                <button onClick={prevEpisode} className={iconButton} title="Previous episode">
                                    <span className="text-xs font-semibold px-0.5">EP−</span>
                                </button>
                                <button onClick={nextEpisode} className={iconButton} title="Next episode">
                                    <span className="text-xs font-semibold px-0.5">EP+</span>
                                </button>
                            </>
                        )}

                        <div className="hidden sm:flex items-center gap-2 ml-2">
                            <button onClick={toggleMute} className={iconButton} title="Mute (m)">
                                {muted || volume === 0 ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
                            </button>
                            <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.05}
                                value={muted ? 0 : volume}
                                onChange={(event) => changeVolume(Number(event.target.value))}
                                className="w-24 h-1.5 appearance-none rounded-full bg-white/20 cursor-pointer"
                                aria-label="Volume"
                            />
                        </div>
                    </div>

                    <div className="flex items-center gap-2">
                        <button onClick={toggleFullscreen} className={iconButton} title="Fullscreen (f)">
                            {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
                        </button>
                    </div>
                </div>
            </div>

            <style jsx global>{`
                input[type='range']::-webkit-slider-thumb {
                    -webkit-appearance: none;
                    appearance: none;
                    height: 14px;
                    width: 14px;
                    border-radius: 9999px;
                    background: #fff;
                    border: 2px solid #34d399;
                    box-shadow: 0 0 8px rgba(52, 211, 153, 0.6);
                    cursor: pointer;
                }
                input[type='range']::-moz-range-thumb {
                    height: 14px;
                    width: 14px;
                    border-radius: 9999px;
                    background: #fff;
                    border: 2px solid #34d399;
                    cursor: pointer;
                }
                video::cue {
                    background: rgba(0, 0, 0, 0.65);
                    font-size: 1.05em;
                    line-height: 1.35;
                }
            `}</style>
        </div>
    );
}