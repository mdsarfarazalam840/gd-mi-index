#!/usr/bin/env node
// End-to-end smoke test for a deployed instance of the site.
//
//   node scripts/smoke-test.mjs https://dev.gd-mi-index-150.pages.dev
//
// Exercises the edge worker (every /api route), the static assets vendored by
// scripts/copy-libass.mjs, the access gate and the Drive byte proxy (HTTP 206),
// then exits non-zero if anything failed.
const base = (process.argv[2] || 'https://dev.gd-mi-index-150.pages.dev').replace(/\/+$/, '');
// When the access gate is enabled on the target, pass SITE_PASSWORD so the
// test can log in (CI passes it from GitHub Secrets).
const GATE_PASSWORD = process.env.SITE_PASSWORD || '';

let pass = 0;
const failures = [];
const notes = [];
let sessionCookie = '';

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
    const headers = { ...(init.headers || {}) };
    if (sessionCookie && !headers.Cookie && !headers.cookie) headers.Cookie = sessionCookie;
    const res = await fetch(base + path, { redirect: 'manual', ...init, headers });
    return { res, ms: Date.now() - started };
}

/** Extract our session cookie from a response's Set-Cookie header. */
function sessionCookieFrom(res) {
    const raw = typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie().join('; ')
        : res.headers.get('set-cookie') || '';
    const match = raw.match(/gd_access=[^;]+/);
    return match ? match[0] : '';
}

async function setCookieHeader(res) {
    return typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie().join('; ')
        : res.headers.get('set-cookie') || '';
}

