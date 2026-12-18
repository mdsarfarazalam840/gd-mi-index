import { NextRequest, NextResponse } from 'next/server';
import { framexGet } from '@/lib/framex-server';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

// ---------------------------------------------------------------------------
// Same-origin bridge for the frameX TV JSON API.
//
// The browser never talks to api.framextv.* directly: mirror rotation, cache
// warming and header normalisation all live here, which keeps the client free
// of cross-origin traffic and provider-specific quirks.
//
//   /api/framex/stream?id=550&type=movie&provider=titan
//   /api/framex/trending?page=1
//   /api/framex/search?q=dune&page=2
//   /api/framex/meta?id=1396&type=tv&season=2&episode=5
//   /api/framex/subtitles?id=550&type=movie
//   /api/framex/tv/1396
//   /api/framex/tv/1396/season/2
//   /api/framex/providers
//   /api/framex/stream/check?id=550&type=movie&provider=titan
// ---------------------------------------------------------------------------

async function proxy(request: NextRequest, path: string) {
    const search = request.nextUrl.search.replace(/^\?/, '');

    try {
        const result = await framexGet(path, search, {
            signal: request.signal,
            // Stream lookups expire fast (signed URLs); metadata is stable.
            cacheTtlMs: path.startsWith('stream') ? 0 : 60_000,
        });

        return new NextResponse(result.body, {
            status: result.status,
            headers: {
                'Content-Type': result.contentType,
                'Cache-Control':
                    path.startsWith('stream')
                        ? 'no-store'
                        : 'public, s-maxage=60, stale-while-revalidate=300',
            },
        });
    } catch (error) {
        return NextResponse.json(
            {
                success: false,
                error: error instanceof Error ? error.message : 'frameX upstream unreachable',
            },
            { status: 502 }
        );
    }
}

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ path: string[] }> }
) {
    const { path } = await params;
    if (!path || path.length === 0) {
        return NextResponse.json({ success: false, error: 'missing frameX endpoint' }, { status: 400 });
    }
    return proxy(request, path.join('/'));
}
