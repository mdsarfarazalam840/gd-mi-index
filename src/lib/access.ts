// Access gate helpers (Web Crypto only, so this runs on the edge runtime).
//
// The app is private by default: when SITE_PASSWORD is set, every page and API
// route requires a signed session cookie. With SITE_PASSWORD unset the gate is
// disabled (open access), which is the current local-dev behavior.
//
// Cookie value: `${expiresAtMs}.${base64url(HMAC-SHA256(expiresAtMs))}`
// The HMAC key is SHA-256("gd_index_access:" + SITE_PASSWORD) rather than the
// raw password, so the password itself never enters the key schedule and the
// key is always a fixed 32 bytes. Changing SITE_PASSWORD invalidates every
// existing session.

export const ACCESS_COOKIE = 'gd_access';
export const ACCESS_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

function base64url(bytes: ArrayBuffer): string {
    const bin = String.fromCharCode(...new Uint8Array(bytes));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(value: string): Promise<ArrayBuffer> {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
}

async function sign(secret: string, payload: string): Promise<string> {
    const keyBytes = await sha256(`gd_index_access:${secret}`);
    const key = await crypto.subtle.importKey(
        'raw',
        keyBytes,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
    return base64url(signature);
}

/** True when the gate is configured (a password is set). */
export function accessGateEnabled(): boolean {
    return Boolean(process.env.SITE_PASSWORD);
}

/**
 * Constant-time comparison of two secrets. Both sides are hashed first so the
 * comparison is over equal-length 32-byte digests — the length of the configured
 * password (and of a guess) is not observable from timing or the early return.
 */
export async function safeEqual(a: string, b: string): Promise<boolean> {
    const [digestA, digestB] = await Promise.all([sha256(a), sha256(b)]);
    const bytesA = new Uint8Array(digestA);
    const bytesB = new Uint8Array(digestB);
    let diff = 0;
    for (let i = 0; i < bytesA.length; i++) diff |= bytesA[i] ^ bytesB[i];
    return diff === 0;
}

export async function createAccessToken(): Promise<string> {
    const secret = process.env.SITE_PASSWORD;
    if (!secret) throw new Error('SITE_PASSWORD is not configured');
    const expiresAt = Date.now() + ACCESS_MAX_AGE_SECONDS * 1000;
    const payload = String(expiresAt);
    return `${payload}.${await sign(secret, payload)}`;
}

export async function isValidAccessToken(token: string | undefined | null): Promise<boolean> {
    const secret = process.env.SITE_PASSWORD;
    if (!secret) return true; // gate disabled
    if (!token) return false;

    const [payload, signature] = token.split('.');
    if (!payload || !signature) return false;

    const expiresAt = Number(payload);
    if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return false;

    const expected = await sign(secret, payload);
    return safeEqual(expected, signature);
}
