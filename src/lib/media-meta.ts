// Filename → media metadata.
//
// The library is full of scene-style names, e.g.
//   [144FPS].Harry.Potter.and.the.Goblet.of.Fire.2005.1080p.10bit.BluRay.H.265.
//     [Org.AMZN.Hindi.DDP.5.1+English.DDP.5.1].ESub.Homelander.mkv
//   Athiradi.2026.1080p.10bit.DS4K.SLIV.WEBRip.Malayalam-Hindi.DDP5.1.x265.HEVC.ESub-iP00L.mkv
// This module extracts the facts the UI can show (title, year, resolution,
// codec, bit depth, HDR, fps, audio, languages, source, release group, S/E) so
// cards can show quality badges, the browser can offer smart filter chips and
// different releases of the same title can be grouped. Pure and dependency-free
// so it runs on both the server and the client.

export type ResolutionTag = '4K' | '1440p' | '1080p' | '720p' | '576p' | '480p' | '360p';

export interface MediaMeta {
    /** Cleaned display title ("The Gray Man"); never empty. */
    title: string;
    year?: number;
    resolution?: ResolutionTag;
    videoCodec?: string;
    bitDepth?: 8 | 10 | 12;
    hdr?: boolean;
    fps?: number;
    /** Normalised audio descriptors, e.g. ['DDP 5.1', 'AAC 2.0']. */
    audio: string[];
    /** Languages found in the name, e.g. ['Hindi', 'English']. */
    languages: string[];
    /** "Multi" / "Dual Audio" in the name. */
    multiAudio?: boolean;
    source?: string;
    releaseGroup?: string;
    season?: number;
    episode?: number;
    /** True when at least one media fact was recognised. */
    hasMediaInfo: boolean;
}

const EXT_RE = /\.(mkv|mp4|m4v|avi|mov|webm|wmv|flv|ts|m2ts|mpg|mpeg|mp3|m4a|flac|aac|wav|ogg|opus|jpg|jpeg|png|gif|webp|bmp|svg|zip|rar|7z|tar|gz|pdf|doc|docx|xls|xlsx|ppt|pptx|txt|srt|vtt|ass|ssa|sub|iso|exe|apk)$/i;

const RESOLUTIONS: Array<[RegExp, ResolutionTag]> = [
    [/\b(2160p|2160i|4k|uhd)\b/i, '4K'],
    [/\b1440p\b/i, '1440p'],
    [/\b1080p\b/i, '1080p'],
    [/\b720p\b/i, '720p'],
    [/\b576p\b/i, '576p'],
    [/\b480p\b/i, '480p'],
    [/\b360p\b/i, '360p'],
];

const CODECS: Array<[RegExp, string]> = [
    [/\b(x265|h\.?265|hevc)\b/i, 'HEVC'],
    [/\b(x264|h\.?264|avc)\b/i, 'AVC'],
    [/\b(av1)\b/i, 'AV1'],
    [/\b(vp9)\b/i, 'VP9'],
    [/\b(xvid|divx)\b/i, 'XviD'],
    [/\b(mpeg-?2)\b/i, 'MPEG-2'],
];

const SOURCES: Array<[RegExp, string]> = [
    [/\b(web-?dl)\b/i, 'WEB-DL'],
    [/\b(webrip)\b/i, 'WEBRip'],
    [/\b(bluray|blu-ray)\b/i, 'BluRay'],
    [/\b(brrip|bdrip)\b/i, 'BRRip'],
    [/\b(hdrip)\b/i, 'HDRip'],
    [/\b(dvdrip)\b/i, 'DVDRip'],
    [/\b(hdtv)\b/i, 'HDTV'],
    [/\b(hdcam|camrip|telesync|hdts|cam)\b/i, 'CAM'],
];

const LANGUAGES = [
    'hindi', 'english', 'malayalam', 'tamil', 'telugu', 'kannada', 'marathi', 'bengali', 'punjabi',
    'gujarati', 'urdu', 'odia', 'assamese', 'bhojpuri', 'nepali', 'sinhala',
    'japanese', 'korean', 'chinese', 'mandarin', 'spanish', 'french', 'german', 'italian', 'portuguese',
    'russian', 'arabic', 'turkish', 'dutch', 'swedish', 'norwegian', 'danish', 'finnish', 'polish',
    'czech', 'greek', 'hebrew', 'romanian', 'hungarian', 'thai', 'indonesian', 'vietnamese', 'filipino',
];

