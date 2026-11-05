// Phase 7c — client-side media track enumeration via web-demuxer.
//
// web-demuxer wraps libavformat compiled to WebAssembly. We use it *only* to
// probe an MKV/WebM/MP4 container and list its embedded audio + subtitle
// streams (language / codec / channels) so the player can offer a track picker.
//
// Why web-demuxer and not ffmpeg.wasm here:
//   - `load(url)` reads the container over HTTP **range requests** through our
//     own `/api/stream/<id>` proxy, so probing only pulls the header — it does
//     NOT download the whole file (ffmpeg.wasm, used by subtitle-extractor.ts,
//     must fetch the entire container to demux).
//   - Its worker is an inlined Blob and its wasm loads from CDN, so there is
//     nothing to vendor, and the single-threaded core needs no SharedArrayBuffer
//     (hence no COOP/COEP cross-origin isolation) — consistent with 7a/7b.
//
// The actual extraction/decoding of a chosen track is handled elsewhere:
//   - subtitles  → src/lib/subtitle-extractor.ts (ffmpeg.wasm, by subtitle-relative index)
//   - audio      → the native <video> element's AudioTrackList, where the browser exposes it

import type { WebAVStream } from 'web-demuxer';

// Pin the wasm to the same major/minor as the npm dep so the glue and binary match.
const WD_VERSION = '4.0.0';
const WASM_URL = `https://cdn.jsdelivr.net/npm/web-demuxer@${WD_VERSION}/dist/wasm-files/web-demuxer.wasm`;

export interface MediaTrack {
    kind: 'audio' | 'subtitle';
    /**
     * Position **among tracks of the same kind**, 0-based. This is the index the
     * ffmpeg-based subtitle extractor expects (`-map 0:s:<ordinal>`), NOT the
     * absolute container stream index.
     */
    ordinal: number;
    /** Absolute stream index within the container (for reference/debugging). */
    absoluteIndex: number;
    codec: string;
    language?: string;
    title?: string;
    channels?: number;
    /** Human-friendly label for the picker, e.g. "English · AC3 5.1". */
    label: string;
}

export interface ProbedTracks {
    audio: MediaTrack[];
    subtitle: MediaTrack[];
}

// Common ISO-639 language codes (2- and 3-letter) → display names. Anything not
// listed falls back to the raw code, upper-cased.
const LANGUAGES: Record<string, string> = {
    eng: 'English', en: 'English',
    spa: 'Spanish', es: 'Spanish',
    fre: 'French', fra: 'French', fr: 'French',
    ger: 'German', deu: 'German', de: 'German',
    ita: 'Italian', it: 'Italian',
    por: 'Portuguese', pt: 'Portuguese',
    rus: 'Russian', ru: 'Russian',
    jpn: 'Japanese', ja: 'Japanese',
    kor: 'Korean', ko: 'Korean',
    chi: 'Chinese', zho: 'Chinese', zh: 'Chinese',
    ara: 'Arabic', ar: 'Arabic',
    hin: 'Hindi', hi: 'Hindi',
    dut: 'Dutch', nld: 'Dutch', nl: 'Dutch',
    swe: 'Swedish', sv: 'Swedish',
    nor: 'Norwegian', no: 'Norwegian',
    dan: 'Danish', da: 'Danish',
    fin: 'Finnish', fi: 'Finnish',
    pol: 'Polish', pl: 'Polish',
    tur: 'Turkish', tr: 'Turkish',
    heb: 'Hebrew', he: 'Hebrew',
    tha: 'Thai', th: 'Thai',
    vie: 'Vietnamese', vi: 'Vietnamese',
    ind: 'Indonesian', id: 'Indonesian',
    ukr: 'Ukrainian', uk: 'Ukrainian',
    ces: 'Czech', cze: 'Czech', cs: 'Czech',
    ell: 'Greek', gre: 'Greek', el: 'Greek',
    hun: 'Hungarian', hu: 'Hungarian',
    ron: 'Romanian', rum: 'Romanian', ro: 'Romanian',
};

function prettyLanguage(code?: string): string | undefined {
    if (!code) return undefined;
    const key = code.trim().toLowerCase();
    if (!key || key === 'und') return undefined; // "undetermined"
    return LANGUAGES[key] ?? code.toUpperCase();
}

// Map an audio channel count to a common layout name.
function channelLayout(channels?: number): string | undefined {
    if (!channels) return undefined;
    if (channels === 1) return 'Mono';
    if (channels === 2) return 'Stereo';
    if (channels === 6) return '5.1';
    if (channels === 8) return '7.1';
    return `${channels}ch`;
}

