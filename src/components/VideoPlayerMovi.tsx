'use client';

import { X, Download, Maximize, Minimize, Captions, Loader2, AudioLines, Check, Volume2, VolumeX, Play, Pause, SkipBack, SkipForward, AlertTriangle, Repeat, HelpCircle, PictureInPicture2 } from 'lucide-react';
import { useUIStore } from '@/store/useUIStore';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MoviPlayer as MoviPlayerType, PlayerState, AudioTrack as MoviAudioTrack, SubtitleTrack } from 'movi-player/player';
import type { MediaTrack } from '@/lib/media-tracks';
import { prefersNativeEngine } from '@/lib/media-engine';
import { mediaBadges, parseMediaName } from '@/lib/media-meta';
import { getPrefs, prefsKeyFor, savePrefs, trackLabel } from '@/lib/playback-prefs';
import { recordWatch, removeWatchEntry } from '@/lib/user-library';
import type { DriveFile } from '@/types';

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

const SHORTCUTS: Array<[string, string]> = [
    ['Space / K', 'Play / pause'],
    ['← / →', 'Seek 10 seconds'],
    ['↑ / ↓', 'Volume'],
    ['F', 'Fullscreen'],
    ['M', 'Mute'],
    ['< / >', 'Playback speed'],
    ['A / B buttons', 'A-B loop'],
    ['P', 'Picture-in-picture (native engine)'],
    ['?', 'This help'],
    ['Esc', 'Close player'],
];

// movi-player (FFmpeg WASM, ~11 MB) is imported dynamically inside the player
// effect — only files that actually need that engine pay for it.

const HISTORY_WRITE_INTERVAL_MS = 4000;