// Audio codec token + optional channel layout right after it
// ("DDP5.1", "DDP.5.1", "DD+ 5.1", "AAC 2.0", "DTS-HD", "TrueHD", "Atmos").
const AUDIO_RE = /(ddp\+?|dd\+|e-?ac3|eac3|ac3|aac|dts(?:-?hd)?|truehd|flac|opus|mp3|atmos)(?:[ ._-]?(\d(?:\.\d)?(?:ch)?))?/gi;

/** A token that unmistakably marks the start of the technical part of a name. */
const TECH_TOKEN = /^(?:2160p|2160i|1440p|1080p|1080i|720p|576p|480p|360p|4k|uhd|x264|x265|h\.?264|h\.?265|hevc|avc|av1|vp9|xvid|divx|webrip|web-dl|webdl|bluray|blu-ray|brrip|bdrip|hdrip|dvdrip|hdtv|camrip|hdcam|10bit|8bit|12bit|hdr|hdr10|hdr10\+|s\d{1,2}(?:e\d{1,3})?|season)$/i;

/**
 * Tokenise a filename for scanning: separators and brackets become spaces,
 * while dots that belong to a number ("5.1", "2.0") or a codec ("H.265") are
 * kept so those tokens survive intact.
 */
function scanString(base: string): string {
    return base
        // Protect a single-digit channel layout (5.1, 2.0, 5.1Ch) — but not the
        // dot in "2022.1080p", where a digit precedes the first one.
        .replace(/(?<![0-9])(\d)\.(\d)(?![0-9])/g, '$1\u0001$2')
        .replace(/([hH])\.(\d{3})(?![0-9])/g, '$1\u0002$2')
        .replace(/[._]+/g, ' ')
        .replace(/[[\]{}()]+/g, ' ')
        .replace(/\s*\+\s*/g, ' + ')
        .replace(/\u0001/g, '.')
        .replace(/\u0002/g, '.')
        .replace(/\s+/g, ' ')
        .trim();
}

function normaliseAudio(codecRaw: string, channelsRaw?: string): string {
    const codec = codecRaw.toLowerCase().replace(/[^a-z0-9+]/g, '');
    let label: string;
    if (codec === 'ddp' || codec === 'ddp+') label = 'DDP';
    else if (codec === 'dd+' || codec === 'eac3' || codec === 'e-ac3') label = 'DDP';
    else if (codec === 'ac3') label = 'AC3';
    else if (codec.startsWith('dts')) label = 'DTS';
    else if (codec === 'truehd') label = 'TrueHD';
    else if (codec === 'aac') label = 'AAC';
    else if (codec === 'flac') label = 'FLAC';
    else if (codec === 'opus') label = 'Opus';
    else if (codec === 'mp3') label = 'MP3';
    else if (codec === 'atmos') label = 'Atmos';
    else label = codecRaw.toUpperCase();

    if (!channelsRaw) return label;
    const channels = channelsRaw.replace(/ch$/i, '');
    if (!/^\d(\.\d)?$/.test(channels)) return label;
    // A bare "5" is usually a season number, only real layouts stay.
    if (!channels.includes('.') && channels !== '2') return label;
    return `${label} ${channels}`;
}

