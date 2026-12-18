import { NextRequest, NextResponse } from 'next/server';
import { isUnsafeUpstream } from '@/lib/url-guard';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

// ---------------------------------------------------------------------------
// Subtitle bridge. frameX hands back OpenSubtitles/Stremio links that are
// usually SRT (occasionally WebVTT, sometimes gzip'd). Browsers only accept
// WebVTT text tracks, so we fetch, decompress when needed, and convert.
//
//   /api/framex/subtitle?u=<encoded upstream url>
// ---------------------------------------------------------------------------

const MAX_SUBTITLE_BYTES = 8 * 1024 * 1024;

/** Convert SubRip to WebVTT (timestamp separator + header + cue numbering). */
function srtToVtt(input: string): string {
    const text = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    const body = text
        .replace(/^\s*\d+\s*$/gm, '') // drop cue ordinals
        .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2') // 00:00:00,000 -> 00:00:00.000
        .replace(/[ \t]+$/gm, '')
        .trim();

    return `WEBVTT\n\n${body}\n`;
}

export async function GET(request: NextRequest) {
    const target = request.nextUrl.searchParams.get('u');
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

    let upstream: Response;
    try {
        upstream = await fetch(upstreamUrl.toString(), {
            signal: request.signal,
            redirect: 'follow',
            headers: {
                Accept: '*/*',
                'Accept-Encoding': 'gzip, deflate, br',
                'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
            },
            cache: 'no-store',
        });
    } catch (error) {
        return NextResponse.json(
            { error: error instanceof Error ? error.message : 'subtitle fetch failed' },
            { status: 502 }
        );
    }

    if (!upstream.ok) {
        return new NextResponse(null, { status: upstream.status });
    }

    const buffer = await upstream.arrayBuffer();
    if (buffer.byteLength > MAX_SUBTITLE_BYTES) {
        return NextResponse.json({ error: 'subtitle too large' }, { status: 502 });
    }

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();

    // gzip/deflate payloads (some OpenSubtitles mirrors do this) — undo manually
    // when the runtime didn't already decode for us.
    let bytes = new Uint8Array(buffer);
    const encoding = (upstream.headers.get('content-encoding') || '').toLowerCase();
    const looksGzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    if ((encoding.includes('gzip') || looksGzip) && typeof DecompressionStream !== 'undefined') {
        try {
            const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
            bytes = new Uint8Array(await new Response(stream).arrayBuffer());
        } catch {
            /* fall through with raw bytes */
        }
    }

    const raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/^\uFEFF/, '');

    let vtt: string;
    if (/^\s*WEBVTT/.test(raw) || contentType.includes('vtt')) {
        vtt = raw.startsWith('WEBVTT') ? raw : `WEBVTT\n\n${raw}`;
    } else if (raw.includes('-->')) {
        vtt = srtToVtt(raw);
    } else {
        // Not a cue file we recognise (HTML error page, JSON, empty body).
        return NextResponse.json({ error: 'unrecognised subtitle payload' }, { status: 422 });
    }

    return new NextResponse(vtt, {
        status: 200,
        headers: {
            'Content-Type': 'text/vtt; charset=utf-8',
            'Cache-Control': 'public, max-age=86400',
            'Access-Control-Allow-Origin': '*',
        },
    });
}