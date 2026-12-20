// Server-side helpers for talking to the frameX TV API.
// Host rotation + short-lived response cache; the browser never hits the
// upstream host directly, so no CORS surface is exposed to the client.

// Mirrors published by framextv.app's own config (api.framextv.app first).
// Stream lookups are NOT resolved here any more — see the note below and the
// embed player in FramexPlayer.tsx.
export const FRAMEX_API_HOSTS = [
    'https://api.framextv.app',
    'https://api.framextv.fun',
    'https://api.framextv.tech',
    'https://api.framextv.xyz',
    'https://api.framextv.cc',
    'https://api.framextv.pro',
] as const;

type CacheEntry = { body: string; status: number; contentType: string; expires: number };

const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 200;
const cache = new Map<string, CacheEntry>();

function cacheGet(key: string): CacheEntry | null {
    const hit = cache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expires) {
        cache.delete(key);
        return null;
    }
    return hit;
}

function cacheSet(key: string, entry: CacheEntry): void {
    if (cache.size >= CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, entry);
}

export interface FramexFetchResult {
    body: string;
    status: number;
    contentType: string;
}

/**
 * GET a frameX API path, rotating across mirrors until one answers.
 * `path` must not start with a slash (e.g. `stream`, `tv/1396/season/1`).
 */
export async function framexGet(
    path: string,
    search: string,
    options: { signal?: AbortSignal; cacheTtlMs?: number } = {}
): Promise<FramexFetchResult> {
    const query = search.startsWith('?') ? search : search ? `?${search}` : '';
    const cacheKey = `${path}${query}`;
    const ttl = options.cacheTtlMs ?? CACHE_TTL_MS;

    if (ttl > 0) {
        const cached = cacheGet(cacheKey);
        if (cached) return { body: cached.body, status: cached.status, contentType: cached.contentType };
    }

    let lastError: unknown = null;

    for (const host of FRAMEX_API_HOSTS) {
        const target = `${host}/api/${path}${query}`;
        try {
            const response = await fetch(target, {
                signal: options.signal,
                headers: {
                    Accept: 'application/json',
                    'User-Agent': 'gd-index/framex-bridge',
                },
                // Playlists go stale fast; streaming responses are not cached here.
                cache: 'no-store',
            });

            const contentType = response.headers.get('content-type') || 'application/json';
            const body = await response.text();

            if (response.status >= 500) {
                lastError = new Error(`upstream ${response.status}`);
                continue;
            }

            if (ttl > 0 && response.ok) {
                cacheSet(cacheKey, { body, status: response.status, contentType, expires: Date.now() + ttl });
            }

            return { body, status: response.status, contentType };
        } catch (error) {
            lastError = error;
        }
    }

    throw lastError instanceof Error ? lastError : new Error('all mirrors unreachable');
}

/** Strip hop-by-hop + encoding headers we must not forward verbatim. */
export function cleanUpstreamHeaders(headers: Headers): Headers {
    const out = new Headers();
    headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (lower === 'content-encoding' || lower === 'content-length' || lower === 'transfer-encoding') return;
        if (lower === 'connection' || lower === 'keep-alive') return;
        out.set(key, value);
    });
    return out;
}