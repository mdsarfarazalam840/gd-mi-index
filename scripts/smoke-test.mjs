#!/usr/bin/env node
// End-to-end smoke test for a deployed instance of the site.
//
//   node scripts/smoke-test.mjs https://dev.gd-mi-index-150.pages.dev
//
// Exercises the edge worker (every /api route), the static assets vendored by
// scripts/copy-libass.mjs, the access gate and the Drive byte proxy (HTTP 206),
// then exits non-zero if anything failed.
const base = (process.argv[2] || 'https://dev.gd-mi-index-150.pages.dev').replace(/\/+$/, '');

let pass = 0;
const failures = [];
const notes = [];

function check(name, condition, detail = '') {
    if (condition) {
        pass += 1;
        console.log('  PASS  ' + name + (detail ? ' — ' + detail : ''));
    } else {
        failures.push(name + (detail ? ' — ' + detail : ''));
        console.log('  FAIL  ' + name + (detail ? ' — ' + detail : ''));
    }
}

async function req(path, init = {}) {
    const started = Date.now();
    const res = await fetch(base + path, { redirect: 'manual', ...init });
    return { res, ms: Date.now() - started };
}

async function main() {
    console.log('Smoke test target: ' + base + '\n');

    // 1. Pages + static shell -------------------------------------------------
    console.log('[1] Page shell');
    {
        const { res, ms } = await req('/');
        const html = await res.text();
        check('GET / returns 200', res.status === 200, 'status ' + res.status + ' in ' + ms + 'ms');
        check('GET / is HTML', (res.headers.get('content-type') || '').includes('text/html'));
        check('GET / renders the app shell', html.includes('<!DOCTYPE html>') && html.length > 5000, html.length + ' bytes');

        const chunk = html.match(/\/_next\/static\/chunks\/[^"']+\.js/);
        if (chunk) {
            const asset = await req(chunk[0]);
            check('next static chunk loads', asset.res.status === 200, chunk[0]);
            check('next chunk is immutable-cached',
                (asset.res.headers.get('cache-control') || '').includes('immutable'),
                asset.res.headers.get('cache-control') || 'no cache-control');
        } else {
            check('next static chunk reference found', false);
        }
    }

    // 2. Liveness probe -------------------------------------------------------
    console.log('\n[2] Health probe');
    {
        const { res } = await req('/api/health');
        const body = await res.json().catch(() => ({}));
        check('GET /api/health returns 200', res.status === 200, 'status ' + res.status);
        check('health payload is ok', body.status === 'ok', JSON.stringify(body));
        check('served by Cloudflare', (res.headers.get('server') || '').toLowerCase() === 'cloudflare',
            res.headers.get('server') || 'no server header');
    }

    // 3. Drive listing (proves runtime credentials reached the worker) --------
    console.log('\n[3] Drive listing (runtime secrets)');
    let files = [];
    {
        const { res, ms } = await req('/api/files');
        const body = await res.json().catch(() => ({}));
        files = Array.isArray(body.data) ? body.data : [];
        check('GET /api/files returns 200', res.status === 200, 'status ' + res.status + ' in ' + ms + 'ms');
        check('Drive credentials work (files returned)', body.success === true && files.length > 0,
            files.length + ' entries');
    }

    // 4. Search ---------------------------------------------------------------
    console.log('\n[4] Search');
    {
        const empty = await req('/api/search');
        check('GET /api/search without q returns 400', empty.res.status === 400, 'status ' + empty.res.status);
        await empty.res.body?.cancel?.();

        const term = files.length ? String(files[0].name || '').split(/[\s.]+/)[0].slice(0, 12) : 'test';
        const { res } = await req('/api/search?q=' + encodeURIComponent(term || 'test'));
        const body = await res.json().catch(() => ({}));
        check('GET /api/search?q= returns 200', res.status === 200, 'status ' + res.status + ' for "' + term + '"');
        check('search returns a result list', body.success === true && Array.isArray(body.data), (body.data || []).length + ' hits');
    }

    // 5. Stream byte proxy (HTTP Range) --------------------------------------
    console.log('\n[5] Stream byte proxy (206)');
    const media = files.find((f) => !String(f.mimeType || '').includes('folder') && /\.(mp4|mkv|webm|m4v|mov|mp3|m4a|jpg|jpeg|png)$/i.test(String(f.name || '')))
        || files.find((f) => !String(f.mimeType || '').includes('folder'));
    if (!media) {
        check('a non-folder entry exists to stream', false);
    } else {
        const { res } = await req('/api/stream/' + media.id, { headers: { Range: 'bytes=0-1023' } });
        const cr = res.headers.get('content-range');
        const partial = Buffer.from(await res.arrayBuffer());
        check('GET /api/stream/<id> with Range returns 206', res.status === 206, 'status ' + res.status + ' for ' + media.name);
        check('Content-Range header present', Boolean(cr), cr || 'missing');
        check('partial body is 1024 bytes', partial.length === 1024, partial.length + ' bytes');
        check('Accept-Ranges advertised', res.headers.get('accept-ranges') === 'bytes', res.headers.get('accept-ranges') || 'missing');
        notes.push('206 content-length header: ' + (res.headers.get('content-length') || 'not sent (chunked; Content-Range carries the size)'));

        // 6. Download ---------------------------------------------------------
        console.log('\n[6] Download');
        const dl = await req('/api/download/' + media.id);
        check('GET /api/download/<id> returns 200', dl.res.status === 200, 'status ' + dl.res.status);
        check('Content-Disposition set', /attachment/i.test(dl.res.headers.get('content-disposition') || ''),
            dl.res.headers.get('content-disposition') || 'missing');
        await dl.res.body?.cancel?.();
    }

    // 7. Access gate ----------------------------------------------------------
    console.log('\n[7] Access gate');
    {
        const { res } = await req('/api/access');
        const body = await res.json().catch(() => ({}));
        check('GET /api/access returns 200', res.status === 200, 'status ' + res.status);
        check('gate state is reported', typeof body.enabled === 'boolean', 'enabled=' + body.enabled);
        notes.push('access gate is ' + (body.enabled ? 'ON (password required)' : 'OFF (site is open)'));

        const post = await req('/api/access', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password: 'definitely-not-the-password' }),
        });
        check('POST /api/access answers (200 or 401)', post.res.status === 200 || post.res.status === 401,
            'status ' + post.res.status);
        await post.res.body?.cancel?.();

        const unlock = await req('/unlock');
        check('GET /unlock returns 200', unlock.res.status === 200, 'status ' + unlock.res.status);
        await unlock.res.body?.cancel?.();
    }

    // 8. Vendored worker/wasm assets -----------------------------------------
    console.log('\n[8] Client-side subtitle assets (libass)');
    for (const path of ['/libass/subtitles-octopus-worker.js', '/libass/subtitles-octopus-worker.wasm']) {
        const { res } = await req(path);
        check('GET ' + path + ' returns 200', res.status === 200, 'status ' + res.status + ', ' + (res.headers.get('content-length') || '?') + ' bytes');
        await res.body?.cancel?.();
    }

    // 9. 404 handling ---------------------------------------------------------
    console.log('\n[9] Unknown routes');
    {
        const page = await req('/this-page-does-not-exist-' + Date.now());
        check('unknown page returns 404', page.res.status === 404, 'status ' + page.res.status);
        await page.res.body?.cancel?.();
        const api = await req('/api/this-route-does-not-exist');
        check('unknown API route returns 404', api.res.status === 404, 'status ' + api.res.status);
        await api.res.body?.cancel?.();
    }

    // 10. CORS behaviour -----------------------------------------------------
    console.log('\n[10] CORS');
    {
        const preflight = await req('/api/health', {
            method: 'OPTIONS',
            headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'GET' },
        });
        check('OPTIONS /api/health is answered', preflight.res.status === 405 || preflight.res.status === 204 || preflight.res.status === 200,
            'status ' + preflight.res.status);
        const acao = preflight.res.headers.get('access-control-allow-origin');
        notes.push('cross-origin header on /api/*: ' + (acao ? acao : 'none (same-origin only)'));
        await preflight.res.body?.cancel?.();
    }

    // 11. frameX bridge (optional feature, may need a provider key) ----------
    console.log('\n[11] frameX bridge');
    {
        const { res } = await req('/api/framex/trending?page=1');
        check('GET /api/framex/trending is handled by the worker', res.status !== 404, 'status ' + res.status);
        const body = await res.text().catch(() => '');
        notes.push('framex/trending -> ' + res.status + ' ' + body.slice(0, 120).replace(/\s+/g, ' '));
    }

    // Summary -----------------------------------------------------------------
    console.log('\n────────────────────────────────────────');
    console.log('Passed: ' + pass + ' | Failed: ' + failures.length);
    if (notes.length) {
        console.log('\nNotes:');
        for (const n of notes) console.log('  - ' + n);
    }
    if (failures.length) {
        console.log('\nFailures:');
        for (const f of failures) console.log('  - ' + f);
        process.exit(1);
    }
    console.log('\nAll checks passed.');
}

main().catch((err) => {
    console.error('Smoke test crashed: ' + (err && err.stack ? err.stack : err));
    process.exit(1);
});
