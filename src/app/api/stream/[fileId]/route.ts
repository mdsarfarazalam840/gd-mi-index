import { NextRequest, NextResponse } from 'next/server';
import { driveClient } from '@/lib/google-drive';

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
        headers.set('Cache-Control', 'private, no-store');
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
    try {
        const { fileId } = await params;

        if (!fileId) {
            return new NextResponse('File ID is required', { status: 400 });
        }

        const file = await driveClient.getFile(fileId);
        if (!file) {
            return new NextResponse('File not found', { status: 404 });
        }

        const range = request.headers.get('range');

        const upstream = await driveClient.getFileStream(fileId, range || undefined);

        if (!upstream.ok && upstream.status !== 206) {
            console.error('Upstream Drive error:', upstream.status);
            return new NextResponse('Upstream error', { status: upstream.status >= 500 ? 502 : upstream.status });
        }

        const headers = new Headers();
        headers.set('Content-Type', resolveMimeType(file.name, file.mimeType));
        headers.set('Accept-Ranges', 'bytes');
        headers.set('Cache-Control', 'private, no-store');
        headers.set('Content-Encoding', 'identity');

        const contentRange = upstream.headers.get('content-range');
        if (contentRange) {
            headers.set('Content-Range', contentRange);
        }

        if (upstream.status === 206 && contentRange) {
            const match = contentRange.match(/bytes\s+(\d+)-(\d+)\//);
            if (match) {
                headers.set('Content-Length', String(parseInt(match[2]) - parseInt(match[1]) + 1));
            }
        } else if (!range && file.size) {
            headers.set('Content-Length', file.size);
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
