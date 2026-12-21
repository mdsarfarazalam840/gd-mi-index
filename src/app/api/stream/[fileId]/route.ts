import { NextRequest, NextResponse } from 'next/server';
import { driveClient } from '@/lib/google-drive';
import { clientKey, rateLimit, tooManyRequests } from '@/lib/rate-limit';

// Edge runtime: byte-proxying is pure I/O, so the 10ms CPU limit is never hit
// and next-on-pages can deploy every route.
export const runtime = 'edge';

// Generous per-IP cap: a seeking player makes bursts of Range requests.
const STREAM_LIMIT = 600; // requests per minute per IP

const EXTENSION_MIME_MAP: Record<string, string> = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mkv: 'video/x-matroska',
    webm: 'video/webm',
    avi: 'video/x-msvideo',
    mov: 'video/quicktime',
    wmv: 'video/x-ms-wmv',
    flv: 'video/x-flv',
    mpg: 'video/mpeg',
    mpeg: 'video/mpeg',
    ts: 'video/mp2t',
    m2ts: 'video/mp2t',
    '3gp': 'video/3gpp',
    ogv: 'video/ogg',
    vob: 'video/dvd',
    divx: 'video/divx',
    rm: 'application/vnd.rn-realmedia',
    rmvb: 'application/vnd.rn-realmedia-vbr',
    asf: 'video/x-ms-asf',
    f4v: 'video/mp4',
    hevc: 'video/mp4',
    mts: 'video/mp2t',
};

function resolveMimeType(filename: string, driveMime: string | undefined): string {
    if (driveMime && driveMime.startsWith('video/')) return driveMime;
    const ext = filename.split('.').pop()?.toLowerCase() || '';
    return EXTENSION_MIME_MAP[ext] || driveMime || 'video/mp4';
}

export async function HEAD(
    request: NextRequest,
    { params }: { params: Promise<{ fileId: string }> }
) {
    try {
        const { fileId } = await params;
        if (!fileId) {
            return new NextResponse(null, { status: 400 });
        }

        const file = await driveClient.getFile(fileId);
        if (!file) {
            return new NextResponse(null, { status: 404 });
        }

        const headers = new Headers();
        headers.set('Content-Type', resolveMimeType(file.name, file.mimeType));
        headers.set('Accept-Ranges', 'bytes');
        // One Drive file id maps to immutable bytes: let the CDN answer
        // metadata probes for a year instead of hitting this function.
        headers.set('Cache-Control', 'public, max-age=3600, s-maxage=31536000, immutable');
        if (file.size) {
            headers.set('Content-Length', file.size);
        }

        return new NextResponse(null, { status: 200, headers });
    } catch {
        return new NextResponse(null, { status: 500 });
    }
}

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ fileId: string }> }
) {
    const { ok, retryAfter } = rateLimit(clientKey(request, 'stream'), STREAM_LIMIT);
    if (!ok) return tooManyRequests(retryAfter);

    try {
        const { fileId } = await params;

        if (!fileId) {
            return new NextResponse('File ID is required', { status: 400 });
        }

        const range = request.headers.get('range');

        // Start the byte fetch immediately. The file metadata call is no longer
        // on the critical path: Drive's content response already carries the
        // Content-Type, Content-Length and (for ranges) Content-Range. Range
        // requests happen in bursts while seeking, so saving that extra Google
        // round trip per request is what makes seeking feel instant.
        const upstream = await driveClient.getFileStream(fileId, range || undefined);

        if (!upstream.ok && upstream.status !== 206) {
            console.error('Upstream Drive error:', upstream.status);
            return new NextResponse('Upstream error', { status: upstream.status >= 500 ? 502 : upstream.status });
        }

        let contentType = upstream.headers.get('content-type') || '';
        if (!contentType.startsWith('video/')) {
            // Drive answers with application/octet-stream for some files: fall
            // back to the metadata (cached in this isolate / edge) to resolve
            // the real type from the file name.
            const file = await driveClient.getFile(fileId);
            contentType = resolveMimeType(file?.name || '', file?.mimeType || contentType);
        }

        const headers = new Headers();
        headers.set('Content-Type', contentType);
        headers.set('Accept-Ranges', 'bytes');
        // Drive bytes never change for a given file id, so the CDN may keep
        // them: repeat seeks and replays are served from the edge, not Drive.
        headers.set('Cache-Control', 'public, max-age=3600, s-maxage=31536000, immutable');
        headers.set('Content-Encoding', 'identity');

        const contentRange = upstream.headers.get('content-range');
        if (contentRange) {
            headers.set('Content-Range', contentRange);
        }

        const upstreamLength = upstream.headers.get('content-length');
        if (upstreamLength) {
            headers.set('Content-Length', upstreamLength);
        } else if (upstream.status === 206 && contentRange) {
            const match = contentRange.match(/bytes\s+(\d+)-(\d+)\//);
            if (match) {
                headers.set('Content-Length', String(parseInt(match[2]) - parseInt(match[1]) + 1));
            }
        }

        const status = range && upstream.status === 206 ? 206 : (upstream.status === 200 ? 200 : upstream.status);

        return new NextResponse(upstream.body, {
            status,
            headers,
        });

    } catch (error: any) {
        console.error('Error streaming file:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