function cleanupTitle(value: string): string {
    return value
        .replace(/[[\]{}()]+/g, ' ')
        .replace(/[._]+/g, ' ')
        .replace(/\s*[-~|]+\s*$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Trim scene noise off a title: leading "[120FPS]", "32." numbering, trailing S01E02. */
function tidyTitle(value: string): string {
    return value
        .replace(/^\s*\d{2,3}fps\b/i, ' ')
        .replace(/^\s*\d{1,3}\s*[.)]?\s+/, '')
        .replace(/\s+\bS\d{1,2}(?:E\d{1,3})?\b.*$/i, ' ')
        .replace(/\s*~.*$/, '')
        .replace(/\s+/g, ' ')
        .replace(/^[\s\-–—|:]+|[\s\-–—|:]+$/g, '')
        .trim();
}

export function parseMediaName(name: string): MediaMeta {
    const base = (name || '').replace(EXT_RE, '');
    const scan = scanString(base);
    const tokens = scan.trim().split(/\s+/).filter(Boolean);

    const meta: MediaMeta = { title: cleanupTitle(base) || name || 'Untitled', audio: [], languages: [], hasMediaInfo: false };

    // ── Technical facts ────────────────────────────────────────────────────
    for (const [re, tag] of RESOLUTIONS) {
        if (re.test(scan)) {
            meta.resolution = tag;
            break;
        }
    }

    for (const [re, tag] of CODECS) {
        if (re.test(scan)) {
            meta.videoCodec = tag;
            break;
        }
    }

    const bit = scan.match(/\b(8|10|12)\s?bit\b/i);
    if (bit) meta.bitDepth = Number(bit[1]) as 8 | 10 | 12;

    if (/\b(hdr10\+?|hdr|dolby[ .]?vision|dovi)\b/i.test(scan)) meta.hdr = true;

    const fps = scan.match(/\b(\d{2,3})\s?fps\b/i);
    if (fps) {
        const value = Number(fps[1]);
        if (value >= 24 && value <= 240) meta.fps = value;
    }

    // Season / episode. "S01E02", "1x02", or a bare "S01" / "Season 1".
    const se = scan.match(/\bS(\d{1,2})[ .]?E(\d{1,3})\b/i) || scan.match(/\b(\d{1,2})x(\d{1,3})\b/i);
    if (se) {
        meta.season = Number(se[1]);
        meta.episode = Number(se[2]);
    } else {
        const seasonOnly = scan.match(/\b(?:S|Season[ .]?)(\d{1,2})\b/i);
        if (seasonOnly) meta.season = Number(seasonOnly[1]);
    }

    // Audio codecs + channel layouts (deduplicated, order preserved).
    const audio: string[] = [];
    AUDIO_RE.lastIndex = 0;
    let audioMatch: RegExpExecArray | null;
    while ((audioMatch = AUDIO_RE.exec(scan)) !== null) {
        const label = normaliseAudio(audioMatch[1], audioMatch[2]);
        if (!audio.includes(label)) audio.push(label);
        if (audio.length >= 4) break;
    }
    meta.audio = audio;

    // Languages (whole words, so "ESub" is not English).
    const words = scan.toLowerCase().split(/[^a-z]+/).filter(Boolean);
    const languages: string[] = [];
    for (const word of words) {
        if (!LANGUAGES.includes(word)) continue;
        const label = word.charAt(0).toUpperCase() + word.slice(1);
        if (!languages.includes(label)) languages.push(label);
    }
    meta.languages = languages;

    if (/\b(multi|dual[ .-]?audio|dual[ .-]?lang)\b/i.test(scan)) meta.multiAudio = true;

    for (const [re, tag] of SOURCES) {
        if (re.test(scan)) {
            meta.source = tag;
            break;
        }
    }

    // Release group: trailing "-GROUP" (iP00L) or "~ GROUP" (GTP).
    const group = base.match(/-([A-Za-z0-9]{2,20})$/i) || base.match(/~\s*([A-Za-z0-9]{2,20})/);
    if (group) meta.releaseGroup = group[1];

    // ── Title + year ──────────────────────────────────────────────────────
    // Everything before the first technical token (or the year right before
    // it) is the title: "The.Gray.Man.2022.1080p…" → "The Gray Man", 2022.
    let techIndex = tokens.findIndex((token) => TECH_TOKEN.test(token));
    let yearIndex = -1;
    const limit = techIndex >= 0 ? techIndex : tokens.length;
    for (let i = 0; i < limit; i++) {
        if (/^(19|20)\d{2}$/.test(tokens[i])) yearIndex = i;
    }
    if (techIndex < 0 && yearIndex >= 0) techIndex = yearIndex;
    if (yearIndex >= 0 && techIndex >= 0 && yearIndex < techIndex) techIndex = yearIndex;

    if (yearIndex >= 0) meta.year = Number(tokens[yearIndex]);

    if (techIndex > 0) {
        meta.title = cleanupTitle(tokens.slice(0, techIndex).join(' '));
    } else if (techIndex === 0) {
        // Name starts with a technical marker — nothing to cut.
        meta.title = cleanupTitle(base);
    }

    meta.hasMediaInfo = Boolean(
        meta.resolution || meta.videoCodec || meta.year || meta.audio.length || meta.languages.length || meta.season !== undefined
    );

    if (meta.hasMediaInfo) {
        const tidy = tidyTitle(meta.title);
        if (tidy) meta.title = tidy;
    }

    return meta;
}

/**
 * Short badges for a card: resolution, codec (+ bit depth), HDR, fps, first
 * audio layout, languages. Capped so the card stays readable.
 */
export function mediaBadges(meta: MediaMeta, max: number = 4): string[] {
    const badges: string[] = [];
    if (meta.resolution) badges.push(meta.resolution);
    if (meta.videoCodec) badges.push(meta.bitDepth && meta.bitDepth > 8 ? `${meta.videoCodec} ${meta.bitDepth}-bit` : meta.videoCodec);
    if (meta.hdr) badges.push('HDR');
    if (meta.fps && meta.fps >= 48) badges.push(`${meta.fps}fps`);
    if (meta.audio.length > 0) badges.push(meta.audio[0]);
    if (meta.languages.length > 0) badges.push(meta.languages.slice(0, 2).join(' + '));
    if (badges.length < max && meta.multiAudio) badges.push('Multi-audio');
    return badges.slice(0, max);
}

/**
 * Key used to group different releases of the same title: same cleaned title
 * and year (plus S/E for episodes). Returns null when the name carries no
 * media facts, so ordinary files are never grouped.
 */
export function mediaGroupKey(name: string, meta: MediaMeta = parseMediaName(name)): string | null {
    if (!meta.hasMediaInfo) return null;
    const title = meta.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!title || title.length < 2) return null;
    const ep = meta.season !== undefined && meta.episode !== undefined ? `|s${meta.season}e${meta.episode}` : meta.season !== undefined ? `|s${meta.season}` : '';
    return `${title}|${meta.year ?? ''}${ep}`;
}