// Emscripten's Asyncify runtime throws one of these when a rewind fails — in
// practice a `seek()` racing an in-flight range read. The WASM instance is
// unusable afterwards, so the only recovery is a fresh player or another engine.
function isEngineCrash(error: unknown): boolean {
    const message = typeof error === 'string'
        ? error
        : (error as { message?: string } | null)?.message ?? '';
    return /memory access out of bounds|table index is out of bounds|unreachable|Aborted\(|RuntimeError/i.test(message);
}

export default function VideoPlayerMovi() {
    const { videoPlayerOpen, setVideoPlayerOpen, currentMediaFile } = useUIStore();
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const subtitleOverlayRef = useRef<HTMLDivElement>(null);
    const playerRef = useRef<MoviPlayerType | null>(null);
    const seekBarRef = useRef<HTMLDivElement>(null);
    const activeAudioTrackIdRef = useRef<number | null>(null);
    const nativeVideoRef = useRef<HTMLVideoElement>(null);

    const [isFullscreen, setIsFullscreen] = useState(false);
    const [aspectRatio, setAspectRatio] = useState<'contain' | 'cover'>('contain');
    const [playerState, setPlayerState] = useState<PlayerState>('idle');
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [volume, setVolume] = useState(1);
    const [isMuted, setIsMuted] = useState(false);
    const [showControls, setShowControls] = useState(true);
    const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // Start on the engine that actually fits the file: native <video> when the
    // browser can decode the container, movi-player only when it cannot.
    const [useNativeFallback, setUseNativeFallback] = useState(() => prefersNativeEngine(currentMediaFile));
    // Bumped to rebuild the MOVI player after its WASM instance crashed.
    const [playerNonce, setPlayerNonce] = useState(0);
    const currentTimeRef = useRef(0);
    const seekingRef = useRef(false);
    const pendingSeekRef = useRef<number | null>(null);
    const nativeToMoviRef = useRef(false);
    const moviToNativeRef = useRef(false);
    const recoveryRef = useRef({ attempts: 0, resumeAt: 0, wasPlaying: false });
    // Continue Watching bookkeeping: duration is mirrored in a ref (the
    // timeUpdate handler is built once per player instance) and history writes
    // are throttled so a 1-per-frame timeupdate does not hammer localStorage.
    const durationRef = useRef(0);
    const lastHistoryWriteRef = useRef(0);
    const finishedRef = useRef(false);

    const recordDriveWatch = useCallback(
        (file: DriveFile, time: number, duration: number, finished = false) => {
            if (finished) {
                removeWatchEntry('drive', file.id);
                return;
            }
            recordWatch({
                kind: 'drive',
                id: file.id,
                title: file.name,
                mimeType: file.mimeType,
                poster: file.thumbnailLink,
                time,
                duration: Number.isFinite(duration) && duration > 0 ? duration : undefined,
            });
        },
        []
    );

    const [audioTracks, setAudioTracks] = useState<MoviAudioTrack[]>([]);
    const [activeAudioTrackId, setActiveAudioTrackId] = useState<number | null>(null);
    const [audioMenuOpen, setAudioMenuOpen] = useState(false);
    const [switchingAudioTrackId, setSwitchingAudioTrackId] = useState<number | null>(null);
    // A native <video> fallback can play some MKVs, but it cannot enumerate
    // their embedded streams. Keep a separately-probed list for that path.
    const [fallbackAudioTracks, setFallbackAudioTracks] = useState<MediaTrack[]>([]);
    const [fallbackActiveAudioOrdinal, setFallbackActiveAudioOrdinal] = useState(0);
    const [switchingFallbackAudioOrdinal, setSwitchingFallbackAudioOrdinal] = useState<number | null>(null);
    const [fallbackAudioProgress, setFallbackAudioProgress] = useState(0);
    const remuxedFallbackUrlRef = useRef<string | null>(null);

    const [subtitleTracks, setSubtitleTracks] = useState<SubtitleTrack[]>([]);
    const [activeSubtitleTrackId, setActiveSubtitleTrackId] = useState<number | null>(null);
    const [subMenuOpen, setSubMenuOpen] = useState(false);

    // Playback polish: speed, chapters, A-B loop, PiP, shortcut help.
    const [playbackRate, setPlaybackRate] = useState(1);
    const [rateMenuOpen, setRateMenuOpen] = useState(false);
    const [chapters, setChapters] = useState<Array<{ title: string; start: number; end: number }>>([]);
    const [loopA, setLoopA] = useState<number | null>(null);
    const [loopB, setLoopB] = useState<number | null>(null);
    const loopRef = useRef<{ a: number | null; b: number | null }>({ a: null, b: null });
    const [showHelp, setShowHelp] = useState(false);
    const [pipActive, setPipActive] = useState(false);
    const playbackRateRef = useRef(1);
    const prefsKey = useMemo(() => prefsKeyFor(currentMediaFile), [currentMediaFile]);
    const mediaBadgeList = useMemo(() => {
        if (!currentMediaFile) return [];
        const meta = parseMediaName(currentMediaFile.name);
        return meta.hasMediaInfo ? mediaBadges(meta, 3) : [];
    }, [currentMediaFile]);

    const scheduleHideControls = useCallback(() => {
        if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
        controlsTimerRef.current = setTimeout(() => {
            if (playerRef.current?.getState() === 'playing') {
                setShowControls(false);
            }
        }, 3000);
    }, []);

    const showControlsTemporarily = useCallback(() => {
        setShowControls(true);
        scheduleHideControls();
    }, [scheduleHideControls]);

    const applyPlaybackRate = useCallback(
        (rate: number) => {
            const clamped = Math.max(0.25, Math.min(3, Math.round(rate * 100) / 100));
            playbackRateRef.current = clamped;
            setPlaybackRate(clamped);
            setRateMenuOpen(false);
            try {
                playerRef.current?.setPlaybackRate(clamped);
            } catch {
                /* engine not ready yet */
            }
            const video = nativeVideoRef.current;
            if (video) {
                try {
                    video.playbackRate = clamped;
                } catch {
                    /* ignore */
                }
            }
            savePrefs(prefsKey, { rate: clamped });
        },
        [prefsKey]
    );

    const togglePip = useCallback(async () => {
        const video = nativeVideoRef.current;
        if (!video || typeof document === 'undefined' || !document.pictureInPictureEnabled) return;
        try {
            if (document.pictureInPictureElement) await document.exitPictureInPicture();
            else await video.requestPictureInPicture();
            setPipActive(Boolean(document.pictureInPictureElement));
        } catch (error) {
            console.warn('Picture-in-picture failed:', error);
        }
    }, []);

    const toggleLoopPoint = useCallback((which: 'a' | 'b') => {
        const next = { ...loopRef.current };
        next[which] = next[which] === null ? currentTimeRef.current : null;
        if (next.a !== null && next.b !== null && next.b <= next.a) {
            [next.a, next.b] = [next.b, next.a];
        }
        loopRef.current = next;
        setLoopA(next.a);
        setLoopB(next.b);
    }, []);

    // Fresh state per file: crash budget, resume position, seek queue.
    useEffect(() => {
        if (!videoPlayerOpen || !currentMediaFile) return;
        recoveryRef.current = { attempts: 0, resumeAt: 0, wasPlaying: false };
        seekingRef.current = false;
        pendingSeekRef.current = null;
        currentTimeRef.current = 0;
        nativeToMoviRef.current = false;
        moviToNativeRef.current = false;
        loopRef.current = { a: null, b: null };
        setLoopA(null);
        setLoopB(null);
        setChapters([]);
        setRateMenuOpen(false);
        setShowHelp(false);
        setPipActive(false);
    }, [videoPlayerOpen, currentMediaFile]);

    /**
     * A crashed FFmpeg-WASM instance cannot be reused. Rebuild the player and
     * resume where the viewer was; after repeated crashes on the same file hand
     * the media to the native <video> engine instead of failing outright.
     */
    const recoverFromEngineCrash = useCallback((error: unknown, origin: string) => {
        const player = playerRef.current;
        const at = player?.getCurrentTime?.() ?? currentTimeRef.current;
        const wasPlaying = player?.getState?.() === 'playing';
        const attempt = (recoveryRef.current.attempts += 1);
        recoveryRef.current.resumeAt = Number.isFinite(at) && at > 0 ? at : 0;
        recoveryRef.current.wasPlaying = wasPlaying;
        console.warn(`movi-player engine failure during ${origin} (attempt ${attempt}):`, error);

        if (attempt <= 2) {
            setPlayerState('loading');
            setPlayerNonce((nonce) => nonce + 1);
            return;
        }
        if (!moviToNativeRef.current) {
            moviToNativeRef.current = true;
            console.warn('movi-player failed repeatedly — switching to the native video element');
            setErrorMessage(null);
            setUseNativeFallback(true);
            return;
        }
        setErrorMessage('Playback engine crashed. Please reopen the video or download the file.');
    }, []);

    /**
     * One seek at a time. Rapid clicks / held arrow keys used to fire several
     * overlapping demuxer rewinds, which is exactly the race that corrupts the
     * WASM instance; bursts are coalesced to the latest target.
     */
    const performSeek = useCallback(async (target: number) => {
        if (!Number.isFinite(target)) return;
        if (seekingRef.current) {
            pendingSeekRef.current = target;
            return;
        }
        seekingRef.current = true;
        let next: number | null = target;
        try {
            while (next !== null) {
                const player = playerRef.current;
                if (!player) break;
                const duration = player.getDuration();
                const upper = Number.isFinite(duration) && duration > 1 ? duration - 1 : target;
                const clamped = Math.max(0, Math.min(next, upper));
                pendingSeekRef.current = null;
                try {
                    await player.seek(clamped);
                } catch (error) {
                    if (isEngineCrash(error)) {
                        recoverFromEngineCrash(error, 'seek');
                        break;
                    }
                    console.warn('seek failed:', error);
                }
                next = pendingSeekRef.current;
            }
        } finally {
            seekingRef.current = false;
            pendingSeekRef.current = null;
        }
    }, [recoverFromEngineCrash]);

    useEffect(() => {
        if (!videoPlayerOpen || !currentMediaFile || !canvasRef.current) return;
        if (useNativeFallback) return;

        const canvas = canvasRef.current;
        setErrorMessage(null);

        // movi-player bundles the whole FFmpeg-WASM runtime (~11 MB) in one
        // module. Loading it dynamically means native <video> files (MP4/WebM)
        // never download it, and an MKV open starts fetching it immediately —
        // or before the click, when a card is hovered (see lib/media-warm.ts).
        let disposed = false;
        let cleanup: (() => void) | null = null;

        void (async () => {
            const { MoviPlayer, Logger, LogLevel } = await import('movi-player/player');
            if (disposed) return;

            // TEMP DIAGNOSTIC: enable full movi-player / WASM libav logging so
            // the real reason for a demux failure surfaces in the console.
            // Append ?movi_debug=1 to the page URL.
            if (new URLSearchParams(window.location.search).get('movi_debug') === '1') {
                Logger.setLevel(LogLevel.TRACE);
            }

            const player = new MoviPlayer({
                source: {
                    type: 'url',
                    url: `/api/stream/${currentMediaFile.id}`,
                },
                canvas,
                // Larger buffer/cache than the 100 MB default: fewer range
                // round-trips and faster seeks on multi-GB files.
                cache: { type: 'lru', maxSizeMB: 256 },
            });
            playerRef.current = player;

            // Speed the viewer last used for this title.
            const initialPrefs = getPrefs(prefsKeyFor(currentMediaFile));
            if (initialPrefs.rate && initialPrefs.rate !== 1) {
                playbackRateRef.current = initialPrefs.rate;
                setPlaybackRate(initialPrefs.rate);
                try {
                    player.setPlaybackRate(initialPrefs.rate);
                } catch {
                    /* ignore */
                }
            }

            if (subtitleOverlayRef.current) {
                player.setSubtitleOverlay(subtitleOverlayRef.current);
            }

            // A crashed WASM instance can also reject one of the library's internal
            // promises instead of emitting `error`; catch that path too so it does
            // not surface as an uncaught error and playback recovers either way.
            const onUnhandledRejection = (event: PromiseRejectionEvent) => {
                if (playerRef.current !== player) return;
                if (!isEngineCrash(event.reason)) return;
                event.preventDefault();
                recoverFromEngineCrash(event.reason, 'unhandledrejection');
            };
            window.addEventListener('unhandledrejection', onUnhandledRejection);

            player.on('stateChange', (state) => {
                setPlayerState(state);
                if (state === 'playing') {
                    scheduleHideControls();
                } else {
                    setShowControls(true);
                }
            });

            finishedRef.current = false;
            lastHistoryWriteRef.current = 0;

            player.on('timeUpdate', (time) => {
                currentTimeRef.current = time;
                setCurrentTime(time);
                if (currentMediaFile && time > 0) {
                    localStorage.setItem(`vid_progress_${currentMediaFile.id}`, time.toString());
                    const now = Date.now();
                    if (now - lastHistoryWriteRef.current > HISTORY_WRITE_INTERVAL_MS) {
                        lastHistoryWriteRef.current = now;
                        recordDriveWatch(currentMediaFile, time, durationRef.current || player.getDuration());
                    }
                }
                // Sustained playback after a rebuild clears the crash budget so a
                // later hiccup gets the same recovery instead of giving up early.
                // A crash loop that never gets 20s past the resume point keeps the
                // budget spent and lands on the native fallback.
                if (recoveryRef.current.attempts > 0 && time > recoveryRef.current.resumeAt + 20) {
                    recoveryRef.current.attempts = 0;
                }
                // A-B loop: jump back to A once the playhead reaches B.
                const loop = loopRef.current;
                if (loop.a !== null && loop.b !== null && time >= loop.b) {
                    void performSeek(loop.a);
                }
            });

            // Chapters may only be known once container metadata has landed, so
            // read them opportunistically instead of once after load().
            let chaptersLoaded = false;
            const readChapters = () => {
                if (chaptersLoaded) return;
                try {
                    const list = player.getChapters?.();
                    if (Array.isArray(list) && list.length > 0) {
                        chaptersLoaded = true;
                        setChapters(
                            list.map((chapter) => ({
                                title: chapter.title || '',
                                start: chapter.start,
                                end: chapter.end,
                            }))
                        );
                    }
                } catch {
                    /* container carries no chapters */
                }
            };

            player.on('durationChange', (dur) => {
                durationRef.current = dur;
                setDuration(dur);
                readChapters();
            });

            player.on('tracksChange', () => {
                const audio = player.getAudioTracks();
                const subs = player.getSubtitleTracks();
                setAudioTracks(audio);
                setSubtitleTracks(subs);

                if (audio.length > 0 && activeAudioTrackIdRef.current === null) {
                    activeAudioTrackIdRef.current = audio[0].id;
                    setActiveAudioTrackId(audio[0].id);
                }
                readChapters();
            });

            player.on('error', (err) => {
                console.error('Player error:', err);
                if (isEngineCrash(err)) {
                    recoverFromEngineCrash(err, 'player-error');
                    return;
                }
                const msg = err?.message || '';
                if (msg.includes('Failed to open media') || msg.includes('corrupted') || msg.includes('unsupported')) {
                    return;
                }
                setErrorMessage(msg || 'Playback failed. Your browser may not support this video format.');
            });

            player.on('ended', () => {
                finishedRef.current = true;
                if (currentMediaFile) {
                    localStorage.removeItem(`vid_progress_${currentMediaFile.id}`);
                    recordDriveWatch(currentMediaFile, 0, 0, true);
                }
            });

            (async () => {
                try {
                    await player.load();
                    if (playerRef.current !== player) return;

                    const audio = player.getAudioTracks();
                    const subs = player.getSubtitleTracks();
                    setAudioTracks(audio);
                    setSubtitleTracks(subs);

                    // Container chapters → markers on the seek bar.
                    readChapters();

                    // Audio + subtitle choices remembered per title/series.
                    const prefs = getPrefs(prefsKeyFor(currentMediaFile));
                    if (audio.length > 0) {
                        const savedAudio = prefs.audio
                            ? audio.find((track) => trackLabel(track) === prefs.audio)
                            : undefined;
                        if (savedAudio && savedAudio.id !== audio[0].id) {
                            try {
                                player.selectAudioTrack(savedAudio.id);
                            } catch {
                                /* fall back to the default track */
                            }
                        }
                        const chosen = savedAudio ?? audio[0];
                        activeAudioTrackIdRef.current = chosen.id;
                        setActiveAudioTrackId(chosen.id);
                    }
                    if (prefs.subtitle === null) {
                        // Viewer explicitly chose "Off" for this title.
                        try {
                            await player.selectSubtitleTrack(null);
                        } catch {
                            /* ignore */
                        }
                    } else if (prefs.subtitle) {
                        const savedSub = subs.find((track) => trackLabel(track) === prefs.subtitle);
                        if (savedSub) {
                            try {
                                await player.selectSubtitleTrack(savedSub.id);
                                setActiveSubtitleTrackId(savedSub.id);
                            } catch {
                                /* ignore */
                            }
                        }
                    }

                    // Resume where the crashed instance left off, otherwise from the
                    // saved progress. Clamp to the real duration: a stale progress
                    // value past the end used to hand the demuxer an invalid offset.
                    const savedTime = localStorage.getItem(`vid_progress_${currentMediaFile.id}`);
                    const total = player.getDuration();
                    let resumeAt = recoveryRef.current.resumeAt || (savedTime ? parseFloat(savedTime) : 0);
                    if (!Number.isFinite(resumeAt) || resumeAt < 1) resumeAt = 0;
                    if (resumeAt > 0 && Number.isFinite(total) && total > 1 && resumeAt > total - 5) resumeAt = 0;
                    if (resumeAt > 0) {
                        await performSeek(resumeAt);
                    }

                    // After a crash rebuild, keep playing if the viewer was playing.
                    // Autoplay policy may refuse without a gesture — then the next
                    // click starts it and audio comes back as usual.
                    if (recoveryRef.current.attempts > 0 && recoveryRef.current.wasPlaying && playerRef.current === player) {
                        try {
                            await player.play();
                        } catch {
                            /* needs a user gesture */
                        }
                    }

                    // NOTE: We intentionally do NOT auto-play here. A programmatic
                    // play() runs outside a user gesture, so the browser blocks
                    // audio: the video rolls but the Web Audio AudioContext stays
                    // suspended and every decoded audio buffer is dropped → silent
                    // playback. Instead we stay paused in `ready` and let the user's
                    // click (handlePlayPause) start playback — that gesture resumes
                    // the AudioContext, so audio is present from the first frame for
                    // every file/codec.
                } catch (err: any) {
                    console.error('Player load failed:', err);
                    if (isEngineCrash(err)) {
                        recoverFromEngineCrash(err, 'load');
                        return;
                    }
                    const msg = err?.message || '';
                    if (msg.includes('Failed to open media') || msg.includes('corrupted') || msg.includes('unsupported')) {
                        console.warn('MoviPlayer failed, falling back to native video element');
                        moviToNativeRef.current = true;
                        try {
                            player.destroy();
                        } catch {
                            /* instance already dead */
                        }
                        playerRef.current = null;
                        setErrorMessage(null);
                        setUseNativeFallback(true);
                        return;
                    }
                    setErrorMessage(msg || 'Failed to load video. Please try again.');
                }
            })();

            cleanup = () => {
                window.removeEventListener('unhandledrejection', onUnhandledRejection);
                // Closing the player keeps the last position in Continue Watching.
                if (!finishedRef.current && currentMediaFile && currentTimeRef.current > 5) {
                    recordDriveWatch(currentMediaFile, currentTimeRef.current, durationRef.current);
                }
                try {
                    player.destroy();
                } catch (err) {
                    // Destroying a crashed WASM instance can throw; nothing to clean up.
                    console.warn('player.destroy failed:', err);
                }
                playerRef.current = null;
                activeAudioTrackIdRef.current = null;
                setPlayerState('idle');
                setCurrentTime(0);
                setDuration(0);
                setAudioTracks([]);
                setFallbackAudioTracks([]);
                setFallbackAudioProgress(0);
                setFallbackActiveAudioOrdinal(0);
                setSwitchingFallbackAudioOrdinal(null);
                setSubtitleTracks([]);
                setActiveAudioTrackId(null);
                setSwitchingAudioTrackId(null);
                setActiveSubtitleTrackId(null);
                setAudioMenuOpen(false);
                setSubMenuOpen(false);
                setErrorMessage(null);
            };

        })();

        return () => {
            disposed = true;
            cleanup?.();
        };
    }, [videoPlayerOpen, currentMediaFile, playerNonce, scheduleHideControls, useNativeFallback, performSeek, recoverFromEngineCrash, recordDriveWatch]);

    useEffect(() => {
        if (!videoPlayerOpen) {
            setAspectRatio('contain');
            setUseNativeFallback(false);
        }
    }, [videoPlayerOpen]);

    useEffect(() => {
        if (!useNativeFallback || !videoPlayerOpen || !currentMediaFile || !nativeVideoRef.current) return;

        const video = nativeVideoRef.current;
        setErrorMessage(null);
        setPlayerState('loading');

        finishedRef.current = false;
        lastHistoryWriteRef.current = 0;

        const onLoadedMetadata = () => {
            durationRef.current = video.duration;
            setDuration(video.duration);
            setPlayerState('ready');
            const nativePrefs = getPrefs(prefsKeyFor(currentMediaFile));
            if (nativePrefs.rate && nativePrefs.rate !== 1) {
                video.playbackRate = nativePrefs.rate;
                playbackRateRef.current = nativePrefs.rate;
                setPlaybackRate(nativePrefs.rate);
            }
            const savedTime = localStorage.getItem(`vid_progress_${currentMediaFile.id}`);
            if (savedTime) {
                const time = parseFloat(savedTime);
                if (time > 1 && time < video.duration - 5) {
                    video.currentTime = time;
                }
            }
            // Stay paused (`ready`) — same reasoning as the movi path: a
            // programmatic play() would autoplay without a user gesture and can
            // start muted. The user's click (handlePlayPause) starts playback
            // with sound.
        };

        const onTimeUpdate = () => {
            setCurrentTime(video.currentTime);
            localStorage.setItem(`vid_progress_${currentMediaFile.id}`, video.currentTime.toString());
            const now = Date.now();
            if (now - lastHistoryWriteRef.current > HISTORY_WRITE_INTERVAL_MS) {
                lastHistoryWriteRef.current = now;
                recordDriveWatch(currentMediaFile, video.currentTime, video.duration);
            }
            const loop = loopRef.current;
            if (loop.a !== null && loop.b !== null && video.currentTime >= loop.b) {
                video.currentTime = loop.a;
            }
        };

        const onPlay = () => { setPlayerState('playing'); scheduleHideControls(); };
        const onPause = () => { setPlayerState('paused'); setShowControls(true); };
        const onEnded = () => {
            finishedRef.current = true;
            setPlayerState('ended');
            localStorage.removeItem(`vid_progress_${currentMediaFile.id}`);
            recordDriveWatch(currentMediaFile, 0, 0, true);
        };
        const onError = () => {
            // The element rejected the file (e.g. HEVC inside an MP4). Hand it
            // to the MOVI engine once before showing an error.
            if (!nativeToMoviRef.current && !moviToNativeRef.current) {
                nativeToMoviRef.current = true;
                console.warn('Native <video> cannot decode this file, switching to movi-player');
                setErrorMessage(null);
                setPlayerState('idle');
                setUseNativeFallback(false);
                return;
            }
            setErrorMessage('This video format is not supported by your browser. Try downloading the file instead.');
            setPlayerState('error');
        };
        const onWaiting = () => setPlayerState('buffering');
        const onPlaying = () => setPlayerState('playing');

        video.addEventListener('loadedmetadata', onLoadedMetadata);
        video.addEventListener('timeupdate', onTimeUpdate);
        video.addEventListener('play', onPlay);
        video.addEventListener('pause', onPause);
        video.addEventListener('ended', onEnded);
        video.addEventListener('error', onError);
        video.addEventListener('waiting', onWaiting);
        video.addEventListener('playing', onPlaying);

        const probeController = new AbortController();
        void (async () => {
            try {
                const { isProbeableContainer, probeTracks } = await import('@/lib/media-tracks');
                if (!isProbeableContainer(currentMediaFile.name)) return;
                const { audio } = await probeTracks(
                    `/api/stream/${currentMediaFile.id}`,
                    probeController.signal,
                    currentMediaFile.name
                );
                if (!probeController.signal.aborted) setFallbackAudioTracks(audio);
            } catch (err) {
                if (!probeController.signal.aborted) console.error('Fallback audio-track probe failed:', err);
            }
        })();

        video.volume = volume;
        video.muted = isMuted;

        return () => {
            if (!finishedRef.current && video.currentTime > 5) {
                recordDriveWatch(currentMediaFile, video.currentTime, video.duration);
            }
            probeController.abort();
            video.removeEventListener('loadedmetadata', onLoadedMetadata);
            video.removeEventListener('timeupdate', onTimeUpdate);
            video.removeEventListener('play', onPlay);
            video.removeEventListener('pause', onPause);
            video.removeEventListener('ended', onEnded);
            video.removeEventListener('error', onError);
            video.removeEventListener('waiting', onWaiting);
            video.removeEventListener('playing', onPlaying);
            setFallbackAudioTracks([]);
            setFallbackAudioProgress(0);
            if (remuxedFallbackUrlRef.current) {
                URL.revokeObjectURL(remuxedFallbackUrlRef.current);
                remuxedFallbackUrlRef.current = null;
            }
        };
    }, [useNativeFallback, videoPlayerOpen, currentMediaFile, scheduleHideControls, recordDriveWatch]);

    useEffect(() => {
        const handleFullscreenChange = () => {
            setIsFullscreen(!!document.fullscreenElement);
        };
        document.addEventListener('fullscreenchange', handleFullscreenChange);
        return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
    }, []);

    useEffect(() => {
        if (!videoPlayerOpen) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            switch (e.key) {
                case 'Escape':
                    if (showHelp) setShowHelp(false);
                    else handleClose();
                    break;
                case '?':
                    e.preventDefault();
                    setShowHelp((open) => !open);
                    break;
                case '>':
                case '.':
                    e.preventDefault();
                    applyPlaybackRate(playbackRateRef.current + 0.25);
                    showControlsTemporarily();
                    break;
                case '<':
                case ',':
                    e.preventDefault();
                    applyPlaybackRate(playbackRateRef.current - 0.25);
                    showControlsTemporarily();
                    break;
                case 'p':
                    e.preventDefault();
                    if (useNativeFallback) void togglePip();
                    break;
                case ' ':
                case 'k':
                    e.preventDefault();
                    handlePlayPause();
                    break;
                case 'f':
                    e.preventDefault();
                    toggleFullscreen();
                    break;
                case 'm':
                    e.preventDefault();
                    toggleMute();
                    break;
                case 'ArrowLeft':
                    e.preventDefault();
                    if (useNativeFallback) {
                        const video = nativeVideoRef.current;
                        if (video) video.currentTime = Math.max(0, video.currentTime - 10);
                    } else {
                        const player = playerRef.current;
                        if (player) void performSeek(Math.max(0, player.getCurrentTime() - 10));
                    }
                    showControlsTemporarily();
                    break;
                case 'ArrowRight':
                    e.preventDefault();
                    if (useNativeFallback) {
                        const video = nativeVideoRef.current;
                        if (video) video.currentTime = Math.min(video.duration || 0, video.currentTime + 10);
                    } else {
                        const player = playerRef.current;
                        if (player) void performSeek(Math.min(player.getDuration(), player.getCurrentTime() + 10));
                    }
                    showControlsTemporarily();
                    break;
                case 'ArrowUp':
                    e.preventDefault();
                    setVolume(prev => {
                        const next = Math.min(1, prev + 0.1);
                        if (useNativeFallback) {
                            const video = nativeVideoRef.current;
                            if (video) video.volume = next;
                        } else {
                            playerRef.current?.setVolume(next);
                        }
                        return next;
                    });
                    showControlsTemporarily();
                    break;
                case 'ArrowDown':
                    e.preventDefault();
                    setVolume(prev => {
                        const next = Math.max(0, prev - 0.1);
                        if (useNativeFallback) {
                            const video = nativeVideoRef.current;
                            if (video) video.volume = next;
                        } else {
                            playerRef.current?.setVolume(next);
                        }
                        return next;
                    });
                    showControlsTemporarily();
                    break;
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [videoPlayerOpen, showControlsTemporarily, useNativeFallback, performSeek, applyPlaybackRate, togglePip, showHelp]);

    // Picture-in-picture state (the browser can exit PiP on its own).
    useEffect(() => {
        const video = nativeVideoRef.current;
        if (!video) return;
        const onEnter = () => setPipActive(true);
        const onLeave = () => setPipActive(false);
        video.addEventListener('enterpictureinpicture', onEnter);
        video.addEventListener('leavepictureinpicture', onLeave);
        return () => {
            video.removeEventListener('enterpictureinpicture', onEnter);
            video.removeEventListener('leavepictureinpicture', onLeave);
        };
    }, [useNativeFallback, videoPlayerOpen]);

    if (!videoPlayerOpen || !currentMediaFile) return null;

    const currentChapter = chapters.find((chapter) => currentTime >= chapter.start && currentTime < chapter.end) ?? null;

    const handleClose = () => {
        setVideoPlayerOpen(false);
    };

    const handlePlayPause = () => {
        if (useNativeFallback) {
            const video = nativeVideoRef.current;
            if (!video) return;
            if (video.paused) { video.play(); } else { video.pause(); }
            showControlsTemporarily();
            return;
        }
        const player = playerRef.current;
        if (!player) return;

        const state = player.getState();
        if (state === 'playing') {
            player.pause();
        } else if (state === 'paused' || state === 'ready') {
            player.play();
        }
        showControlsTemporarily();
    };

    const toggleFullscreen = () => {
        const container = containerRef.current;
        if (!container) return;

        if (!document.fullscreenElement) {
            container.requestFullscreen().catch(() => {});
        } else {
            document.exitFullscreen();
        }
    };

    const toggleMute = () => {
        if (useNativeFallback) {
            const video = nativeVideoRef.current;
            if (!video) return;
            video.muted = !video.muted;
            setIsMuted(video.muted);
            return;
        }
        const player = playerRef.current;
        if (!player) return;

        const newMuted = !player.getMuted();
        player.setMuted(newMuted);
        setIsMuted(newMuted);
    };

    const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = parseFloat(e.target.value);
        setVolume(val);
        if (useNativeFallback) {
            const video = nativeVideoRef.current;
            if (!video) return;
            video.volume = val;
            if (val > 0 && isMuted) { video.muted = false; setIsMuted(false); }
            return;
        }
        const player = playerRef.current;
        if (!player) return;
        player.setVolume(val);
        if (val > 0 && isMuted) {
            player.setMuted(false);
            setIsMuted(false);
        }
    };

    const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
        const bar = seekBarRef.current;
        if (!bar || !duration) return;

        const rect = bar.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));

        if (useNativeFallback) {
            const video = nativeVideoRef.current;
            if (!video) return;
            video.currentTime = ratio * duration;
        } else {
            const player = playerRef.current;
            if (!player) return;
            void performSeek(ratio * duration);
        }
        showControlsTemporarily();
    };

    const handleDownload = () => window.open(`/api/download/${currentMediaFile.id}`, '_blank');

    const selectAudioTrack = async (trackId: number) => {
        const player = playerRef.current;
        if (!player || switchingAudioTrackId !== null || trackId === activeAudioTrackIdRef.current) {
            setAudioMenuOpen(false);
            return;
        }

        // movi-player reconfigures its audio decoder asynchronously after
        // selectAudioTrack() returns.  Updating the checkmark at that point
        // made the UI claim a new track was playing while packets from the old
        // decoder/queue were still being rendered. Pause, switch, and seek
        // back to the current position so the new stream starts cleanly.
        const resumeAt = player.getCurrentTime();
        const wasPlaying = player.getState() === 'playing';
        setSwitchingAudioTrackId(trackId);
        setAudioMenuOpen(false);

        try {
            if (wasPlaying) player.pause();

            const success = player.selectAudioTrack(trackId);
            if (!success) {
                throw new Error('The selected audio track is no longer available.');
            }

            // The player exposes a synchronous selection API even though its
            // decoder setup is async. Yield once so that setup can replace the
            // decoder before seek() flushes and primes it with new-track data.
            await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
            await performSeek(resumeAt);
            if (wasPlaying) await player.play();

            activeAudioTrackIdRef.current = trackId;
            setActiveAudioTrackId(trackId);
            const picked = audioTracks.find((track) => track.id === trackId);
            if (picked) savePrefs(prefsKey, { audio: trackLabel(picked) });
        } catch (err) {
            console.error('Audio track switch failed:', err);
            setErrorMessage(err instanceof Error ? err.message : 'Could not switch the audio track.');
            if (wasPlaying && player.getState() !== 'playing') {
                void player.play();
            }
        } finally {
            setSwitchingAudioTrackId(null);
        }
    };

    const selectFallbackAudioTrack = async (ordinal: number) => {
        const video = nativeVideoRef.current;
        if (!video || !currentMediaFile || switchingFallbackAudioOrdinal !== null || ordinal === fallbackActiveAudioOrdinal) {
            setAudioMenuOpen(false);
            return;
        }

        // Native video can play this file but cannot switch its embedded MKV
        // streams. Remux the requested audio stream into a temporary MP4; the
        // video stream is copied, so compatible H.264 files are not re-encoded.
        const resumeAt = video.currentTime;
        const wasPlaying = !video.paused;
        setSwitchingFallbackAudioOrdinal(ordinal);
        setAudioMenuOpen(false);
        setFallbackAudioProgress(0);

        try {
            const { remuxWithAudioTrack } = await import('@/lib/audio-remux');
            const { url } = await remuxWithAudioTrack(`/api/stream/${currentMediaFile.id}`, ordinal, {
                // Weight fetch as the first 60% and convert as the last 40%, mirroring VideoPlayer.tsx.
                onFetchProgress: (r) => setFallbackAudioProgress(r * 0.6),
                onConvertProgress: (r) => setFallbackAudioProgress(0.6 + r * 0.4),
            });
            const staleUrl = remuxedFallbackUrlRef.current;
            remuxedFallbackUrlRef.current = url;
            if (staleUrl) URL.revokeObjectURL(staleUrl);

            await new Promise<void>((resolve, reject) => {
                const onLoaded = () => { cleanup(); resolve(); };
                const onError = () => { cleanup(); reject(new Error('Could not load the selected audio track.')); };
                const cleanup = () => {
                    video.removeEventListener('loadedmetadata', onLoaded);
                    video.removeEventListener('error', onError);
                };
                video.addEventListener('loadedmetadata', onLoaded, { once: true });
                video.addEventListener('error', onError, { once: true });
                video.src = url;
                video.load();
            });
            video.currentTime = resumeAt;
            if (wasPlaying) await video.play();
            setFallbackActiveAudioOrdinal(ordinal);
            setFallbackAudioProgress(1);
        } catch (err) {
            console.error('Fallback audio-track switch failed:', err);
            setErrorMessage(err instanceof Error ? err.message : 'Could not switch the audio track.');
            setFallbackAudioProgress(0);
        } finally {
            setSwitchingFallbackAudioOrdinal(null);
        }
    };

    const selectSubtitleTrack = (trackId: number | null) => {
        const player = playerRef.current;
        if (!player) return;

        player.selectSubtitleTrack(trackId);
        setActiveSubtitleTrackId(trackId);
        setSubMenuOpen(false);
        if (trackId === null) {
            savePrefs(prefsKey, { subtitle: null });
        } else {
            const picked = subtitleTracks.find((track) => track.id === trackId);
            if (picked) savePrefs(prefsKey, { subtitle: trackLabel(picked) });
        }
    };

    const formatTime = (seconds: number): string => {
        if (!isFinite(seconds)) return '0:00';
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = Math.floor(seconds % 60);
        if (h > 0) {
            return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
        }
        return `${m}:${s.toString().padStart(2, '0')}`;
    };

    const isPlaying = playerState === 'playing';
    const isBuffering = playerState === 'buffering' || playerState === 'loading';
    const progress = duration > 0 ? (currentTime / duration) * 100 : 0;

    return (
        <div
            ref={containerRef}
            className="fixed inset-0 z-[100] bg-black flex flex-col"
            onMouseMove={showControlsTemporarily}
        >
            <div
                className={`absolute top-0 left-0 right-0 z-[110] bg-gradient-to-b from-black/80 via-black/40 to-transparent p-4 transition-opacity duration-300 ${showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
            >
                <div className="flex items-center justify-between">
                    <div className="flex-1 min-w-0">
                        <h3 className="text-white text-lg font-medium truncate">{currentMediaFile.name}</h3>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-white/60 text-sm">
                            <span className="tabular-nums">
                                {formatTime(currentTime)} / {formatTime(duration)}
                            </span>
                            {mediaBadgeList.map((badge) => (
                                <span
                                    key={badge}
                                    className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-white/10 text-white/80 border border-white/10 whitespace-nowrap"
                                >
                                    {badge}
                                </span>
                            ))}
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-white/10 text-white/80 border border-white/10 whitespace-nowrap">
                                {useNativeFallback ? 'Native engine' : 'MOVI engine'}
                            </span>
                            {currentChapter && currentChapter.title && (
                                <span className="truncate max-w-[240px] text-white/70">· {currentChapter.title}</span>
                            )}
                            {playbackRate !== 1 && <span className="text-amber-300 tabular-nums">{playbackRate}x</span>}
                            {loopA !== null && loopB !== null && <span className="text-amber-300">A-B loop</span>}
                        </div>
                    </div>

                    <div className="flex items-center gap-2 ml-4">
                        <div className="relative">
                            <button
                                onClick={() => {
                                    setAudioMenuOpen(false);
                                    setSubMenuOpen(!subMenuOpen);
                                }}
                                className="p-2.5 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/10 text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)] relative"
                                title="Subtitles"
                            >
                                <Captions className="h-5 w-5" />
                                {activeSubtitleTrackId !== null && (
                                    <span className="absolute top-1 right-1 w-2 h-2 bg-emerald-500 rounded-full" />
                                )}
                            </button>

                            {subMenuOpen && (
                                <div className="absolute right-0 mt-2 w-64 max-h-[60vh] overflow-y-auto rounded-xl bg-neutral-900/95 backdrop-blur-md border border-white/10 shadow-2xl py-2 text-sm z-[120]">
                                    <div className="px-4 py-1.5 text-[11px] uppercase tracking-wide text-white/40">Subtitles</div>

                                    <button
                                        onClick={() => selectSubtitleTrack(null)}
                                        className="w-full flex items-center justify-between px-4 py-2 hover:bg-white/10 transition-colors text-left text-white"
                                    >
                                        <span>Off</span>
                                        {activeSubtitleTrackId === null && <Check className="h-4 w-4 text-emerald-400" />}
                                    </button>

                                    {subtitleTracks.map((track) => (
                                        <button
                                            key={track.id}
                                            onClick={() => selectSubtitleTrack(track.id)}
                                            className="w-full flex items-center justify-between px-4 py-2 hover:bg-white/10 transition-colors text-left text-white"
                                        >
                                            <span className="truncate pr-2">{track.language || track.codec || `Track ${track.id}`}</span>
                                            {activeSubtitleTrackId === track.id && <Check className="h-4 w-4 shrink-0 text-emerald-400" />}
                                        </button>
                                    ))}

                                    {subtitleTracks.length === 0 && (
                                        <div className="px-4 py-2 text-white/50 text-[12px]">No embedded subtitles.</div>
                                    )}
                                </div>
                            )}
                        </div>

                        <div className="relative">
                            <button
                                onClick={() => {
                                    setSubMenuOpen(false);
                                    setAudioMenuOpen(!audioMenuOpen);
                                }}
                                className="p-2.5 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/10 text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)] relative"
                                title="Audio tracks"
                            >
                                <AudioLines className="h-5 w-5" />
                                {(useNativeFallback ? fallbackAudioTracks.length : audioTracks.length) > 1 && (
                                    <span className="absolute -top-1 -right-1 bg-blue-500 text-white text-[10px] font-bold rounded-full w-5 h-5 flex items-center justify-center">
                                        {useNativeFallback ? fallbackAudioTracks.length : audioTracks.length}
                                    </span>
                                )}
                            </button>

                            {audioMenuOpen && (
                                <div className="absolute right-0 mt-2 w-64 max-h-[60vh] overflow-y-auto rounded-xl bg-neutral-900/95 backdrop-blur-md border border-white/10 shadow-2xl py-2 text-sm z-[120]">
                                    <div className="px-4 py-1.5 text-[11px] uppercase tracking-wide text-white/40">Audio</div>

                                    {!useNativeFallback && audioTracks.map((track) => {
                                        const label = track.language || `${track.codec} · ${track.channels}ch` || `Track ${track.id}`;
                                        const isSwitching = switchingAudioTrackId === track.id;
                                        return (
                                            <button
                                                key={track.id}
                                                onClick={() => selectAudioTrack(track.id)}
                                                disabled={switchingAudioTrackId !== null}
                                                className="w-full flex items-center justify-between px-4 py-2 hover:bg-white/10 disabled:opacity-60 disabled:cursor-wait transition-colors text-left text-white"
                                            >
                                                <span className="truncate pr-2">{label}</span>
                                                {isSwitching && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-300" />}
                                                {!isSwitching && activeAudioTrackId === track.id && <Check className="h-4 w-4 shrink-0 text-emerald-400" />}
                                            </button>
                                        );
                                    })}

                                    {useNativeFallback && fallbackAudioTracks.map((track) => {
                                        const isSwitching = switchingFallbackAudioOrdinal === track.ordinal;
                                        return (
                                            <button
                                                key={track.absoluteIndex}
                                                onClick={() => selectFallbackAudioTrack(track.ordinal)}
                                                disabled={switchingFallbackAudioOrdinal !== null}
                                                className="w-full flex items-center justify-between px-4 py-2 hover:bg-white/10 disabled:opacity-60 disabled:cursor-wait transition-colors text-left text-white"
                                            >
                                                <span className="truncate pr-2">{track.label}</span>
                                                {isSwitching && (
                                                    <>
                                                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-300" />
                                                        {fallbackAudioProgress > 0 && (
                                                            <span className="text-[10px] text-white/70 tabular-nums ml-2">
                                                                {Math.round(fallbackAudioProgress * 100)}%
                                                            </span>
                                                        )}
                                                    </>
                                                )}
                                                {!isSwitching && fallbackActiveAudioOrdinal === track.ordinal && <Check className="h-4 w-4 shrink-0 text-emerald-400" />}
                                            </button>
                                        );
                                    })}

                                    {(useNativeFallback ? fallbackAudioTracks.length : audioTracks.length) === 0 && (
                                        <div className="px-4 py-2 text-white/50 text-[12px]">No audio tracks detected.</div>
                                    )}

                                    {switchingFallbackAudioOrdinal !== null && fallbackAudioProgress > 0 && fallbackAudioProgress < 1 && (
                                        <div className="px-4 pt-2 text-[11px] text-white/50 tabular-nums">
                                            Remuxing audio… {Math.round(fallbackAudioProgress * 100)}%
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        <button onClick={handleDownload} className="p-2.5 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/10 text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)]" title="Download">
                            <Download className="h-5 w-5" />
                        </button>
                        <button
                            onClick={() => {
                                const player = playerRef.current;
                                const next = aspectRatio === 'contain' ? 'cover' : 'contain';
                                setAspectRatio(next);
                                player?.setFitMode(next);
                            }}
                            className="p-2.5 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/10 text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)]"
                            title="Toggle Aspect Ratio"
                        >
                            {aspectRatio === 'contain' ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
                        </button>
                        <button onClick={toggleFullscreen} className="p-2.5 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/10 text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)]" title="Fullscreen (F)">
                            {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
                        </button>
                        <button onClick={handleClose} className="p-2.5 bg-red-500/20 hover:bg-red-500/40 backdrop-blur-md border border-red-500/30 text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)]" title="Close (Esc)">
                            <X className="h-5 w-5" />
                        </button>
                    </div>
                </div>
            </div>

            <div className="flex-1 flex items-center justify-center relative bg-black">
                {useNativeFallback ? (
                    <video
                        ref={nativeVideoRef}
                        className="w-full h-full"
                        style={{ objectFit: aspectRatio === 'cover' ? 'cover' : 'contain' }}
                        onClick={handlePlayPause}
                        crossOrigin="anonymous"
                        playsInline
                        preload="auto"
                    >
                        <source src={`/api/stream/${currentMediaFile.id}`} />
                    </video>
                ) : (
                    <canvas
                        ref={canvasRef}
                        className="w-full h-full"
                        style={{ objectFit: aspectRatio === 'cover' ? 'cover' : 'contain' }}
                        onClick={handlePlayPause}
                    />
                )}

                <div
                    ref={subtitleOverlayRef}
                    className="absolute inset-0 pointer-events-none flex items-end justify-center pb-16"
                />

                {isBuffering && !errorMessage && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                        <Loader2 className="h-16 w-16 text-white animate-spin drop-shadow-[0_0_20px_rgba(255,255,255,0.8)]" />
                    </div>
                )}

                {errorMessage && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/80">
                        <div className="flex flex-col items-center gap-4 p-8 max-w-md text-center">
                            <AlertTriangle className="h-12 w-12 text-red-400" />
                            <p className="text-white text-lg font-medium">Playback Error</p>
                            <p className="text-white/60 text-sm">{errorMessage}</p>
                            <button
                                onClick={handleClose}
                                className="mt-2 px-6 py-2.5 bg-white/10 hover:bg-white/20 border border-white/20 text-white rounded-lg transition-all"
                            >
                                Close Player
                            </button>
                        </div>
                    </div>
                )}

                {!isPlaying && !isBuffering && !errorMessage && (
                    <button
                        onClick={handlePlayPause}
                        className="absolute inset-0 flex items-center justify-center bg-black/20 hover:bg-black/40 transition-all"
                    >
                        <div className="w-20 h-20 rounded-full bg-white/10 backdrop-blur-md border-2 border-white/30 flex items-center justify-center hover:scale-110 transition-transform">
                            <Play className="h-8 w-8 text-white ml-1" fill="white" />
                        </div>
                    </button>
                )}
            </div>

            <div
                className={`absolute bottom-0 left-0 right-0 z-[110] bg-gradient-to-t from-black/90 via-black/50 to-transparent px-4 pb-4 pt-8 transition-opacity duration-300 ${showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
            >
                <div
                    ref={seekBarRef}
                    className="relative w-full h-1.5 bg-white/20 rounded-full cursor-pointer mb-3 group hover:h-2.5 transition-all"
                    onClick={handleSeek}
                >
                    {loopA !== null && loopB !== null && duration > 0 && (
                        <div
                            className="absolute top-0 h-full bg-amber-400/70 rounded-full pointer-events-none"
                            style={{
                                left: `${(loopA / duration) * 100}%`,
                                width: `${Math.max(0.5, ((loopB - loopA) / duration) * 100)}%`,
                            }}
                        />
                    )}
                    <div
                        className="h-full bg-blue-500 rounded-full relative pointer-events-none"
                        style={{ width: `${progress}%` }}
                    >
                        <div className="absolute right-0 top-1/2 -translate-y-1/2 w-3.5 h-3.5 bg-white rounded-full shadow-lg opacity-0 group-hover:opacity-100 transition-opacity" />
                    </div>
                    {chapters.map((chapter, index) => (
                        <button
                            key={`${chapter.start}-${index}`}
                            onClick={(event) => {
                                event.stopPropagation();
                                if (useNativeFallback) {
                                    const video = nativeVideoRef.current;
                                    if (video) video.currentTime = chapter.start;
                                } else if (playerRef.current) {
                                    void performSeek(chapter.start);
                                }
                                showControlsTemporarily();
                            }}
                            className="absolute top-1/2 -translate-y-1/2 w-1.5 h-3 bg-white/70 hover:bg-white rounded-sm"
                            style={{ left: `${duration > 0 ? (chapter.start / duration) * 100 : 0}%` }}
                            title={chapter.title || `Chapter ${index + 1}`}
                            aria-label={`Chapter ${index + 1}: ${chapter.title || ''}`}
                        />
                    ))}
                </div>

                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <button onClick={handlePlayPause} className="text-white hover:text-white/80 transition-colors" title="Play/Pause (Space)">
                            {isPlaying ? <Pause className="h-6 w-6" fill="white" /> : <Play className="h-6 w-6" fill="white" />}
                        </button>

                        <button
                            onClick={() => { if (playerRef.current) void performSeek(Math.max(0, currentTime - 10)); showControlsTemporarily(); }}
                            className="text-white hover:text-white/80 transition-colors"
                            title="Back 10s"
                        >
                            <SkipBack className="h-5 w-5" />
                        </button>
                        <button
                            onClick={() => { if (playerRef.current) void performSeek(Math.min(duration, currentTime + 10)); showControlsTemporarily(); }}
                            className="text-white hover:text-white/80 transition-colors"
                            title="Forward 10s"
                        >
                            <SkipForward className="h-5 w-5" />
                        </button>

                        <div className="flex items-center gap-2 group/vol">
                            <button onClick={toggleMute} className="text-white hover:text-white/80 transition-colors" title="Mute (M)">
                                {isMuted || volume === 0 ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
                            </button>
                            <input
                                type="range"
                                min="0"
                                max="1"
                                step="0.05"
                                value={isMuted ? 0 : volume}
                                onChange={handleVolumeChange}
                                className="w-0 group-hover/vol:w-20 transition-all duration-200 accent-blue-500 cursor-pointer opacity-0 group-hover/vol:opacity-100"
                            />
                        </div>

                        <span className="text-white/80 text-sm tabular-nums ml-2">
                            {formatTime(currentTime)} / {formatTime(duration)}
                        </span>
                    </div>

                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => toggleLoopPoint('a')}
                            className={`px-2 py-1 rounded text-xs font-semibold border transition-colors ${loopA !== null
                                ? 'bg-amber-400/80 text-black border-amber-300'
                                : 'text-white/70 border-white/20 hover:text-white hover:border-white/40'}`}
                            title={loopA !== null ? 'Clear loop start' : 'Set A-B loop start'}
                        >
                            A
                        </button>
                        <button
                            onClick={() => toggleLoopPoint('b')}
                            className={`px-2 py-1 rounded text-xs font-semibold border transition-colors ${loopB !== null
                                ? 'bg-amber-400/80 text-black border-amber-300'
                                : 'text-white/70 border-white/20 hover:text-white hover:border-white/40'}`}
                            title={loopB !== null ? 'Clear loop end' : 'Set A-B loop end'}
                        >
                            B
                        </button>
                        {(loopA !== null || loopB !== null) && <Repeat className="h-4 w-4 text-amber-300" aria-hidden />}

                        <div className="relative">
                            <button
                                onClick={() => {
                                    setRateMenuOpen((open) => !open);
                                    setSubMenuOpen(false);
                                    setAudioMenuOpen(false);
                                }}
                                className="px-2 py-1 rounded text-xs font-semibold text-white/80 hover:text-white border border-white/20 hover:border-white/40 transition-colors tabular-nums"
                                title="Playback speed"
                            >
                                {playbackRate}x
                            </button>
                            {rateMenuOpen && (
                                <div className="absolute bottom-10 right-0 w-28 rounded-xl bg-neutral-900/95 backdrop-blur-md border border-white/10 shadow-2xl py-1 z-[130]">
                                    {PLAYBACK_RATES.map((rate) => (
                                        <button
                                            key={rate}
                                            onClick={() => applyPlaybackRate(rate)}
                                            className="w-full flex items-center justify-between px-3 py-1.5 text-white hover:bg-white/10 text-left text-xs"
                                        >
                                            {rate}x
                                            {Math.abs(playbackRate - rate) < 0.01 && <Check className="h-3.5 w-3.5 text-emerald-400" />}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>

                        {useNativeFallback && (
                            <button
                                onClick={() => void togglePip()}
                                className="text-white hover:text-white/80 transition-colors"
                                title="Picture-in-picture (P)"
                            >
                                <PictureInPicture2 className={`h-5 w-5 ${pipActive ? 'text-primary' : ''}`} />
                            </button>
                        )}

                        <button
                            onClick={() => setShowHelp(true)}
                            className="text-white hover:text-white/80 transition-colors"
                            title="Keyboard shortcuts (?)"
                        >
                            <HelpCircle className="h-5 w-5" />
                        </button>

                        <button onClick={toggleFullscreen} className="text-white hover:text-white/80 transition-colors" title="Fullscreen (F)">
                            {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
                        </button>
                    </div>
                </div>
            </div>

            {showHelp && (
                <div
                    className="absolute inset-0 z-[140] bg-black/70 backdrop-blur-sm flex items-center justify-center p-6"
                    onClick={() => setShowHelp(false)}
                >
                    <div
                        className="w-full max-w-md rounded-2xl bg-neutral-950/95 border border-white/10 p-5"
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-center justify-between mb-3">
                            <h3 className="text-white text-sm font-semibold">Keyboard shortcuts</h3>
                            <button onClick={() => setShowHelp(false)} className="text-white/70 hover:text-white" aria-label="Close shortcuts">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <ul className="grid gap-1.5 text-xs text-white/80">
                            {SHORTCUTS.map(([keys, label]) => (
                                <li key={label} className="flex items-center justify-between gap-4">
                                    <span className="text-white/60">{label}</span>
                                    <kbd className="px-1.5 py-0.5 rounded bg-white/10 border border-white/10 text-[11px]">{keys}</kbd>
                                </li>
                            ))}
                        </ul>
                    </div>
                </div>
            )}
        </div>
    );
}
