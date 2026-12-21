// Client-side subtitle extraction via single-threaded ffmpeg.wasm.
//
// Phase 7a shipped WebVTT extraction; Phase 7b extends this to pull the ASS/SSA
// track *with its styling intact* plus any embedded attachment fonts, so
// libass-wasm (SubtitlesOctopus) can render subtitles faithfully. We still
// produce a plain-VTT fallback for when libass can't load.
//
// Deliberately uses the SINGLE-THREADED @ffmpeg/ffmpeg core (loaded from CDN) so
// we never need SharedArrayBuffer and therefore never need COOP/COEP
// cross-origin isolation on the app.
//
// This is a whole-file operation: ffmpeg needs the full container to demux the
// subtitle stream + attachments, so it is strictly on-demand (user clicks
// "Extract subtitles") and never runs automatically.

import type { FFmpeg } from '@ffmpeg/ffmpeg';

// Single-threaded UMD core — no SAB, no cross-origin isolation required.
const CORE_VERSION = '0.12.10';
const CORE_BASE = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd`;

const FONT_EXTS = ['.ttf', '.otf', '.ttc', '.woff', '.woff2', '.pfb'];

let ffmpegSingleton: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;
// Mutable slot for the active progress handler. Rebound on every getFFmpeg()
// call so the current operation receives conversion progress even though the
// ffmpeg 'progress' listener is only attached once (at load time).
let activeProgressHandler: ((ratio: number) => void) | null = null;

/**
 * Lazy-load and memoise a single ffmpeg.wasm instance. Exported so other
 * client-side media operations (e.g. audio remuxing) share the same core
 * instead of loading a second copy of the wasm.
 *
 * The `progress` handler is rebound on each call via `activeProgressHandler`,
 * so the most recent caller receives conversion progress. Operations are
 * user-initiated and serialised by the UI, so they never overlap.
 */
export async function getFFmpeg(onProgress?: (ratio: number) => void): Promise<FFmpeg> {
    activeProgressHandler = onProgress ?? null;

    if (ffmpegSingleton) return ffmpegSingleton;
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
        const { FFmpeg } = await import('@ffmpeg/ffmpeg');
        const { toBlobURL } = await import('@ffmpeg/util');

        const ffmpeg = new FFmpeg();
        // Attach once; dispatch to whichever handler is currently active.
        ffmpeg.on('progress', ({ progress }) => activeProgressHandler?.(progress));

        // Blob-URL the core + wasm so they load same-origin (avoids CORS on the
        // worker script) while still being fetched lazily on first use.
        await ffmpeg.load({
            coreURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
            wasmURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
        });

        ffmpegSingleton = ffmpeg;
        return ffmpeg;
    })();

    return loadPromise;
}

export interface ExtractOptions {
    /** Stream download progress (0..1) while fetching the container bytes. */
    onFetchProgress?: (ratio: number) => void;
    /** ffmpeg conversion progress (0..1). */
    onConvertProgress?: (ratio: number) => void;
    /** Which embedded subtitle stream to pull (0 = first). Default 0. */
    trackIndex?: number;
    /** Abort the whole operation (fetch + convert). */
    signal?: AbortSignal;
}

export interface ExtractedSubtitle {
    /** Raw ASS/SSA content for libass rendering (styling preserved). */
    assContent: string;
    /** Object URL of a plain-VTT rendition, used as the libass fallback. */
    vttUrl: string;
    /** Object URLs of embedded attachment fonts (revoke on teardown). */
    fontUrls: string[];
    /** Human label for the subtitle track. */
    label: string;
}

/** Read the whole container from `src`, streaming so we can report progress. */
export async function fetchContainer(
    src: string,
    signal: AbortSignal | undefined,
    onProgress?: (ratio: number) => void
): Promise<Uint8Array> {
    const res = await fetch(src, { signal });
    if (!res.ok || !res.body) {
        throw new Error(`Failed to fetch media (${res.status})`);
    }

    const total = Number(res.headers.get('content-length')) || 0;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
            chunks.push(value);
            received += value.length;
            if (total && onProgress) onProgress(received / total);
        }
    }

    const data = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.length;
    }
    return data;
}

// ffmpeg's FileData buffer may be typed as SharedArrayBuffer, which TS rejects
// as a BlobPart. Copy into a fresh ArrayBuffer-backed Uint8Array to satisfy the
// Blob constructor (and to detach from ffmpeg's heap).
function toBytes(data: string | Uint8Array): Uint8Array<ArrayBuffer> {
    const src = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    const copy = new Uint8Array(new ArrayBuffer(src.byteLength));
    copy.set(src);
    return copy;
}

/**
 * Fetch a media file from our own edge proxy and extract its first embedded
 * subtitle track — as ASS (for libass), as a VTT fallback, and with any
 * embedded attachment fonts.
 *
 * @param src   URL to fetch the container from (e.g. `/api/stream/<id>`).
 * @param name  Human name used to label the resulting track.
 */
export async function extractSubtitleTrack(
    src: string,
    name: string,
    opts: ExtractOptions = {}
): Promise<ExtractedSubtitle> {
    const { onFetchProgress, onConvertProgress, trackIndex = 0, signal } = opts;

    // 1. Pull the full container bytes through our proxy.
    const inputData = await fetchContainer(src, signal, onFetchProgress);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    // 2. Load ffmpeg (lazy) and mount the container.
    const ffmpeg = await getFFmpeg(onConvertProgress);
    const inputName = 'input.mkv';
    await ffmpeg.writeFile(inputName, inputData);

    const created: string[] = [inputName];
    const fontUrls: string[] = [];

    try {
        // 3. Dump embedded attachment fonts. ffmpeg writes each attachment to its
        //    original filename; it exits non-zero because no output file is given,
        //    but the attachments are dumped first. Tolerate the error.
        try {
            await ffmpeg.exec(['-y', '-dump_attachment:t', '', '-i', inputName]);
        } catch {
            // non-fatal: container may simply have no attachments
        }

        // Discover whatever fonts got dumped into the MEMFS root.
        let entries: Array<{ name: string; isDir: boolean }> = [];
        try {
            entries = await ffmpeg.listDir('/');
        } catch {
            entries = [];
        }
        for (const entry of entries) {
            if (entry.isDir) continue;
            const lower = entry.name.toLowerCase();
            if (!FONT_EXTS.some((ext) => lower.endsWith(ext))) continue;
            try {
                const fontData = toBytes(await ffmpeg.readFile(`/${entry.name}`));
                fontUrls.push(URL.createObjectURL(new Blob([fontData], { type: 'font/ttf' })));
                created.push(entry.name);
            } catch {
                // skip unreadable attachment
            }
        }

        // 4. Extract the subtitle stream as ASS (keeps styling) and as VTT
        //    (plain fallback). SRT sources upconvert to ASS cleanly.
        const assName = 'sub.ass';
        const vttName = 'sub.vtt';

        await ffmpeg.exec(['-i', inputName, '-map', `0:s:${trackIndex}`, assName]);
        created.push(assName);
        const assContent = new TextDecoder().decode(toBytes(await ffmpeg.readFile(assName)));

        await ffmpeg.exec(['-i', inputName, '-map', `0:s:${trackIndex}`, vttName]);
        created.push(vttName);
        const vttBytes = toBytes(await ffmpeg.readFile(vttName));
        const vttUrl = URL.createObjectURL(new Blob([vttBytes], { type: 'text/vtt' }));

        return { assContent, vttUrl, fontUrls, label: 'Subtitles' };
    } catch (err) {
        // On failure, don't leak the font object URLs we already created.
        for (const url of fontUrls) URL.revokeObjectURL(url);
        throw err;
    } finally {
        // Best-effort cleanup of the virtual FS so repeated extractions don't grow it.
        for (const f of created) {
            try {
                await ffmpeg.deleteFile(f.startsWith('/') ? f : `/${f}`);
            } catch {
                // non-fatal
            }
        }
    }
}
