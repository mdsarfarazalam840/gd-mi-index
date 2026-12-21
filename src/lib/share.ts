// Signed, expiring share links for a single Drive file.
//
// Token format: <fileId>.<expiryEpochSeconds>.<signature>
//   signature = base64url(HMAC-SHA256(key, "<fileId>.<expiry>"))
//   key       = SHA-256("gd_share:" + secret)
// The secret is SHARE_SECRET if set, otherwise SITE_PASSWORD. Rotating either
// one invalidates every outstanding link at once.
//
// Drive file ids are URL-safe ([A-Za-z0-9_-]) and never contain a dot, so the
// dot-separated token needs no extra encoding.

export const SHARE_MAX_HOURS = 24 * 30; // 30 days

function base64Url(bytes: Uint8Array): string {
    const bin = String.fromCharCode(...bytes);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(value: string): Promise<ArrayBuffer> {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
}

async function shareKey(secret: string): Promise<CryptoKey> {
    const keyBytes = await sha256(`gd_share:${secret}`);
    return crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

function shareSecret(): string {
    return process.env.SHARE_SECRET || process.env.SITE_PASSWORD || '';
}

/** True when share links can be created/verified (a secret is configured). */
export function sharingEnabled(): boolean {
    return Boolean(shareSecret());
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
    const [digestA, digestB] = await Promise.all([sha256(a), sha256(b)]);
    const bytesA = new Uint8Array(digestA);
    const bytesB = new Uint8Array(digestB);
    let diff = 0;
    for (let i = 0; i < bytesA.length; i++) diff |= bytesA[i] ^ bytesB[i];
    return diff === 0;
}

const FILE_ID_RE = /^[A-Za-z0-9_-]{5,200}$/;

export interface CreatedShare {
    token: string;
    /** Unix epoch seconds. */
    expiresAt: number;
}

export async function createShareToken(fileId: string, hours: number): Promise<CreatedShare | null> {
    const secret = shareSecret();
    if (!secret || !FILE_ID_RE.test(fileId)) return null;

    const clampedHours = Math.max(1 / 60, Math.min(Number.isFinite(hours) ? hours : 24, SHARE_MAX_HOURS));
    const expiresAt = Math.floor(Date.now() / 1000 + clampedHours * 3600);
    const key = await shareKey(secret);
    const payload = `${fileId}.${expiresAt}`;
    const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
    return { token: `${payload}.${base64Url(new Uint8Array(signature))}`, expiresAt };
}

export interface VerifiedShare {
    fileId: string;
    expiresAt: number;
}

export type ShareFailure = 'disabled' | 'malformed' | 'invalid' | 'expired';

export async function verifyShareToken(
    token: string | null | undefined
): Promise<{ ok: true; share: VerifiedShare } | { ok: false; reason: ShareFailure }> {
    const secret = shareSecret();
    if (!secret) return { ok: false, reason: 'disabled' };
    if (!token) return { ok: false, reason: 'malformed' };

    const parts = token.split('.');
    if (parts.length !== 3) return { ok: false, reason: 'malformed' };

    const [fileId, expRaw, signature] = parts;
    const expiresAt = Number(expRaw);
    if (!FILE_ID_RE.test(fileId) || !Number.isFinite(expiresAt) || expiresAt <= 0) {
        return { ok: false, reason: 'malformed' };
    }

    const key = await shareKey(secret);
    const expectedBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${fileId}.${expiresAt}`));
    const expected = base64Url(new Uint8Array(expectedBuf));
    if (!(await constantTimeEqual(expected, signature))) return { ok: false, reason: 'invalid' };

    if (Date.now() / 1000 > expiresAt) return { ok: false, reason: 'expired' };
    return { ok: true, share: { fileId, expiresAt } };
}
