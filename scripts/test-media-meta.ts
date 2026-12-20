// Unit tests for src/lib/media-meta.ts (Node 22.6+ type stripping):
//   npm run test:media
import { parseMediaName, mediaBadges, mediaGroupKey } from '../src/lib/media-meta.ts';

let passed = 0;
const failed: string[] = [];
function check(name: string, cond: boolean, detail = '') {
    if (cond) passed++;
    else failed.push(name + (detail ? ' — ' + detail : ''));
}

const gray = parseMediaName('[120FPS].The.Gray.Man.2022.1080p.10bit.NF.WEBRip.Multi.DDP5.1.Atmos.H.265.Vegamovies.NL.mkv');
console.log('gray:', JSON.stringify(gray));
check('gray title', gray.title === 'The Gray Man', gray.title);
check('gray year', gray.year === 2022, String(gray.year));
check('gray res', gray.resolution === '1080p');
check('gray codec', gray.videoCodec === 'HEVC', String(gray.videoCodec));
check('gray bit', gray.bitDepth === 10);
check('gray fps', gray.fps === 120);
check('gray audio', gray.audio.includes('DDP 5.1'), JSON.stringify(gray.audio));
check('gray multi', gray.multiAudio === true);
check('gray source', gray.source === 'WEBRip', String(gray.source));

const hp = parseMediaName('[144FPS].Harry.Potter.and.the.Goblet.of.Fire.2005.1080p.10bit.BluRay.H.265.[Org.AMZN.Hindi.DDP.5.1+English.DDP.5.1].ESub.Homelander.mkv');
console.log('hp:', JSON.stringify(hp));
check('hp title', hp.title === 'Harry Potter and the Goblet of Fire', hp.title);
check('hp year', hp.year === 2005, String(hp.year));
check('hp codec', hp.videoCodec === 'HEVC', String(hp.videoCodec));
check('hp audio', hp.audio.includes('DDP 5.1'), JSON.stringify(hp.audio));
check('hp langs', hp.languages.includes('Hindi') && hp.languages.includes('English'), JSON.stringify(hp.languages));

const ath = parseMediaName('Athiradi.2026.1080p.10bit.DS4K.SLIV.WEBRip.Malayalam-Hindi.DDP5.1.x265.HEVC.ESub-iP00L.mkv');
console.log('ath:', JSON.stringify(ath));
check('ath title', ath.title === 'Athiradi', ath.title);
check('ath year', ath.year === 2026, String(ath.year));
check('ath codec', ath.videoCodec === 'HEVC');
check('ath audio', ath.audio.includes('DDP 5.1'), JSON.stringify(ath.audio));
check('ath langs', ath.languages.join(',') === 'Malayalam,Hindi', JSON.stringify(ath.languages));
check('ath group', ath.releaseGroup === 'iP00L', String(ath.releaseGroup));

const vq = parseMediaName('VisionQuest.S01.1080p.10bit.DS4K.DSNP.WEBRip.English-Hindi.DDP5.1.x265.HEVC.ESub-iP00L.mkv');
console.log('vq:', JSON.stringify(vq));
check('vq title', vq.title === 'VisionQuest', vq.title);
check('vq season', vq.season === 1, String(vq.season));

const ven = parseMediaName('32. Venom (2018) 1080p {60FPS} BluRay x264 AVC [Org Hindi BD 5.1Ch 640Kbps + English AAC 7.1] ESubs ~ GTP [Strange].mkv');
console.log('ven:', JSON.stringify(ven));
check('ven title', ven.title === 'Venom', ven.title);
check('ven year', ven.year === 2018, String(ven.year));
check('ven codec', ven.videoCodec === 'AVC', String(ven.videoCodec));
check('ven fps', ven.fps === 60, String(ven.fps));
check('ven audio', ven.audio.includes('AAC 7.1'), JSON.stringify(ven.audio));

const show = parseMediaName('Some.Show.S02E05.720p.WEB-DL.x264.AAC.mp4');
console.log('show:', JSON.stringify(show));
check('show title', show.title === 'Some Show', show.title);
check('show s/e', show.season === 2 && show.episode === 5, `${show.season}/${show.episode}`);
check('show src', show.source === 'WEB-DL', String(show.source));
check('show groupKey', mediaGroupKey('Some.Show.S02E05.720p.WEB-DL.x264.AAC.mp4', show) === 'some show||s2e5', String(mediaGroupKey('Some.Show.S02E05.720p.WEB-DL.x264.AAC.mp4', show)));

const plain = parseMediaName('2 Compilationgasm.mp4');
console.log('plain:', JSON.stringify(plain));
check('plain no media info', plain.hasMediaInfo === false);
check('plain no badges', mediaBadges(plain).length === 0);
check('plain no group', mediaGroupKey('2 Compilationgasm.mp4', plain) === null);

const lecture = parseMediaName('_ 4.4 _ Calculate Sample Interest.mp4');
check('lecture no media info', lecture.hasMediaInfo === false, JSON.stringify(lecture));

// group: two versions of the same movie land in one group
const v1080 = parseMediaName('The.Gray.Man.2022.1080p.10bit.WEBRip.x265.DDP5.1.mkv');
const v720 = parseMediaName('The.Gray.Man.2022.720p.WEBRip.x264.AAC.mkv');
check('group key matches across versions', mediaGroupKey('a', v1080) === mediaGroupKey('b', v720), `${mediaGroupKey('a', v1080)} vs ${mediaGroupKey('b', v720)}`);
check('badges sample', JSON.stringify(mediaBadges(gray)) === JSON.stringify(['1080p', 'HEVC 10-bit', '120fps', 'DDP 5.1']), JSON.stringify(mediaBadges(gray)));

console.log(`\nPassed: ${passed} | Failed: ${failed.length}`);
if (failed.length) {
    for (const f of failed) console.log('  FAIL', f);
    process.exit(1);
}
