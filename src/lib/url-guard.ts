// SSRF guard for routes that fetch a caller-supplied URL server-side
// (/api/framex/relay, /api/framex/subtitle).
//
// The relay must reach arbitrary provider CDNs, so a strict allowlist would
// break playback. Instead block the dangerous classes: non-http(s) schemes and
// loopback / private / link-local hosts (cloud metadata endpoints, internal
// services).

const BLOCKED_HOST_PATTERNS: RegExp[] = [
    /^localhost$/i,
    /^127\./,
    /^10\./,
    /^192\.168\./,
    /^169\.254\./, // link-local incl. cloud metadata 169.254.169.254
    /^172\.(1[6-9]|2\d|3[01])\./,
    /^0\./,
    /^\[?::1\]?$/i,
    /^\[?fd[0-9a-f]{2}:/i, // IPv6 unique-local
    /^\[?fe80:/i, // IPv6 link-local
    /\.internal$/i,
    /\.local$/i,
];

export function isUnsafeUpstream(url: URL): boolean {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return true;
    const host = url.hostname.toLowerCase();
    return BLOCKED_HOST_PATTERNS.some((re) => re.test(host));
}
