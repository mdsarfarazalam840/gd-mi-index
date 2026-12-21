import { NextRequest, NextResponse } from 'next/server';
import {
    ACCESS_COOKIE,
    ACCESS_MAX_AGE_SECONDS,
    accessGateEnabled,
    createAccessToken,
    isValidAccessToken,
    safeEqual,
} from '@/lib/access';
import { clientKey, rateLimit } from '@/lib/rate-limit';

export const runtime = 'edge';

// Password attempts allowed per IP per minute. Ten is far above what a person
// typing a wrong password needs and far below what guessing a long password
// would require.
const ACCESS_ATTEMPTS_PER_MINUTE = 10;

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * POST /api/access   { password }  -> sets the access cookie
 * DELETE /api/access              -> clears it (logout)
 * GET    /api/access              -> { enabled, authenticated }
 */
export async function GET(request: NextRequest) {
    const token = request.cookies.get(ACCESS_COOKIE)?.value;
    return NextResponse.json(
        {
            enabled: accessGateEnabled(),
            authenticated: await isValidAccessToken(token),
        },
        { headers: NO_STORE }
    );
}

export async function POST(request: NextRequest) {
    if (!accessGateEnabled()) {
        return NextResponse.json({ success: true, message: 'Access gate disabled' }, { headers: NO_STORE });
    }

    const { ok, retryAfter } = rateLimit(clientKey(request, 'access'), ACCESS_ATTEMPTS_PER_MINUTE);
    if (!ok) {
        return NextResponse.json(
            { success: false, error: 'Too many attempts. Please wait a moment and try again.' },
            {
                status: 429,
                headers: { ...NO_STORE, 'Retry-After': String(retryAfter) },
            }
        );
    }

    let password = '';
    try {
        const body = await request.json();
        password = typeof body?.password === 'string' ? body.password : '';
    } catch {
        return NextResponse.json({ success: false, error: 'Invalid body' }, { status: 400, headers: NO_STORE });
    }

    // Constant-time comparison of the supplied password and the configured one.
    if (!(await safeEqual(password, process.env.SITE_PASSWORD || ''))) {
        return NextResponse.json({ success: false, error: 'Wrong password' }, { status: 401, headers: NO_STORE });
    }

    const response = NextResponse.json({ success: true }, { headers: NO_STORE });
    response.cookies.set(ACCESS_COOKIE, await createAccessToken(), {
        httpOnly: true,
        sameSite: 'strict',
        // The site is HTTPS in production; localhost dev stays on http.
        secure: request.nextUrl.protocol === 'https:',
        path: '/',
        maxAge: ACCESS_MAX_AGE_SECONDS,
    });
    return response;
}

export async function DELETE() {
    const response = NextResponse.json({ success: true }, { headers: NO_STORE });
    response.cookies.set(ACCESS_COOKIE, '', { path: '/', maxAge: 0 });
    return response;
}
