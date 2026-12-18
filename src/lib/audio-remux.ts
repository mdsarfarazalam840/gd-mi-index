// Client-side audio-track switching via single-threaded ffmpeg.wasm.
//
// The browser's native <video> element cannot demux MKV (and won't expose the
// multiple audio tracks of a progressive MP4), so it either plays no sound or
// offers no way to pick a track. To make multi-audio actually work without a
// server transcode, we remux the container in-browser on demand:
//
//   ffmpeg -i input -map 0:v:0 -map 0:a:<ordinal> -c:v copy -c:a aac \
//          -movflags +faststart out.mp4
//
// The video stream is COPIED (fast, no re-encode) so the source video codec
// must already be browser-playable (H.264/AAC-friendly containers). The chosen
// audio track is transcoded to AAC and muxed into a faststart MP4 that we hand
// back as a blob URL for the player to load.
//
// This mirrors subtitle-extractor.ts: whole-file, on-demand, single-threaded
// (no SharedArrayBuffer / cross-origin isolation), sharing the same memoised
// ffmpeg instance.

import { getFFmpeg, fetchContainer } from './subtitle-extractor';

export interface RemuxOptions {
    /** Stream download progress (0..1) while fetching the container bytes. */
    onFetchProgress?: (ratio: number) => void;
    /** ffmpeg remux/transcode progress (0..1). */
    onConvertProgress?: (ratio: number) => void;
    /** Abort the whole operation (fetch + convert). */
    signal?: AbortSignal;
}

export interface RemuxedAudio {
    /** Object URL of a browser-playable MP4 with the selected audio track. */
    url: string;
    /** MIME type to hand video.js (always fragmented/faststart MP4). */
    type: string;
}

// Reuse one input filename; deleted in the finally block so repeated switches
// don't grow MEMFS.
const INPUT_NAME = 'input.bin';
const OUTPUT_NAME = 'remux.mp4';

/**
 * Fetch a media file from our own edge proxy and remux it so the chosen audio
 * track (by audio-relative ordinal) becomes the single, browser-playable audio
 * stream. Returns a blob URL for the resulting MP4.
 *
 * @param src           URL to fetch the container from (e.g. `/api/stream/<id>`).
 * @param audioOrdinal  0-based index among the container's audio streams
 *                      (matches `-map 0:a:<ordinal>`).
 */
export async function remuxWithAudioTrack(
    src: string,
    audioOrdinal: number,
    opts: RemuxOptions = {}
): Promise<RemuxedAudio> {
    const { onFetchProgress, onConvertProgress, signal } = opts;

    // 1. Pull the full container bytes through our proxy.
    const inputData = await fetchContainer(src, signal, onFetchProgress);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    // 2. Load (or reuse) ffmpeg and mount the container.
    const ffmpeg = await getFFmpeg(onConvertProgress);
    await ffmpeg.writeFile(INPUT_NAME, inputData);

    try {
        // 3. Copy video, transcode the selected audio to AAC, faststart MP4.
        await ffmpeg.exec([
            '-i', INPUT_NAME,
            '-map', '0:v:0',
            '-map', `0:a:${audioOrdinal}`,
            '-c:v', 'copy',
            '-c:a', 'aac',
            '-b:a', '192k',
            '-movflags', '+faststart',
            OUTPUT_NAME,
        ]);
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

        const data = await ffmpeg.readFile(OUTPUT_NAME);
        // Copy off ffmpeg's heap into a plain ArrayBuffer for the Blob.
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
        const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
        copy.set(bytes);

        const url = URL.createObjectURL(new Blob([copy], { type: 'video/mp4' }));
        return { url, type: 'video/mp4' };
    } finally {
        // Best-effort cleanup so repeated switches don't grow the virtual FS.
        for (const f of [INPUT_NAME, OUTPUT_NAME]) {
            try {
                await ffmpeg.deleteFile(f);
            } catch {
                // non-fatal
            }
        }
    }
}
