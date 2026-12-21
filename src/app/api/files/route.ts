import { NextRequest, NextResponse } from 'next/server';
import { driveClient } from '@/lib/google-drive';

export const runtime = 'edge';

// Cache-Control for the listing: short edge/browser TTL with stale-while-revalidate.
const LISTING_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=300';

/** Cloudflare's Cache API (`caches.default`) — undefined outside Workers. */
function edgeCache(): Cache | null {
    try {
        const store = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
        return store?.default ?? null;
    } catch {
        return null;
    }
}

export async function GET(request: NextRequest) {
    const searchParams = request.nextUrl.searchParams;
    const folderId = searchParams.get('folderId') || 'root';

    // A cold isolate otherwise pays a full Drive round-trip for every listing
    // request; the edge cache answers from the colo in a few milliseconds.
    const cache = edgeCache();
    const cacheKey = new Request(
        `https://gd-cache.invalid/api/files?folderId=${encodeURIComponent(folderId)}`,
        { method: 'GET' }
    );

    if (cache) {
        try {
            const hit = await cache.match(cacheKey);
            if (hit) {
                return new NextResponse(hit.body, {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json',
                        'Cache-Control': LISTING_CACHE_CONTROL,
                        'X-Edge-Cache': 'HIT',
                    },
                });
            }
        } catch {
            /* cache read failure is non-fatal */
        }
    }

    try {
        // Walk all Drive pages to get the complete folder listing.
        // Client-side filtering and pagination over the full set ensures
        // filters work from page 1 and the last page is known.
        const allFiles = [];
        let pageToken: string | undefined = undefined;

        do {
            const { files, nextPageToken } = await driveClient.listFiles(folderId, pageToken, 1000);
            allFiles.push(...files);
            pageToken = nextPageToken || undefined;
        } while (pageToken);

        const body = JSON.stringify({
            success: true,
            data: allFiles,
            count: allFiles.length,
        });

        if (cache) {
            try {
                await cache.put(
                    cacheKey,
                    new Response(body, {
                        headers: {
                            'Content-Type': 'application/json',
                            'Cache-Control': 'public, max-age=60',
                        },
                    })
                );
            } catch {
                /* cache write is best-effort */
            }
        }

        return new NextResponse(body, {
            status: 200,
            headers: {
                'Content-Type': 'application/json',
                'Cache-Control': LISTING_CACHE_CONTROL,
                'X-Edge-Cache': cache ? 'MISS' : 'OFF',
            },
        });
    } catch (error: any) {
        console.error('Error fetching files:', error);

        // Check if it's an authentication error
        if (error.message?.includes('No access') || error.code === 401) {
            return NextResponse.json(
                {
                    success: false,
                    error: 'Authentication required',
                    needsAuth: true,
                },
                { status: 401 }
            );
        }

        return NextResponse.json(
            {
                success: false,
                error: error.message || 'Failed to fetch files',
            },
            { status: 500 }
        );
    }
}