/** All video files' facet counts, for the quick filter chips. */
export interface MediaFacets {
    resolutions: Array<{ key: ResolutionTag; count: number }>;
    codecs: Array<{ key: string; count: number }>;
    languages: Array<{ key: string; count: number }>;
    tags: Array<{ key: string; count: number }>;
}

export function collectFacets(names: string[]): MediaFacets {
    const resolutions = new Map<ResolutionTag, number>();
    const codecs = new Map<string, number>();
    const languages = new Map<string, number>();
    const tags = new Map<string, number>();
    const bump = <T,>(map: Map<T, number>, key: T) => map.set(key, (map.get(key) ?? 0) + 1);

    for (const name of names) {
        const meta = parseMediaName(name);
        if (!meta.hasMediaInfo) continue;
        if (meta.resolution) bump(resolutions, meta.resolution);
        if (meta.videoCodec) bump(codecs, meta.videoCodec);
        for (const language of meta.languages) bump(languages, language);
        if (meta.bitDepth && meta.bitDepth >= 10) bump(tags, '10-bit');
        if (meta.hdr) bump(tags, 'HDR');
        if (meta.multiAudio || meta.languages.length > 1 || meta.audio.length > 1) bump(tags, 'Multi-audio');
        if (meta.fps && meta.fps >= 60) bump(tags, `${meta.fps}fps`);
    }

    const sorted = <T,>(map: Map<T, number>, min: number) =>
        [...map.entries()]
            .filter(([, count]) => count >= min)
            .sort((a, b) => b[1] - a[1])
            .map(([key, count]) => ({ key, count }));

    return {
        resolutions: sorted(resolutions, 1),
        codecs: sorted(codecs, 2),
        languages: sorted(languages, 1).slice(0, 6),
        tags: sorted(tags, 2),
    };
}

export interface ActiveMediaFilters {
    resolutions: string[];
    codecs: string[];
    languages: string[];
    tags: string[];
}

/** True when a file matches every active quick filter chip. */
export function matchesMediaFilters(name: string, active: ActiveMediaFilters): boolean {
    const total = active.resolutions.length + active.codecs.length + active.languages.length + active.tags.length;
    if (total === 0) return true;
    const meta = parseMediaName(name);
    if (!meta.hasMediaInfo) return false;

    if (active.resolutions.length > 0 && (!meta.resolution || !active.resolutions.includes(meta.resolution))) return false;
    if (active.codecs.length > 0 && (!meta.videoCodec || !active.codecs.includes(meta.videoCodec))) return false;
    if (active.languages.length > 0 && !active.languages.some((lang) => meta.languages.includes(lang))) return false;
    for (const tag of active.tags) {
        if (tag === '10-bit' && !(meta.bitDepth && meta.bitDepth >= 10)) return false;
        if (tag === 'HDR' && !meta.hdr) return false;
        if (tag === 'Multi-audio' && !(meta.multiAudio || meta.languages.length > 1 || meta.audio.length > 1)) return false;
        if (/^\d+fps$/.test(tag) && `${meta.fps}fps` !== tag) return false;
    }
    return true;
}
