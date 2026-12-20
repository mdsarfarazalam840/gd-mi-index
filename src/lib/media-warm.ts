// Playback prewarming — the "OTT feel" part.
//
// Opening a video used to pay three cold costs on the click itself:
//   1. downloading the heavy movi-player module (FFmpeg WASM, ~11 MB),
//   2. the player chunk itself,
//   3. the edge worker's first hit on that file (access token + Drive metadata
//      + TLS to Google).
// Hovering a card (and an idle prefetch after page load) warms all three, so
// the click only waits for the first media bytes.

import { needsMoviEngine, isVideoName } from '@/lib/media-engine';

const warmedStreams = new Set<string>();
let moviModulePromise: Promise<unknown> | null = null;
let playerChunkPromise: Promise<unknown> | null = null;

function isVideoFile(file: { name?: string; mimeType?: string }): boolean {
    return (file.mimeType || '').toLowerCase().startsWith('video/') || isVideoName(file.name);
}

/**
 * One tiny range request (1 byte) that wakes the worker: refreshes the Google
 * access token if needed, caches the file metadata and opens the TLS
 * connection to Drive. The byte itself is discarded.
 */
export function warmStream(fileId: string): void {
    if (!fileId || warmedStreams.has(fileId)) return;
    warmedStreams.add(fileId);
    try {
        fetch(`/api/stream/${encodeURIComponent(fileId)}`, {
            headers: { Range: 'bytes=0-0' },
        })
            .then((response) => response.body?.cancel?.())
            .catch(() => {
                // A failed warm-up is harmless: the real request will retry.
                warmedStreams.delete(fileId);
            });
    } catch {
        warmedStreams.delete(fileId);
    }
}

/** Start fetching the movi-player (FFmpeg WASM) module ahead of time. */
export function warmMoviEngine(): void {
    if (!moviModulePromise) {
        moviModulePromise = import('movi-player/player').catch((error) => {
            moviModulePromise = null;
            throw error;
        });
    }
    void moviModulePromise.catch(() => {
        /* the real load will surface the error */
    });
}

/** Start fetching the player component chunk ahead of time. */
export function warmPlayerChunk(): void {
    if (!playerChunkPromise) {
        playerChunkPromise = import('@/components/VideoPlayerMovi').catch(() => {
            playerChunkPromise = null;
        });
    }
}

/** Warm whatever opening this file would need. Safe to call on hover/idle. */
export function warmForFile(file: { id: string; name?: string; mimeType?: string } | null | undefined): void {
    if (!file || !isVideoFile(file)) return;
    warmPlayerChunk();
    warmStream(file.id);
    if (needsMoviEngine(file)) warmMoviEngine();
}
