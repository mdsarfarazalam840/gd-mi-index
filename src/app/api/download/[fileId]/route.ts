import { NextRequest, NextResponse } from 'next/server';
import { driveClient } from '@/lib/google-drive';
import { clientKey, rateLimit, tooManyRequests } from '@/lib/rate-limit';

export const runtime = 'edge';

const DOWNLOAD_LIMIT = 60; // requests per minute per IP

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ fileId: string }> }
) {
    const { ok, retryAfter } = rateLimit(clientKey(request, 'download'), DOWNLOAD_LIMIT);
    if (!ok) return tooManyRequests(retryAfter);

    try {
        const { fileId } = await params;

        if (!fileId) {
            return new NextResponse('File ID is required', { status: 400 });
        }

        // Get file details to access mimeType, size, and name
        const file = await driveClient.getFile(fileId);
        if (!file) {
            return new NextResponse('File not found', { status: 404 });
        }

        // Get the stream from Google Drive (raw fetch Response)
        const upstream = await driveClient.getFileStream(fileId);

        // Create headers
        const headers = new Headers();
        headers.set('Content-Type', file.mimeType || 'application/octet-stream');
        if (file.size) {
            headers.set('Content-Length', file.size);
        }

        // Force download with Content-Disposition.
        // filename*= carries the full UTF-8 name (RFC 5987, percent-encoded).
        // The legacy filename= fallback must be a bare quoted-string, so strip
        // anything that could break out of the quotes or inject a header
        // (quotes, backslashes, CR/LF, control chars) from the untrusted name.
        const safeFileName = encodeURIComponent(file.name).replace(/['()]/g, escape).replace(/\*/g, '%2A');
        const asciiFallback = file.name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
        headers.set('Content-Disposition', `attachment; filename="${asciiFallback}"; filename*=UTF-8''${safeFileName}`);

        // Forward the upstream body (Web ReadableStream) directly
        return new NextResponse(upstream.body, {
            status: 200,
            headers,
        });

    } catch (error: any) {
        console.error('Error downloading file:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
