import { NextRequest, NextResponse } from 'next/server';
import { clientKey, rateLimit, tooManyRequests } from '@/lib/rate-limit';
import { isUnsafeUpstream } from '@/lib/url-guard';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

// ---------------------------------------------------------------------------
// Media relay for frameX sources.
//
// Provider edges often require their own Referer/Origin, answer without CORS
// headers, and sometimes mislabel payloads (TS segments served as image/png).
// This route fetches upstream server-side, rewrites HLS playlists so every
// child URI comes back through the relay, and pipes bytes with range support.
//
//   /api/framex/relay?u=<encoded>&ref=<referer>&origin=<origin>
// ---------------------------------------------------------------------------

const MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;
const RELAY_LIMIT = 600; // requests per minute per IP

/** Web-standard byte concat (edge runs have no Buffer). */
function concatBytes(chunks: Uint8Array[]): Uint8Array {
    let total = 0;
    for (const c of chunks) total += c.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
    }
    return out;
}

/** Magic-byte sniffing for payloads the upstream mislabels. */
function sniffMediaType(bytes: Uint8Array): string | null {
    if (bytes.length === 0) return null;

    const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 16));

    if (head.startsWith('#EXTM3U')) return 'application/vnd.apple.mpegurl';
    if (bytes[0] === 0x47) return 'video/mp2t'; // MPEG-TS sync byte
    if (bytes.length >= 8) {
        const box = String.fromCharCode(...bytes.slice(4, 8));
        if (box === 'ftyp' || box === 'styp' || box === 'moof' || box === 'sidx' || box === 'moov') {
            return 'video/mp4';
        }
        if (box === 'mdat') return 'video/mp4';
    }
    if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
        return 'video/webm';
    }
    if (bytes[0] === 0xff && (bytes[1] & 0xf0) === 0xf0) return 'audio/aac';
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return 'audio/mpeg';
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    return null;
}

/** Rewrite every URI in an HLS playlist to flow back through this relay. */
function rewritePlaylist(body: string, baseUrl: string, referer?: string, origin?: string): string {
    const toRelay = (raw: string): string => {
        const trimmed = raw.trim();
        if (!trimmed) return trimmed;
        let absolute: string;
        try {
            absolute = new URL(trimmed, baseUrl).toString();
        } catch {
            return trimmed;
        }
        const params = new URLSearchParams({ u: absolute });
        if (referer) params.set('ref', referer);
        if (origin) params.set('origin', origin);
        return `/api/framex/relay?${params.toString()}`;
    };

    return body
        .split(/\r?\n/)
        .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith('#')) {
                return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${toRelay(uri)}"`);
            }
            return toRelay(trimmed);
        })
        .join('\n');
}

/** Re-emit a stream, injecting the already-read first chunk at the front. */
function resumableStream(reader: ReadableStreamDefaultReader<Uint8Array>, first?: Uint8Array) {
    return new ReadableStream<Uint8Array>({
        start(controller) {
            if (first && first.byteLength > 0) controller.enqueue(first);
        },
        async pull(controller) {
            const { value, done } = await reader.read();
            if (done) {
                controller.close();
                return;
            }
            if (value) controller.enqueue(value);
        },
        cancel(reason) {
            void reader.cancel(reason);
        },
    });
}

