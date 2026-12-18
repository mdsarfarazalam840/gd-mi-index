// Best-effort, per-isolate in-memory rate limiter.
//
// Workers isolates are ephemeral, so counters reset when an isolate dies and
// are not shared across isolates - this is a cheap abuse damper, not a hard
// quota. No KV/DO binding is required, so it works on the free plan. Caps are
// deliberately generous so normal video seeking is never throttled.

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_KEYS = 10_000;

export function rateLimit(
    key: string,
    limit: number,
    windowMs: number = 60_000
): { ok: boolean; retryAfter: number } {
    const now = Date.now();
    let bucket = buckets.get(key);

    if (!bucket || now > bucket.resetAt) {
        if (buckets.size >= MAX_KEYS) {
            for (const [k, b] of buckets) {
                if (now > b.resetAt) buckets.delete(k);
            }
            if (buckets.size >= MAX_KEYS) buckets.clear();
        }
        bucket = { count: 0, resetAt: now + windowMs };
        buckets.set(key, bucket);
    }

    bucket.count += 1;

    if (bucket.count > limit) {
        return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
    }
    return { ok: true, retryAfter: 0 };
}

export function clientKey(request: Request, scope: string): string {
    const ip =
        request.headers.get('cf-connecting-ip') ||
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        'unknown';
    return `${scope}:${ip}`;
}

export function tooManyRequests(retryAfter: number): Response {
    return new Response('Too many requests', {
        status: 429,
        headers: { 'Retry-After': String(retryAfter) },
    });
}
