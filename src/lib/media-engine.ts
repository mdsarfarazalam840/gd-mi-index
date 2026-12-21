// Playback-engine selection helpers.
//
// Kept separate from the player component so the file browser can decide which
// engine a card would use (and prefetch the right bundle on hover) without
// pulling the player — or the 11 MB movi-player module — into the page bundle.

export function browserCanPlayNatively(mimeType: string | undefined): boolean {
    if (typeof document === 'undefined' || !mimeType) return false;
    try {
        const verdict = document.createElement('video').canPlayType(mimeType);
        return verdict === 'probably' || verdict === 'maybe';
    } catch {
        return false;
    }
}

/**
 * Whether to start on the native <video> element for this file.
 *
 * Matroska stays on movi-player even though Chrome reports the container as
 * playable ("maybe"): the native element cannot see the file's multiple audio
 * tracks or embedded subtitles — the whole reason this player exists — and it
 * plays codecs it cannot decode as silence instead of raising an error.
 */
export function prefersNativeEngine(file: { name?: string; mimeType?: string } | null | undefined): boolean {
    if (!file) return false;
    const name = (file.name || '').toLowerCase();
    const mime = (file.mimeType || '').toLowerCase();
    if (mime.includes('matroska') || name.endsWith('.mkv')) return false;
    return browserCanPlayNatively(mime);
}

/** True when opening this file will need the movi-player (FFmpeg-WASM) engine. */
export function needsMoviEngine(file: { name?: string; mimeType?: string } | null | undefined): boolean {
    if (!file) return false;
    if (isVideoName(file.name)) return !prefersNativeEngine(file);
    return false;
}

export function isVideoName(name: string | undefined): boolean {
    if (!name) return false;
    return /\.(mkv|mp4|m4v|avi|mov|webm|wmv|flv|ts|m2ts|mpg|mpeg)$/i.test(name);
}
