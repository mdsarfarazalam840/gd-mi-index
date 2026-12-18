'use client';

import { X, Download, Maximize, Minimize, Captions, Loader2, AudioLines, Check } from 'lucide-react';
import { useUIStore } from '@/store/useUIStore';
import { useEffect, useRef, useState } from 'react';
import type { MediaTrack } from '@/lib/media-tracks';
import videojs from 'video.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- nested dist file ships without type declarations
// @ts-expect-error
import Player from 'video.js/dist/video-js';
import '@/app/video-js.css';

export default function VideoPlayer() {
    const { videoPlayerOpen, setVideoPlayerOpen, currentMediaFile } = useUIStore();
    const videoRef = useRef<HTMLDivElement>(null);
    const playerRef = useRef<typeof Player | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);

    const [isFullscreen, setIsFullscreen] = useState(false);
    const [aspectRatio, setAspectRatio] = useState<'contain' | 'cover'>('contain');

    // Phase 7a/7b — on-demand client-side subtitle extraction (ffmpeg.wasm) +
    // faithful ASS/SSA rendering via libass-wasm (SubtitlesOctopus).
    const [subState, setSubState] = useState<'idle' | 'working' | 'done' | 'error'>('idle');
    const [subProgress, setSubProgress] = useState(0);
    const octopusRef = useRef<any>(null);
    const vttUrlRef = useRef<string | null>(null);
    const vttTrackRef = useRef<any>(null);
    const fontUrlsRef = useRef<string[]>([]);
    const subAbortRef = useRef<AbortController | null>(null);

    // Phase 7c — track enumeration (web-demuxer) + selectable audio/subtitle tracks.
    // `subTracks` is discovered lazily by probing the container; `audioTracks`
    // is likewise discovered by probing (browsers don't reliably expose the
    // container's AudioTrackList for progressive MKV/MP4). Selecting a non-first
    // audio track triggers an on-demand ffmpeg.wasm remux (see audio-remux.ts).
    const [subTracks, setSubTracks] = useState<MediaTrack[] | null>(null);
    const [probeState, setProbeState] = useState<'idle' | 'probing' | 'ready' | 'error'>('idle');
    const [activeSubOrdinal, setActiveSubOrdinal] = useState<number | null>(null);
    const [audioTracks, setAudioTracks] = useState<MediaTrack[]>([]);
    const [activeAudioOrdinal, setActiveAudioOrdinal] = useState<number>(0);
    const [audioState, setAudioState] = useState<'idle' | 'working' | 'error'>('idle');
    const [audioProgress, setAudioProgress] = useState(0);
    const [openMenu, setOpenMenu] = useState<'none' | 'subs' | 'audio'>('none');
    const probeAbortRef = useRef<AbortController | null>(null);
    const audioAbortRef = useRef<AbortController | null>(null);
    // Blob URL of the currently-swapped-in remuxed source (revoke on change/teardown).
    const remuxUrlRef = useRef<string | null>(null);

    // Tear down any active subtitle rendering + free all generated object URLs.
    const teardownSubtitles = () => {
        subAbortRef.current?.abort();
        subAbortRef.current = null;
        if (octopusRef.current) {
            try { octopusRef.current.dispose(); } catch { /* noop */ }
            octopusRef.current = null;
        }
        // Remove the native VTT fallback track if one was attached.
        if (vttTrackRef.current) {
            try { (playerRef.current as any)?.removeRemoteTextTrack(vttTrackRef.current); } catch { /* noop */ }
            vttTrackRef.current = null;
        }
        if (vttUrlRef.current) {
            URL.revokeObjectURL(vttUrlRef.current);
            vttUrlRef.current = null;
        }
        for (const url of fontUrlsRef.current) URL.revokeObjectURL(url);
        fontUrlsRef.current = [];
    };

    // Initialize player
    useEffect(() => {
        if (!videoPlayerOpen || !currentMediaFile || !videoRef.current) return;

        const playerElement = document.createElement('video-js');
        playerElement.classList.add('vjs-big-play-centered');
        videoRef.current.appendChild(playerElement);

        const player = playerRef.current = videojs(playerElement, {
            autoplay: true,
            controls: true,
            responsive: true,
            fluid: true,
            crossOrigin: 'anonymous',
            playbackRates: [0.5, 1, 1.25, 1.5, 2],
            userActions: {
                hotkeys: true
            },
            sources: [{
                src: `/api/stream/${currentMediaFile.id}`,
                type: 'video/mp4'
            }]
        }, () => {
            console.log('Video.js player ready');

            // Resume position
            const savedTime = localStorage.getItem(`vid_progress_${currentMediaFile.id}`);
            if (savedTime) {
                const time = parseFloat(savedTime);
                if (time > 1) {
                    player.currentTime(time);
                }
            }
        });

        player.on('timeupdate', () => {
            if (currentMediaFile) {
                const time = player.currentTime();
                if (time !== undefined) {
                    localStorage.setItem(`vid_progress_${currentMediaFile.id}`, time.toString());
                }
            }
        });

        player.on('ended', () => {
            if (currentMediaFile) {
                localStorage.removeItem(`vid_progress_${currentMediaFile.id}`);
            }
        });

        return () => {
            // Reset subtitle rendering + free any generated URLs for the previous
            // file (new file gets a fresh extraction on demand). Do this before
            // disposing the player so track/URL cleanup still has a live player.
            teardownSubtitles();
            if (player) {
                player.dispose();
                playerRef.current = null;
            }
            // Reset 7c track state + abort any in-flight probe/remux.
            probeAbortRef.current?.abort();
            probeAbortRef.current = null;
            audioAbortRef.current?.abort();
            audioAbortRef.current = null;
            if (remuxUrlRef.current) {
                URL.revokeObjectURL(remuxUrlRef.current);
                remuxUrlRef.current = null;
            }
            setSubState('idle');
            setSubProgress(0);
            setSubTracks(null);
            setProbeState('idle');
            setActiveSubOrdinal(null);
            setAudioTracks([]);
            setActiveAudioOrdinal(0);
            setAudioState('idle');
            setAudioProgress(0);
            setOpenMenu('none');
        };
    }, [videoPlayerOpen, currentMediaFile]);

    // Cleanup on close
    useEffect(() => {
        if (!videoPlayerOpen) {
            setAspectRatio('contain');
        }
    }, [videoPlayerOpen]);

    if (!videoPlayerOpen || !currentMediaFile) return null;

    const handleClose = () => {
        setVideoPlayerOpen(false);
    };

    const toggleFullscreen = () => {
        const container = containerRef.current;
        if (!container) return;

        if (!document.fullscreenElement) {
            container.requestFullscreen().catch(err => console.error(err));
            setIsFullscreen(true);
        } else {
            document.exitFullscreen();
            setIsFullscreen(false);
        }
    };

    const handleDownload = () => window.open(`/api/download/${currentMediaFile.id}`, '_blank');

    // Attach the plain-VTT rendition as a native text track. Used as the
    // fallback when libass-wasm can't initialise (e.g. no worker/WASM support).
    const attachVttFallback = (url: string, label: string) => {
        vttUrlRef.current = url;
        const player = playerRef.current;
        if (!player) return;
        const track = player.addRemoteTextTrack(
            { kind: 'subtitles', src: url, srclang: 'und', label, default: true },
            false
        );
        vttTrackRef.current = track;
        const el = (track as any)?.track;
        if (el) el.mode = 'showing';
    };

    // Phase 7a/7b/7c — lazy-load ffmpeg.wasm, extract the chosen embedded
    // subtitle stream (ASS + fonts + VTT fallback), then render it faithfully
    // with libass-wasm; fall back to a native VTT track if libass can't load.
    const handleExtractSubtitles = async (trackIndex = 0) => {
        if (!currentMediaFile || subState === 'working') return;

        // Re-running replaces any previous track.
        teardownSubtitles();
        const controller = new AbortController();
        subAbortRef.current = controller;
        setActiveSubOrdinal(trackIndex);
        setSubState('working');
        setSubProgress(0);

        try {
            const { extractSubtitleTrack } = await import('@/lib/subtitle-extractor');
            const { assContent, vttUrl, fontUrls, label } = await extractSubtitleTrack(
                `/api/stream/${currentMediaFile.id}`,
                currentMediaFile.name,
                {
                    trackIndex,
                    signal: controller.signal,
                    // Weight fetch as the first 70% and convert as the last 30%.
                    onFetchProgress: (r) => setSubProgress(r * 0.7),
                    onConvertProgress: (r) => setSubProgress(0.7 + r * 0.3),
                }
            );

            if (controller.signal.aborted) {
                URL.revokeObjectURL(vttUrl);
                for (const u of fontUrls) URL.revokeObjectURL(u);
                return;
            }

            vttUrlRef.current = vttUrl;
            fontUrlsRef.current = fontUrls;
            setSubProgress(1);

            // Find the underlying <video> element video.js renders into.
            const videoEl = videoRef.current?.querySelector('video') as HTMLVideoElement | null;

            let settled = false;
            const fallback = () => {
                if (settled) return;
                settled = true;
                if (octopusRef.current) {
                    try { octopusRef.current.dispose(); } catch { /* noop */ }
                    octopusRef.current = null;
                }
                attachVttFallback(vttUrl, label);
                setSubState('done');
            };

            if (!videoEl) {
                fallback();
                return;
            }

            const { default: SubtitlesOctopus } = await import('libass-wasm');
            octopusRef.current = new SubtitlesOctopus({
                video: videoEl,
                subContent: assContent,
                fonts: fontUrls,
                workerUrl: '/libass/subtitles-octopus-worker.js',
                legacyWorkerUrl: '/libass/subtitles-octopus-worker-legacy.js',
                onReady: () => {
                    if (settled) return;
                    settled = true;
                    setSubState('done');
                },
                onError: (err: unknown) => {
                    console.error('libass render failed; falling back to VTT:', err);
                    fallback();
                },
            });
        } catch (err) {
            if (controller.signal.aborted) return;
            console.error('Subtitle extraction failed:', err);
            setSubState('error');
        } finally {
            if (subAbortRef.current === controller) subAbortRef.current = null;
        }
    };

    // Phase 7c — lazily enumerate the container's audio + subtitle tracks
    // (web-demuxer, header-only range reads) the first time a track menu opens.
    const probeTracksOnce = async () => {
        if (!currentMediaFile || subTracks !== null || probeState === 'probing') return;

        const mod = await import('@/lib/media-tracks');
        if (!mod.isProbeableContainer(currentMediaFile.name)) {
            // Container we don't probe — still allow a default subtitle extraction.
            setSubTracks([]);
            setAudioTracks([]);
            setProbeState('ready');
            return;
        }

        setProbeState('probing');
        const controller = new AbortController();
        probeAbortRef.current = controller;
        try {
            const { subtitle, audio } = await mod.probeTracks(
                `/api/stream/${currentMediaFile.id}`,
                controller.signal,
                currentMediaFile.name
            );
            if (controller.signal.aborted) return;
            setSubTracks(subtitle);
            setAudioTracks(audio);
            setProbeState('ready');
        } catch (err) {
            if (controller.signal.aborted) return;
            console.error('Track probe failed:', err);
            setSubTracks([]);
            setAudioTracks([]);
            setProbeState('error');
        } finally {
            if (probeAbortRef.current === controller) probeAbortRef.current = null;
        }
    };

    const handleOpenSubsMenu = () => {
        if (openMenu === 'subs') { setOpenMenu('none'); return; }
        setOpenMenu('subs');
        void probeTracksOnce();
    };

    const handleOpenAudioMenu = () => {
        if (openMenu === 'audio') { setOpenMenu('none'); return; }
        setOpenMenu('audio');
        void probeTracksOnce();
    };

    // Choose a subtitle track by its subtitle-relative ordinal, or null to turn
    // subtitles off.
    const selectSubtitle = (ordinal: number | null) => {
        setOpenMenu('none');
        if (ordinal === null) {
            teardownSubtitles();
            setActiveSubOrdinal(null);
            setSubState('idle');
            setSubProgress(0);
            return;
        }
        void handleExtractSubtitles(ordinal);
    };

    // Switch the active audio track. Because browsers won't decode/expose the
    // container's alternate audio streams for progressive MKV/MP4, we remux the
    // file in-browser (ffmpeg.wasm) so the chosen track becomes the single
    // playable audio stream, then hot-swap the player source to the result —
    // preserving playback position, play/pause, and any active subtitles.
    const selectAudioTrack = async (ordinal: number) => {
        setOpenMenu('none');
        if (ordinal === activeAudioOrdinal && audioState !== 'error') return;
        if (!currentMediaFile || audioState === 'working') return;

        // Cancel any in-flight remux before starting a new one.
        audioAbortRef.current?.abort();
        const controller = new AbortController();
        audioAbortRef.current = controller;

        setActiveAudioOrdinal(ordinal);
        setAudioState('working');
        setAudioProgress(0);

        const previousOrdinal = activeAudioOrdinal;

        try {
            const { remuxWithAudioTrack } = await import('@/lib/audio-remux');
            const { url } = await remuxWithAudioTrack(
                `/api/stream/${currentMediaFile.id}`,
                ordinal,
                {
                    signal: controller.signal,
                    onFetchProgress: (r) => setAudioProgress(r * 0.6),
                    onConvertProgress: (r) => setAudioProgress(0.6 + r * 0.4),
                }
            );

            if (controller.signal.aborted) {
                URL.revokeObjectURL(url);
                setAudioState('idle');
                setActiveAudioOrdinal(previousOrdinal);
                return;
            }

            const player = playerRef.current;
            if (!player) {
                URL.revokeObjectURL(url);
                setAudioState('idle');
                setActiveAudioOrdinal(previousOrdinal);
                return;
            }

            // Capture current playback state to restore after the source swap.
            const resumeTime = player.currentTime() ?? 0;
            const wasPaused = player.paused();

            // Tear down subtitle rendering — the underlying <video> is about to
            // reload; a re-selection re-applies it below.
            const subOrdinalToRestore = activeSubOrdinal;
            teardownSubtitles();

            player.one('loadedmetadata', () => {
                try {
                    if (resumeTime > 0) player.currentTime(resumeTime);
                    if (!wasPaused) void player.play();
                } catch { /* noop */ }
                // Re-apply the previously active subtitle track, if any.
                if (subOrdinalToRestore !== null) {
                    void handleExtractSubtitles(subOrdinalToRestore);
                }
            });

            player.src({ src: url, type: 'video/mp4' });
            player.load(); // Explicitly load the new source

            // Swap the tracked blob URL and free the previous one.
            if (remuxUrlRef.current) URL.revokeObjectURL(remuxUrlRef.current);
            remuxUrlRef.current = url;

            setAudioProgress(1);
            setAudioState('idle');
        } catch (err) {
            if (controller.signal.aborted) {
                setAudioState('idle');
                setActiveAudioOrdinal(previousOrdinal);
                return;
            }
            console.error('Audio remux failed:', err);
            setAudioState('error');
            setActiveAudioOrdinal(previousOrdinal);
        } finally {
            if (audioAbortRef.current === controller) audioAbortRef.current = null;
        }
    };

    const audioTitle =
        audioState === 'working' ? `Switching audio… ${Math.round(audioProgress * 100)}%`
        : audioState === 'error' ? 'Audio switch failed — click to retry'
        : 'Audio tracks';

    const subtitleTitle =
        subState === 'working' ? `Extracting subtitles… ${Math.round(subProgress * 100)}%`
        : subState === 'done' ? 'Subtitles extracted'
        : subState === 'error' ? 'Extraction failed — click to retry'
        : 'Extract embedded subtitles';

    return (
        <div
            ref={containerRef}
            className="fixed inset-0 z-[100] bg-black text-white flex flex-col overflow-hidden"
        >
            {/* Click-away backdrop to dismiss an open track menu (sits below the
                header controls so their buttons stay interactive). */}
            {openMenu !== 'none' && (
                <div className="fixed inset-0 z-[104]" onClick={() => setOpenMenu('none')} />
            )}

            {/* Header */}
            <div className="absolute top-0 left-0 right-0 z-[110] bg-gradient-to-b from-black/80 to-transparent p-6 flex items-center justify-between pointer-events-none transition-opacity duration-300">
                <div className="flex items-center gap-3 pointer-events-auto">
                    <h3 className="font-medium truncate max-w-[500px] drop-shadow-md text-lg">{currentMediaFile.name}</h3>
                </div>
                <div className="flex items-center gap-3 pointer-events-auto">
                    {/* Subtitles menu (Phase 7a/7b/7c) */}
                    <div className="relative">
                        <button
                            onClick={handleOpenSubsMenu}
                            disabled={subState === 'working'}
                            className={`relative p-2.5 backdrop-blur-md border text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)] disabled:cursor-wait ${
                                subState === 'done'
                                    ? 'bg-emerald-500/30 hover:bg-emerald-500/40 border-emerald-400/40'
                                    : subState === 'error'
                                    ? 'bg-red-500/20 hover:bg-red-500/40 border-red-500/30'
                                    : 'bg-white/10 hover:bg-white/20 border-white/10'
                            }`}
                            title={subtitleTitle}
                        >
                            {subState === 'working'
                                ? <Loader2 className="h-5 w-5 animate-spin" />
                                : <Captions className="h-5 w-5" />}
                            {subState === 'working' && (
                                <span className="absolute -bottom-5 left-1/2 -translate-x-1/2 text-[10px] tabular-nums text-white/80">
                                    {Math.round(subProgress * 100)}%
                                </span>
                            )}
                        </button>

                        {openMenu === 'subs' && (
                            <div className="absolute right-0 mt-2 w-64 max-h-[60vh] overflow-y-auto rounded-xl bg-neutral-900/95 backdrop-blur-md border border-white/10 shadow-2xl py-2 text-sm z-[120]">
                                <div className="px-4 py-1.5 text-[11px] uppercase tracking-wide text-white/40">Subtitles</div>

                                {/* Off */}
                                <button
                                    onClick={() => selectSubtitle(null)}
                                    className="w-full flex items-center justify-between px-4 py-2 hover:bg-white/10 transition-colors"
                                >
                                    <span>Off</span>
                                    {activeSubOrdinal === null && subState !== 'working' && <Check className="h-4 w-4 text-emerald-400" />}
                                </button>

                                {probeState === 'probing' && (
                                    <div className="flex items-center gap-2 px-4 py-2 text-white/60">
                                        <Loader2 className="h-4 w-4 animate-spin" /> Detecting tracks…
                                    </div>
                                )}

                                {/* Enumerated tracks */}
                                {subTracks && subTracks.length > 0 && subTracks.map((t) => (
                                    <button
                                        key={t.ordinal}
                                        onClick={() => selectSubtitle(t.ordinal)}
                                        className="w-full flex items-center justify-between px-4 py-2 hover:bg-white/10 transition-colors text-left"
                                    >
                                        <span className="truncate pr-2">{t.label}</span>
                                        {activeSubOrdinal === t.ordinal && subState === 'done' && <Check className="h-4 w-4 shrink-0 text-emerald-400" />}
                                        {activeSubOrdinal === t.ordinal && subState === 'working' && <Loader2 className="h-4 w-4 shrink-0 animate-spin" />}
                                    </button>
                                ))}

                                {/* No enumerable tracks — offer a default extraction */}
                                {probeState !== 'probing' && subTracks && subTracks.length === 0 && (
                                    <button
                                        onClick={() => selectSubtitle(0)}
                                        className="w-full flex items-center justify-between px-4 py-2 hover:bg-white/10 transition-colors text-left"
                                    >
                                        <span>Extract embedded subtitles</span>
                                        {activeSubOrdinal === 0 && subState === 'done' && <Check className="h-4 w-4 text-emerald-400" />}
                                    </button>
                                )}

                                {subState === 'working' && (
                                    <div className="px-4 pt-2 text-[11px] text-white/50 tabular-nums">
                                        Extracting… {Math.round(subProgress * 100)}%
                                    </div>
                                )}
                                {subState === 'error' && (
                                    <div className="px-4 pt-2 text-[11px] text-red-400">Extraction failed — try again.</div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Audio track menu (Phase 7c) — probes on open, then remuxes
                        the chosen track in-browser so it actually plays. */}
                    <div className="relative">
                        <button
                            onClick={handleOpenAudioMenu}
                            disabled={audioState === 'working'}
                            className={`relative p-2.5 backdrop-blur-md border text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)] disabled:cursor-wait ${
                                audioState === 'error'
                                    ? 'bg-red-500/20 hover:bg-red-500/40 border-red-500/30'
                                    : 'bg-white/10 hover:bg-white/20 border-white/10'
                            }`}
                            title={audioTitle}
                        >
                            {audioState === 'working'
                                ? <Loader2 className="h-5 w-5 animate-spin" />
                                : <AudioLines className="h-5 w-5" />}
                            {audioState === 'working' && (
                                <span className="absolute -bottom-5 left-1/2 -translate-x-1/2 text-[10px] tabular-nums text-white/80">
                                    {Math.round(audioProgress * 100)}%
                                </span>
                            )}
                        </button>

                        {openMenu === 'audio' && (
                            <div className="absolute right-0 mt-2 w-64 max-h-[60vh] overflow-y-auto rounded-xl bg-neutral-900/95 backdrop-blur-md border border-white/10 shadow-2xl py-2 text-sm z-[120]">
                                <div className="px-4 py-1.5 text-[11px] uppercase tracking-wide text-white/40">Audio</div>

                                {probeState === 'probing' && (
                                    <div className="flex items-center gap-2 px-4 py-2 text-white/60">
                                        <Loader2 className="h-4 w-4 animate-spin" /> Detecting tracks…
                                    </div>
                                )}

                                {probeState !== 'probing' && audioTracks.map((a) => (
                                    <button
                                        key={a.ordinal}
                                        onClick={() => selectAudioTrack(a.ordinal)}
                                        className="w-full flex items-center justify-between px-4 py-2 hover:bg-white/10 transition-colors text-left"
                                    >
                                        <span className="truncate pr-2">{a.label}</span>
                                        {activeAudioOrdinal === a.ordinal && audioState === 'working' && <Loader2 className="h-4 w-4 shrink-0 animate-spin" />}
                                        {activeAudioOrdinal === a.ordinal && audioState !== 'working' && <Check className="h-4 w-4 shrink-0 text-emerald-400" />}
                                    </button>
                                ))}

                                {probeState === 'ready' && audioTracks.length <= 1 && (
                                    <div className="px-4 py-2 text-white/50 text-[12px]">
                                        {audioTracks.length === 1 ? 'Only one audio track.' : 'No alternate audio tracks.'}
                                    </div>
                                )}
                                {probeState === 'error' && (
                                    <div className="px-4 py-2 text-red-400 text-[12px]">Could not read audio tracks.</div>
                                )}
                                {audioState === 'working' && (
                                    <div className="px-4 pt-2 text-[11px] text-white/50 tabular-nums">
                                        Switching… {Math.round(audioProgress * 100)}%
                                    </div>
                                )}
                                {audioState === 'error' && (
                                    <div className="px-4 pt-2 text-[11px] text-red-400">Switch failed — try again.</div>
                                )}
                            </div>
                        )}
                    </div>
                    <button onClick={handleDownload} className="p-2.5 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/10 text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)]" title="Download">
                        <Download className="h-5 w-5" />
                    </button>
                    <button
                        onClick={() => setAspectRatio(prev => prev === 'contain' ? 'cover' : 'contain')}
                        className="p-2.5 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/10 text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)]"
                        title="Toggle Aspect Ratio"
                    >
                        {aspectRatio === 'contain' ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
                    </button>
                    <button onClick={handleClose} className="p-2.5 bg-red-500/20 hover:bg-red-500/40 backdrop-blur-md border border-red-500/30 text-white rounded-full transition-all duration-300 hover:scale-105 shadow-[0_4px_20px_rgba(0,0,0,0.5)]" title="Close (Esc)">
                        <X className="h-5 w-5" />
                    </button>
                </div>
            </div>

            {/* Video Area */}
            <div className="flex-1 flex items-center justify-center relative bg-black">
                <div
                    ref={videoRef}
                    className="w-full h-full flex items-center justify-center"
                    style={{
                        objectFit: aspectRatio === 'cover' ? 'cover' : 'contain',
                    }}
                    data-vjs-player
                />
            </div>

            {/* Custom CSS to handle aspect ratio on the video element inside Video.js */}
            <style jsx global>{`
                .video-js video {
                    object-fit: ${aspectRatio === 'cover' ? 'cover' : 'contain'} !important;
                }
                .vjs-control-bar {
                    z-index: 30 !important;
                }
                /* libass-wasm (SubtitlesOctopus) overlay: above the video, below
                   the control bar, never intercepting clicks. */
                .libassjs-canvas-parent {
                    z-index: 20 !important;
                    pointer-events: none;
                }
                .libassjs-canvas {
                    pointer-events: none;
                }
            `}</style>
        </div>
    );
}
