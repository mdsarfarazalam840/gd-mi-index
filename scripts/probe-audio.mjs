// Diagnostic: drive the real Chromium player via the deep-link route and
// report what the media element actually knows about audio (tracks, codecs,
// muted, volume) plus a measured output level from an AnalyserNode.
//
//   node scripts/probe-audio.mjs <tmdbId> <movie|tv> [season] [episode]
//
// Requires the dev server on :3000.

import puppeteer from 'puppeteer-core';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://localhost:3000';

const [id = '550', type = 'movie', season = '1', episode = '1', provider = ''] = process.argv.slice(2);

const query =
    type === 'tv'
        ? `?watch=${id}&type=tv&season=${season}&episode=${episode}${provider ? `&provider=${provider}` : ''}`
        : `?watch=${id}&type=movie${provider ? `&provider=${provider}` : ''}`;

const strictAutoplay = process.env.PROBE_STRICT_AUTOPLAY === '1';

const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: false,
    args: strictAutoplay ? ['--no-sandbox', '--autoplay-policy=user-gesture-required'] : ['--autoplay-policy=no-user-gesture-required', '--no-sandbox'],
    defaultViewport: { width: 1440, height: 900 },
});

const page = await browser.newPage();

const logs = [];
page.on('console', (m) => logs.push(`[console:${m.type()}] ${m.text().slice(0, 200)}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message.slice(0, 200)}`));
page.on('requestfailed', (r) => {
    const url = r.url();
    if (url.includes('/api/framex/')) logs.push(`[reqfail] ${url.slice(0, 120)} :: ${r.failure()?.errorText}`);
});
page.on('response', (r) => {
    const url = r.url();
    if (!url.includes('/api/framex/')) return;
    const status = r.status();
    if (status >= 400) logs.push(`[http ${status}] ${url.slice(0, 120)}`);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.evaluate(() => {
    try {
        localStorage.setItem('gd_index_welcome_seen', 'true');
        sessionStorage.setItem('gd_index_welcome_seen', 'true');
    } catch { /* ignore */ }
});

await page.goto(`${BASE}/${query}`, { waitUntil: 'domcontentloaded', timeout: 120000 });

// Wait for the player to actually mount.
let mounted = false;
for (let i = 0; i < 40; i++) {
    mounted = await page.evaluate(() => Boolean(document.querySelector('video')));
    if (mounted) break;
    await sleep(500);
}
console.log(`player mounted: ${mounted}`);

// Let the stream resolve and buffer.
await sleep(12000);

const report = await page.evaluate(() => {
    const video = document.querySelector('video');
    if (!video) return { error: 'no <video> element' };

    return {
        currentSrc: (video.currentSrc || video.src || '').slice(0, 200),
        paused: video.paused,
        muted: video.muted,
        volume: video.volume,
        readyState: video.readyState,
        networkState: video.networkState,
        currentTime: Number(video.currentTime.toFixed(2)),
        duration: Number.isFinite(video.duration) ? Number(video.duration.toFixed(2)) : String(video.duration),
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        error: video.error ? { code: video.error.code, message: video.error.message } : null,
        audioTracksSupported: typeof video.audioTracks !== 'undefined',
        audioTracksLength: video.audioTracks ? video.audioTracks.length : 'n/a',
        textTracksLength: video.textTracks ? video.textTracks.length : 'n/a',
        canPlay: {
            aac: video.canPlayType('audio/mp4; codecs="mp4a.40.2"'),
            ac3: video.canPlayType('audio/mp4; codecs="ac-3"'),
            ec3: video.canPlayType('audio/mp4; codecs="ec-3"'),
            mp3: video.canPlayType('audio/mpeg'),
        },
        webkitAudioDecodedByteCount: video.webkitAudioDecodedByteCount ?? 'n/a',
        mozHasAudio: video.mozHasAudio ?? 'n/a',
    };
});

console.log('=== PLAYER REPORT ===');
console.log(JSON.stringify(report, null, 2));

// Measure real output: route the element through an AnalyserNode and read the
// waveform. A playing-but-silent element reads near-zero everywhere. Seek a
// couple of minutes in first so we are not averaging over a quiet intro.
const level = await page.evaluate(async () => {
    const video = document.querySelector('video');
    if (!video) return { error: 'no video' };
    try {
        if (Number.isFinite(video.duration) && video.duration > 140) {
            video.currentTime = 120;
            await new Promise((r) => setTimeout(r, 4000));
        }
        const Ctx = window.AudioContext || window.webkitAudioContext;
        const ctx = new Ctx();
        if (ctx.state === 'suspended') await ctx.resume();
        const source = ctx.createMediaElementSource(video);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        source.connect(analyser);
        analyser.connect(ctx.destination);

        const buffer = new Float32Array(analyser.fftSize);
        let peak = 0;
        let sum = 0;
        let samples = 0;
        for (let i = 0; i < 120; i++) {
            analyser.getFloatTimeDomainData(buffer);
            for (const value of buffer) {
                const magnitude = Math.abs(value);
                if (magnitude > peak) peak = magnitude;
                sum += value * value;
                samples++;
            }
            await new Promise((r) => setTimeout(r, 50));
        }
        return {
            peak: Number(peak.toFixed(5)),
            rms: Number(Math.sqrt(sum / samples).toFixed(5)),
            contextState: ctx.state,
            videoMuted: video.muted,
            videoVolume: video.volume,
            currentTime: Number(video.currentTime.toFixed(1)),
            verdict: peak > 0.001 ? 'AUDIO PRESENT' : 'SILENT',
        };
    } catch (error) {
        return { error: String(error) };
    }
});

console.log('=== AUDIO LEVEL ===');
console.log(JSON.stringify(level, null, 2));

// In strict-autoplay mode the browser must block sound; the player should
// fall back to muted playback and show the one-tap enable-sound button.
if (strictAutoplay) {
    const banner = await page.evaluate(() =>
        Array.from(document.querySelectorAll('button')).some((b) =>
            (b.textContent || '').toLowerCase().includes('enable sound')
        )
    );
    console.log('=== AUTOPLAY FALLBACK ===');
    console.log(JSON.stringify({ enableSoundButtonVisible: banner, mutedAfterFallback: level.videoMuted }, null, 2));
}

console.log('=== CONSOLE / NETWORK ===');
console.log(logs.slice(-30).join('\n'));

await page.screenshot({ path: 'framex-audio-probe.png' });
await browser.close();
