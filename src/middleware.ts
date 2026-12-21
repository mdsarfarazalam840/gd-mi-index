import { NextRequest, NextResponse } from 'next/server';
import { ACCESS_COOKIE, accessGateEnabled, isValidAccessToken } from '@/lib/access';

// Middleware runs on the edge runtime by default; no runtime export needed.

// Gate every page and API route behind the access cookie when SITE_PASSWORD
// is configured. Unset = open access (local dev).
export async function middleware(request: NextRequest) {
    if (!accessGateEnabled()) return NextResponse.next();

    const { pathname } = request.nextUrl;

    // The unlock page, the login endpoint and the liveness probe stay reachable.
    if (pathname === '/unlock' || pathname === '/api/access' || pathname === '/api/health') {
        return NextResponse.next();
    }

    // Signed share links carry their own expiring token. Only the public
    // viewer page and its token-authenticated byte endpoints bypass the cookie
    // gate — creating links (POST /api/share) stays behind it.
    if (
        pathname.startsWith('/s/') ||
        pathname === '/api/share/stream' ||
        pathname === '/api/share/download'
    ) {
        return NextResponse.next();
    }

    const token = request.cookies.get(ACCESS_COOKIE)?.value;
    if (await isValidAccessToken(token)) return NextResponse.next();

    // API callers get a clean 401 instead of an HTML redirect.
    if (pathname.startsWith('/api/')) {
        return NextResponse.json({ success: false, error: 'Unauthorized', needsAccess: true }, { status: 401 });
    }

    const url = request.nextUrl.clone();
    url.pathname = '/unlock';
    // Drop the original query from /unlock itself and carry it inside `next`,
    // so a shared deep link like /?watch=550&type=movie still works after
    // unlocking.
    url.search = '';
    url.searchParams.set('next', pathname + (request.nextUrl.search || ''));
    return NextResponse.redirect(url);
}

export const config = {
    // Skip Next internals, static assets and the PWA files (manifest, service
    // worker, icons) — browsers fetch those before unlocking; everything else
    // is gated.
    matcher: [
        '/((?!_next/static|_next/image|favicon.ico|icon.svg|icon-192.png|icon-512.png|apple-touch-icon.png|manifest.webmanifest|sw.js|libass/|subtitles-octopus).*)',
    ],
};
