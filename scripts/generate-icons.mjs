// Generates the PWA icons (192, 512 and apple-touch 180) from the same design
// as src/app/icon.svg: rounded square, blue → emerald gradient, white play
// triangle. Pure Node (zlib) so it needs no image tooling.
//
//   node scripts/generate-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

function renderPng(size) {
    const px = Buffer.alloc(size * size * 4, 0);
    const S = size;

    const clamp01 = (v) => Math.min(1, Math.max(0, v));
    const lerp = (a, b, t) => a + (b - a) * t;

    const set = (x, y, r, g, b, a = 255) => {
        if (x < 0 || y < 0 || x >= S || y >= S) return;
        const i = (y * S + x) * 4;
        const sa = a / 255;
        const da = px[i + 3] / 255;
        const na = sa + da * (1 - sa);
        if (na === 0) return;
        for (let c = 0; c < 3; c++) {
            const src = c === 0 ? r : c === 1 ? g : b;
            px[i + c] = Math.round((src * sa + px[i + c] * da * (1 - sa)) / na);
        }
        px[i + 3] = Math.round(na * 255);
    };

    // Background: rounded square with diagonal gradient (matches icon.svg).
    const pad = Math.round(S * 0.03);
    const rad = S * 0.22;
    for (let y = pad; y < S - pad; y++) {
        for (let x = pad; x < S - pad; x++) {
            const dx = Math.max(pad + rad - x - 0.5, 0, x + 0.5 - (S - pad - rad));
            const dy = Math.max(pad + rad - y - 0.5, 0, y + 0.5 - (S - pad - rad));
            const d = Math.hypot(dx, dy);
            if (d > rad) continue;
            const alpha = Math.round(255 * clamp01(rad - d + 0.5));
            const u = x / S;
            const v = y / S;
            const t = clamp01(u * 0.55 + v * 0.45);
            let r, g, b;
            if (t < 0.55) {
                const k = t / 0.55;
                r = lerp(30, 37, k); g = lerp(58, 99, k); b = lerp(138, 235, k);
            } else {
                const k = (t - 0.55) / 0.45;
                r = lerp(37, 16, k); g = lerp(99, 185, k); b = lerp(235, 129, k);
            }
            set(x, y, r, g, b, alpha);
        }
    }

    // White play triangle (same proportions as the SVG).
    const ax = S * 0.70, ay = S * 0.50;
    const bx = S * 0.40, by = S * 0.31;
    const cx = S * 0.40, cy = S * 0.69;
    const inside = (x, y) => {
        const s1 = (x - bx) * (ay - by) - (ax - bx) * (y - by);
        const s2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
        const s3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
        const neg = s1 < 0 || s2 < 0 || s3 < 0;
        const pos = s1 > 0 || s2 > 0 || s3 > 0;
        return !(neg && pos);
    };
    for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
            if (inside(x + 0.5, y + 0.5)) set(x, y, 255, 255, 255, 255);
        }
    }

    // PNG encode (8-bit RGBA).
    let table = null;
    const crc32 = (buf) => {
        if (!table) {
            table = new Int32Array(256);
            for (let n = 0; n < 256; n++) {
                let c = n;
                for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
                table[n] = c;
            }
        }
        let c = -1;
        for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
        return c ^ -1;
    };
    const chunk = (type, data) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(body) >>> 0);
        return Buffer.concat([len, body, crc]);
    };
    const raw = Buffer.alloc(S * (1 + S * 4));
    for (let y = 0; y < S; y++) {
        raw[y * (1 + S * 4)] = 0;
        px.copy(raw, y * (1 + S * 4) + 1, y * S * 4, (y + 1) * S * 4);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(S, 0);
    ihdr.writeUInt32BE(S, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', deflateSync(raw, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

const outputs = [
    ['public/icon-192.png', 192],
    ['public/icon-512.png', 512],
    ['public/apple-touch-icon.png', 180],
];
for (const [path, size] of outputs) {
    writeFileSync(path, renderPng(size));
    console.log('wrote', path, size + 'x' + size);
}