function buildLabel(kind: 'audio' | 'subtitle', ordinal: number, s: WebAVStream): {
    label: string;
    language?: string;
    title?: string;
} {
    const language = prettyLanguage(s.tags?.language);
    const title = s.tags?.title?.trim() || undefined;
    const codec = (s.codec_name || '').toUpperCase();

    // Prefer an explicit track title, then language, then a generic ordinal.
    const head = title || language || `Track ${ordinal + 1}`;

    const extras: string[] = [];
    if (codec) extras.push(codec);
    if (kind === 'audio') {
        const layout = channelLayout(s.channels);
        if (layout) extras.push(layout);
    }

    const label = extras.length ? `${head} · ${extras.join(' ')}` : head;
    return { label, language, title };
}

// How much of the container to pull for a header-only probe. Enumerating
// streams needs the container header (EBML/Tracks for MKV, moov for a faststart
// MP4) plus a little payload for avformat_find_stream_info to confirm codec
// params — the leading tens of MB, not the whole (potentially multi-GB) file.
const PROBE_PREFIX_BYTES = 32 * 1024 * 1024; // 32 MiB

/**
 * Fetch the leading `PROBE_PREFIX_BYTES` of the container as a File.
 *
 * We deliberately hand web-demuxer a File (mounted into WORKERFS and read
 * locally) rather than the URL: its URL path relies on a synchronous HEAD +
 * `Content-Length` to size the input, but our edge stream proxy re-chunks the
 * body and drops Content-Length, which made libav seek past an unknown end and
 * fail ("Failed after N attempts"). A bounded prefix sidesteps that entirely
 * and keeps the probe cheap.
 */
async function fetchProbePrefix(src: string, fileName: string, signal?: AbortSignal): Promise<File> {
    const res = await fetch(src, {
        headers: { Range: `bytes=0-${PROBE_PREFIX_BYTES - 1}` },
        signal,
    });
    // 206 (partial) is expected; 200 means the server returned the whole (small)
    // file, which is fine too. Anything else is an error.
    if (!res.ok && res.status !== 206) {
        throw new Error(`Probe fetch failed (${res.status})`);
    }
    const buf = await res.arrayBuffer();
    return new File([buf], fileName);
}

/**
 * Probe a container for its audio and subtitle tracks.
 *
 * @param src      URL of the container (e.g. `/api/stream/<id>`). Only a bounded
 *                 header prefix is fetched, not the whole file.
 * @param signal   Optional abort signal (best-effort: web-demuxer has no native
 *                 cancellation, so we tear the worker down on abort).
 * @param fileName Name used for the mounted File (extension helps libav pick the
 *                 demuxer). Defaults to a generic name.
 */
export async function probeTracks(
    src: string,
    signal?: AbortSignal,
    fileName = 'input.mkv'
): Promise<ProbedTracks> {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    // Pull a header prefix and mount it as a File (see fetchProbePrefix).
    const file = await fetchProbePrefix(src, fileName, signal);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const { WebDemuxer } = await import('web-demuxer');
    const demuxer = new WebDemuxer({ wasmFilePath: WASM_URL });

    // web-demuxer offers no cancellation token; if the caller aborts, destroy the
    // worker so we stop holding resources.
    const onAbort = () => {
        try { demuxer.destroy(); } catch { /* noop */ }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
        await demuxer.load(file);
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

        const streams = await demuxer.getAVStreams();
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

        const audio: MediaTrack[] = [];
        const subtitle: MediaTrack[] = [];

        for (const s of streams) {
            const type = s.codec_type_string; // 'video' | 'audio' | 'subtitle' | ...
            if (type !== 'audio' && type !== 'subtitle') continue;

            const bucket = type === 'audio' ? audio : subtitle;
            const ordinal = bucket.length; // subtitle-relative / audio-relative index
            const { label, language, title } = buildLabel(type, ordinal, s);

            bucket.push({
                kind: type,
                ordinal,
                absoluteIndex: s.index,
                codec: s.codec_name || '',
                language,
                title,
                channels: type === 'audio' ? s.channels || undefined : undefined,
                label,
            });
        }

        return { audio, subtitle };
    } finally {
        signal?.removeEventListener('abort', onAbort);
        try { demuxer.destroy(); } catch { /* noop */ }
    }
}

// Container types worth probing — those that can carry multiple audio/subtitle
// tracks. Keyed off the file name extension (cheap, no network).
const PROBEABLE_EXTS = ['.mkv', '.webm', '.mp4', '.m4v', '.mov', '.avi', '.ts', '.ogv', '.ogg'];

export function isProbeableContainer(fileName: string): boolean {
    const lower = fileName.toLowerCase();
    return PROBEABLE_EXTS.some((ext) => lower.endsWith(ext));
}