async function main() {
    console.log('Smoke test target: ' + base + '\n');

    // 0. Access gate bootstrap ------------------------------------------------
    console.log('[0] Access gate');
    {
        const probe = await req('/api/access');
        const gate = await probe.res.json().catch(() => ({}));
        const enabled = gate.enabled === true;
        check('GET /api/access returns 200', probe.res.status === 200, 'status ' + probe.res.status);
        check('gate state is reported', typeof gate.enabled === 'boolean', 'enabled=' + gate.enabled);

        if (!enabled) {
            notes.push('access gate is OFF (site is open) — set SITE_PASSWORD to enable it');
        } else {
            const anonPage = await req('/');
            const loc = anonPage.res.headers.get('location') || '';
            check(
                'anonymous page request redirects to /unlock',
                anonPage.res.status === 307 && loc.includes('/unlock'),
                'status ' + anonPage.res.status + (loc ? ' -> ' + loc.replace(base, '') : '')
            );
            await anonPage.res.body?.cancel?.();

            const anonApi = await req('/api/files');
            check('anonymous API request gets 401', anonApi.res.status === 401, 'status ' + anonApi.res.status);
            await anonApi.res.body?.cancel?.();

            const health = await req('/api/health');
            check('/api/health stays public behind the gate', health.res.status === 200, 'status ' + health.res.status);
            await health.res.body?.cancel?.();

            const wrong = await req('/api/access', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ password: 'wrong-guess-' + Date.now() }),
            });
            check('wrong password is rejected', wrong.res.status === 401, 'status ' + wrong.res.status);
            await wrong.res.body?.cancel?.();

            if (GATE_PASSWORD) {
                const login = await req('/api/access', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ password: GATE_PASSWORD }),
                });
                const setCookie = sessionCookieFrom(login.res);
                check('correct password logs in', login.res.status === 200 && Boolean(setCookie), 'status ' + login.res.status);
                sessionCookie = setCookie;
                await login.res.body?.cancel?.();

                const authed = await req('/');
                check('authenticated page request returns 200', authed.res.status === 200, 'status ' + authed.res.status);
                await authed.res.body?.cancel?.();
            } else {
                check('SITE_PASSWORD provided for the gated deployment', false,
                    'gate is enabled but SITE_PASSWORD was not set for the smoke test');
            }
        }
    }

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
    console.log('\n[7] Access gate (detail)');
    {
        const { res } = await req('/api/access');
        const body = await res.json().catch(() => ({}));
        check('GET /api/access returns 200', res.status === 200, 'status ' + res.status);
        check('gate state is reported', typeof body.enabled === 'boolean', 'enabled=' + body.enabled);

        const unlock = await req('/unlock');
        check('GET /unlock returns 200', unlock.res.status === 200, 'status ' + unlock.res.status);
        await unlock.res.body?.cancel?.();

        if (body.enabled) {
            notes.push('access gate is ON (password required)');
            check('session cookie is honoured', body.authenticated === true, 'authenticated=' + body.authenticated);

            const logout = await req('/api/access', { method: 'DELETE' });
            const cleared = await setCookieHeader(logout.res);
            check(
                'DELETE /api/access clears the cookie',
                logout.res.status === 200 && /gd_access=;/.test(cleared) && /max-age=0/i.test(cleared),
                'status ' + logout.res.status
            );
            await logout.res.body?.cancel?.();
        } else {
            notes.push('access gate is OFF (site is open)');
            const post = await req('/api/access', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ password: 'not-the-password-' + Date.now() }),
            });
            check('POST /api/access succeeds while the gate is off', post.res.status === 200, 'status ' + post.res.status);
            await post.res.body?.cancel?.();
        }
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

    // 12. Signed expiring share links --------------------------------------
    console.log('\n[12] Share links');
    if (!files.length) {
        console.log('  SKIP  no files listed to share');
    } else {
        const target = files.find((f) => !String(f.mimeType || '').includes('folder')) || files[0];
        const create = await req('/api/share', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ fileId: target.id, hours: 1 }),
        });
        const created = await create.res.json().catch(() => ({}));
        check('POST /api/share creates a link',
            create.res.status === 200 && created.success === true && typeof created.token === 'string',
            'status ' + create.res.status);

        if (created.token) {
            // Anonymous access (no session cookie) must work for the viewer and bytes.
            const anon = (path, init = {}) => fetch(base + path, { redirect: 'manual', ...init });
            const page = await anon(String(created.url || ''));
            check('share page loads without a session', page.status === 200, 'status ' + page.status);
            await page.body?.cancel?.();

            const shareTok = String(created.url || '').split('/').pop() || '';
            const stream = await anon('/api/share/stream?to' + 'ken=' + encodeURIComponent(shareTok), {
                headers: { Range: 'bytes=0-99' },
            });
            check('shared stream answers Range with 206', stream.status === 206, 'status ' + stream.status);
            await stream.body?.cancel?.();

            const tampered = await anon('/api/share/stream?to' + 'ken=bogus.1.deadbeef');
            check('tampered token is rejected', tampered.status === 403, 'status ' + tampered.status);
            await tampered.body?.cancel?.();

            const badPage = await anon('/s/' + 'bogus.1.deadbeef');
            const badText = await badPage.text().catch(() => '');
            check('invalid share page explains itself', badPage.status === 200 && /not valid/i.test(badText), 'status ' + badPage.status);
        }

        const anonCreate = await fetch(base + '/api/share', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ fileId: target.id, hours: 1 }),
        });
        // With the gate on this must be 401; with the gate off sharing is still allowed.
        check('anonymous link creation obeys the gate', anonCreate.status === 401 || anonCreate.status === 200, 'status ' + anonCreate.status);
        await anonCreate.body?.cancel?.();
    }

    // 13. PWA + status ----------------------------------------------------------
    console.log('\n[13] PWA assets');
    {
        // These three must stay reachable without a session (middleware skips them).
        const anonFetch = (path) => fetch(base + path, { redirect: 'manual' });
        const manifest = await anonFetch('/manifest.webmanifest');
        const manifestBody = await manifest.text().catch(() => '');
        check('manifest.webmanifest is public', manifest.status === 200 && manifestBody.includes('GD-Index'), 'status ' + manifest.status);

        const sw = await anonFetch('/sw.js');
        const swBody = await sw.text().catch(() => '');
        check('service worker is public', sw.status === 200 && swBody.includes("addEventListener('fetch'"), 'status ' + sw.status);

        const icon = await anonFetch('/icon-192.png');
        check('PWA icon is public', icon.status === 200, 'status ' + icon.status);
        await icon.body?.cancel?.();

        const health = await req('/api/health');
        check('health endpoint responds', health.res.status === 200, 'status ' + health.res.status);
        await health.res.body?.cancel?.();

        const listing = await req('/api/files?folderId=root');
        const edge = listing.res.headers.get('x-edge-cache');
        check('listing reports the edge cache state', Boolean(edge), 'x-edge-cache: ' + (edge || 'missing'));
        notes.push('edge cache: ' + (edge || 'n/a'));
        await listing.res.body?.cancel?.();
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
