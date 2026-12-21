import { NextRequest, NextResponse } from 'next/server';
import { driveClient } from '@/lib/google-drive';
import { verifyShareToken } from '@/lib/share';
import { clientKey, rateLimit, tooManyRequests } from '@/lib/rate-limit';

export const runtime = 'edge';

const SHARE_DOWNLOAD_LIMIT = 60; // per minute per IP

async function unauthorized(reason: string) {
    const status = reason === 'expired' ? 410 : reason === 'disabled' ? 503 : 403;
    return new NextResponse(status === 410 ? 'This share link has expired.' : 'This share link is not valid.', {
        status,
        headers: { 'Cache-Control': 'no-store' },
    });
}

export async function GET(request: NextRequest) {
    const { ok, retryAfter } = rateLimit(clientKey(request, 'share-download'), SHARE_DOWNLOAD_LIMIT);
    if (!ok) return tooManyRequests(retryAfter);

    const verified = await verifyShareToken(request.nextUrl.searchParams.get('token'));
    if (!verified.ok) return unauthorized(verified.reason);

    try {
        const file = await driveClient.getFile(verified.share.fileId);
        if (!file) return new NextResponse('File not found', { status: 404 });

        const upstream = await driveClient.getFileStream(verified.share.fileId);

        const headers = new Headers();
        headers.set('Content-Type', file.mimeType || 'application/octet-stream');
        headers.set('Cache-Control', 'private, max-age=0, no-store');
        headers.set('X-Content-Type-Options', 'nosniff');
        if (file.size) headers.set('Content-Length', file.size);

        // Same RFC 5987 handling as /api/download: strip anything that could
        // break out of the quoted filename or inject a header.
        const safeFileName = encodeURIComponent(file.name).replace(/['()]/g, escape).replace(/\*/g, '%2A');
        const asciiFallback = file.name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
        headers.set('Content-Disposition', `attachment; filename="${asciiFallback}"; filename*=UTF-8''${safeFileName}`);

        return new NextResponse(upstream.body, { status: 200, headers });
    } catch (error) {
        console.error('Share download error:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
