import { NextRequest, NextResponse } from 'next/server';
import {
    ACCESS_COOKIE,
    ACCESS_MAX_AGE_SECONDS,
    accessGateEnabled,
    createAccessToken,
    isValidAccessToken,
    safeEqual,
} from '@/lib/access';

export const runtime = 'edge';

/**
 * POST /api/access   { password }  -> sets the access cookie
 * DELETE /api/access              -> clears it (logout)
 * GET    /api/access              -> { enabled, authenticated }
 */
export async function GET(request: NextRequest) {
    const token = request.cookies.get(ACCESS_COOKIE)?.value;
    return NextResponse.json({
        enabled: accessGateEnabled(),
        authenticated: await isValidAccessToken(token),
    });
}

export async function POST(request: NextRequest) {
    if (!accessGateEnabled()) {
        return NextResponse.json({ success: true, message: 'Access gate disabled' });
    }

    let password = '';
    try {
        const body = await request.json();
        password = typeof body?.password === 'string' ? body.password : '';
    } catch {
        return NextResponse.json({ success: false, error: 'Invalid body' }, { status: 400 });
    }

    // Simple delay-free constant comparison; the password is a shared secret,
    // not a per-user credential, so this is proportionate.
    if (!safeEqual(password, process.env.SITE_PASSWORD || '')) {
        return NextResponse.json({ success: false, error: 'Wrong password' }, { status: 401 });
    }

    const response = NextResponse.json({ success: true });
    response.cookies.set(ACCESS_COOKIE, await createAccessToken(), {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: ACCESS_MAX_AGE_SECONDS,
    });
    return response;
}

export async function DELETE() {
    const response = NextResponse.json({ success: true });
    response.cookies.set(ACCESS_COOKIE, '', { path: '/', maxAge: 0 });
    return response;
}
