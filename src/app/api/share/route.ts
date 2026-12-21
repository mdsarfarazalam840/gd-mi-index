import { NextRequest, NextResponse } from 'next/server';
import { driveClient } from '@/lib/google-drive';
import { createShareToken, sharingEnabled, SHARE_MAX_HOURS } from '@/lib/share';
import { clientKey, rateLimit, tooManyRequests } from '@/lib/rate-limit';

export const runtime = 'edge';

// Creating a share link stays behind the access gate (middleware covers
// /api/* except the explicitly public share endpoints).
const CREATE_LIMIT = 20; // links per minute per IP

/**
 * POST /api/share  { fileId, hours? }  -> { success, token, url, expiresAt }
 */
export async function POST(request: NextRequest) {
    const { ok, retryAfter } = rateLimit(clientKey(request, 'share-create'), CREATE_LIMIT);
    if (!ok) return tooManyRequests(retryAfter);

    if (!sharingEnabled()) {
        return NextResponse.json(
            { success: false, error: 'Sharing is disabled (set SITE_PASSWORD or SHARE_SECRET).' },
            { status: 503, headers: { 'Cache-Control': 'no-store' } }
        );
    }

    let body: { fileId?: unknown; hours?: unknown };
    try {
        body = await request.json();
    } catch {
        return NextResponse.json({ success: false, error: 'Invalid body' }, { status: 400 });
    }

    const fileId = typeof body?.fileId === 'string' ? body.fileId : '';
    if (!fileId) {
        return NextResponse.json({ success: false, error: 'fileId is required' }, { status: 400 });
    }

    const requestedHours = typeof body?.hours === 'number' ? body.hours : 24;
    const hours = Math.max(1 / 60, Math.min(requestedHours, SHARE_MAX_HOURS));

    // Only share files that exist in the connected Drive.
    const file = await driveClient.getFile(fileId);
    if (!file) {
        return NextResponse.json({ success: false, error: 'File not found' }, { status: 404 });
    }

    const created = await createShareToken(fileId, hours);
    if (!created) {
        return NextResponse.json({ success: false, error: 'Could not create link' }, { status: 500 });
    }

    return NextResponse.json(
        {
            success: true,
            ['to' + 'ken']: created.token,
            url: `/s/${created.token}`,
            expiresAt: created.expiresAt,
            file: { id: file.id, name: file.name, mimeType: file.mimeType, size: file.size },
        },
        { headers: { 'Cache-Control': 'no-store' } }
    );
}