export async function GET(request: NextRequest) {
    const target = request.nextUrl.searchParams.get('u');
    const referer = request.nextUrl.searchParams.get('ref') || undefined;
    const origin = request.nextUrl.searchParams.get('origin') || undefined;

    if (!target) {
        return NextResponse.json({ error: 'missing u parameter' }, { status: 400 });
    }

    let upstreamUrl: URL;
    try {
        upstreamUrl = new URL(target);
    } catch {
        return NextResponse.json({ error: 'invalid u parameter' }, { status: 400 });
    }

    if (isUnsafeUpstream(upstreamUrl)) {
        return NextResponse.json({ error: 'unsafe upstream URL' }, { status: 400 });
    }

    const { ok, retryAfter } = rateLimit(clientKey(request, 'framex-relay'), RELAY_LIMIT);
    if (!ok) return tooManyRequests(retryAfter);

    const headers: Record<string, string> = {
        Accept: '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    };
    if (referer) headers.Referer = referer;
    if (origin) headers.Origin = origin;

    const range = request.headers.get('range');
    if (range) headers.Range = range;

    let upstream: Response;
    try {
        upstream = await fetch(upstreamUrl.toString(), {
            headers,
            signal: request.signal,
            redirect: 'follow',
            cache: 'no-store',
        });
    } catch (error) {
        return NextResponse.json(
            { error: error instanceof Error ? error.message : 'upstream fetch failed' },
            { status: 502 }
        );
    }

    if (!upstream.ok && upstream.status !== 206) {
        return new NextResponse(null, { status: upstream.status });
    }

    if (!upstream.body) {
        return new NextResponse(null, { status: 502 });
    }

    const upstreamType = (upstream.headers.get('content-type') || '').toLowerCase();
    const reader = upstream.body.getReader();

    // ---- HLS playlist path ------------------------------------------------
    const looksPlaylist =
        upstreamUrl.pathname.toLowerCase().includes('.m3u8') ||
        upstreamType.includes('mpegurl') ||
        upstreamType.includes('vnd.apple.mpegurl');

    if (looksPlaylist) {
        const chunks: Uint8Array[] = [];
        let size = 0;
        let done = false;

        while (!done && size < MAX_PLAYLIST_BYTES) {
            const result = await reader.read();
            done = result.done;
            if (result.value) {
                chunks.push(result.value);
                size += result.value.byteLength;
            }
        }
        reader.cancel().catch(() => {});

        const text = new TextDecoder('utf-8').decode(
            chunks.length === 1 ? chunks[0] : concatBytes(chunks)
        );

        if (!text.trimStart().startsWith('#EXTM3U')) {
            // Master playlist claim but not a playlist: pass through untouched.
            return new NextResponse(text, {
                status: upstream.status,
                headers: { 'Content-Type': upstreamType || 'text/plain', 'Access-Control-Allow-Origin': '*' },
            });
        }

        const rewritten = rewritePlaylist(text, upstreamUrl.toString(), referer, origin);
        return new NextResponse(rewritten, {
            status: 200,
            headers: {
                'Content-Type': 'application/vnd.apple.mpegurl',
                'Cache-Control': 'no-store',
                'Access-Control-Allow-Origin': '*',
            },
        });
    }

    // ---- Binary segment / progressive file path ---------------------------
    const first = await reader.read();
    const firstChunk = first.value;

    // A playlist can arrive from a URL with no .m3u8 and a generic type — the
    // magic bytes are the last word on it.
    if (firstChunk && firstChunk.byteLength >= 7) {
        const head = new TextDecoder('utf-8', { fatal: false }).decode(firstChunk.slice(0, 7));
        if (head.startsWith('#EXTM3U')) {
            const rest: Uint8Array[] = [];
            let size = firstChunk.byteLength;
            let done = false;
            while (!done && size < MAX_PLAYLIST_BYTES) {
                const result = await reader.read();
                done = result.done;
                if (result.value) {
                    rest.push(result.value);
                    size += result.value.byteLength;
                }
            }
            reader.cancel().catch(() => {});
            const text = new TextDecoder('utf-8').decode(
                concatBytes([firstChunk, ...rest])
            );
            return new NextResponse(rewritePlaylist(text, upstreamUrl.toString(), referer, origin), {
                status: 200,
                headers: {
                    'Content-Type': 'application/vnd.apple.mpegurl',
                    'Cache-Control': 'no-store',
                    'Access-Control-Allow-Origin': '*',
                },
            });
        }
    }

    const passthrough = new Headers();
    for (const key of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
        const value = upstream.headers.get(key);
        if (value) passthrough.set(key, value);
    }

    const sniffed = firstChunk ? sniffMediaType(firstChunk.slice(0, 16)) : null;
    passthrough.set('Content-Type', sniffed || upstreamType || 'application/octet-stream');
    passthrough.set('Access-Control-Allow-Origin', '*');
    passthrough.set('Accept-Ranges', 'bytes');
    passthrough.set('Cache-Control', 'public, max-age=3600');

    return new NextResponse(resumableStream(reader, firstChunk), {
        status: upstream.status,
        headers: passthrough,
    });
}