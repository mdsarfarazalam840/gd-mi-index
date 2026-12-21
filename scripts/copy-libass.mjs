// Vendor the libass-wasm runtime assets into public/ so they can be served
// same-origin as static files.
//
// SubtitlesOctopus (Phase 7b) spins up a Web Worker that fetches its own .wasm.
// The worker + wasm therefore have to live at a stable, same-origin URL — they
// cannot be bundled through webpack. We copy them out of node_modules on
// install/build. public/libass/ is gitignored (regenerated, not source).
//
// Runs on postinstall + prebuild + predev; idempotent.

import { mkdirSync, copyFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

const srcDir = join(root, 'node_modules', 'libass-wasm', 'dist', 'js');
const destDir = join(root, 'public', 'libass');

// Legacy (asm.js) worker is ~4.8 MB; include it so browsers without WASM still
// render subtitles. Skip its data file only if absent.
const files = [
    'subtitles-octopus-worker.js',
    'subtitles-octopus-worker.wasm',
    'subtitles-octopus-worker-legacy.js',
];

if (!existsSync(srcDir)) {
    console.warn('[copy-libass] libass-wasm not installed yet; skipping. (Runs again on next install/build.)');
    process.exit(0);
}

mkdirSync(destDir, { recursive: true });

let copied = 0;
for (const name of files) {
    const from = join(srcDir, name);
    const to = join(destDir, name);
    if (!existsSync(from)) {
        // legacy worker is optional depending on package version
        if (name.includes('legacy')) continue;
        console.warn(`[copy-libass] missing source: ${name} — skipping`);
        continue;
    }
    // Skip copy if destination is already up to date (same size).
    if (existsSync(to) && statSync(to).size === statSync(from).size) {
        copied++;
        continue;
    }
    copyFileSync(from, to);
    copied++;
}

console.log(`[copy-libass] ${copied} libass asset(s) ready in public/libass/`);
