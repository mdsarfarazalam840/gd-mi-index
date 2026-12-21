import { NextRequest, NextResponse } from 'next/server';
import { driveClient } from '@/lib/google-drive';
import { verifyShareToken } from '@/lib/share';
import { clientKey, rateLimit, tooManyRequests } from '@/lib/rate-limit';

export const runtime = 'edge';

// Public but token-authenticated byte proxy for a shared file. Deliberately
// mirrors /api/stream (range support, streaming body, no buffering) with the
// signed token in place of the access cookie.
const SHARE_STREAM_LIMIT = 300; // requests per minute per IP

const EXTENSION_MIME_MAP: Record<string, string> = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mkv: 'video/x-matroska',
    webm: 'video/webm',
    avi: 'video/x-msvideo',
    mov: 'video/quicktime',
    mpg: 'video/mpeg',
    mpeg: 'video/mpeg',
    ts: 'video/mp2t',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    pdf: 'application/pdf',
};

function resolveMimeType(filename: string, driveMime: string | undefined): string {
    if (driveMime && driveMime !== 'application/octet-stream') return driveMime;
    const ext = filename.split('.').pop()?.toLowerCase() || '';
    return EXTENSION_MIME_MAP[ext] || driveMime || 'application/octet-stream';
}

async function unauthorized(reason: string) {
    const status = reason === 'expired' ? 410 : reason === 'disabled' ? 503 : 403;
    const message =
        reason === 'expired'
            ? 'This share link has expired.'
            : reason === 'disabled'
                ? 'Sharing is disabled on this site.'
                : 'This share link is not valid.';
    return new NextResponse(message, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function HEAD(request: NextRequest) {
    const verified = await verifyShareToken(request.nextUrl.searchParams.get('token'));
    if (!verified.ok) return unauthorized(verified.reason);

    const file = await driveClient.getFile(verified.share.fileId);
    if (!file) return new NextResponse(null, { status: 404 });

    const headers = new Headers();
    headers.set('Content-Type', resolveMimeType(file.name, file.mimeType));
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Cache-Control', 'private, max-age=0, no-store');
    if (file.size) headers.set('Content-Length', file.size);
    return new NextResponse(null, { status: 200, headers });
}

export async function GET(request: NextRequest) {
    const { ok, retryAfter } = rateLimit(clientKey(request, 'share-stream'), SHARE_STREAM_LIMIT);
    if (!ok) return tooManyRequests(retryAfter);

    const verified = await verifyShareToken(request.nextUrl.searchParams.get('token'));
    if (!verified.ok) return unauthorized(verified.reason);

    const fileId = verified.share.fileId;
    const range = request.headers.get('range');

    try {
        const upstream = await driveClient.getFileStream(fileId, range || undefined);
        if (!upstream.ok && upstream.status !== 206) {
            console.error('Share stream upstream error:', upstream.status);
            return new NextResponse('Upstream error', { status: upstream.status >= 500 ? 502 : upstream.status });
        }

        let contentType = upstream.headers.get('content-type') || '';
        if (!contentType.startsWith('video/') && !contentType.startsWith('audio/') && !contentType.startsWith('image/')) {
            const file = await driveClient.getFile(fileId);
            contentType = resolveMimeType(file?.name || '', file?.mimeType || contentType);
        }

        const headers = new Headers();
        headers.set('Content-Type', contentType);
        headers.set('Accept-Ranges', 'bytes');
        // A token can expire at any moment; do not let intermediaries cache bytes.
        headers.set('Cache-Control', 'private, max-age=0, no-store');
        headers.set('Content-Encoding', 'identity');
        headers.set('X-Content-Type-Options', 'nosniff');

        const contentRange = upstream.headers.get('content-range');
        if (contentRange) headers.set('Content-Range', contentRange);

        const upstreamLength = upstream.headers.get('content-length');
        if (upstreamLength) {
            headers.set('Content-Length', upstreamLength);
        } else if (upstream.status === 206 && contentRange) {
            const match = contentRange.match(/bytes\s+(\d+)-(\d+)\//);
            if (match) headers.set('Content-Length', String(parseInt(match[2]) - parseInt(match[1]) + 1));
        }

        const status = range && upstream.status === 206 ? 206 : upstream.status === 200 ? 200 : upstream.status;
        return new NextResponse(upstream.body, { status, headers });
    } catch (error) {
        console.error('Share stream error:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
