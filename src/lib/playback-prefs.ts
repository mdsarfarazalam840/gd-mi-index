// Per-title playback preferences: chosen audio language, subtitle language and
// playback speed, remembered in localStorage.
//
// The key is the parsed title (+ year when known) so every episode of a series
// shares one preference set ("VisionQuest" S01E01's Hindi audio is reused for
// S01E02). Files whose names carry no media facts fall back to their file id.

import { parseMediaName } from '@/lib/media-meta';

export interface PlaybackPrefs {
    /** Language/codec label of the audio track the viewer picked last. */
    audio?: string;
    /** Subtitle language/codec label; null means "subtitles explicitly off". */
    subtitle?: string | null;
    /** Playback rate (1 = normal). */
    rate?: number;
}

const STORAGE_KEY = 'gd_playback_prefs_v1';
const MAX_ENTRIES = 200;

let cache: Record<string, PlaybackPrefs> | null = null;

function readAll(): Record<string, PlaybackPrefs> {
    if (typeof window === 'undefined') return {};
    if (cache) return cache;
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        const parsed: unknown = raw ? JSON.parse(raw) : {};
        cache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, PlaybackPrefs>) : {};
    } catch {
        cache = {};
    }
    return cache;
}

function writeAll(value: Record<string, PlaybackPrefs>): void {
    cache = value;
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
        /* storage full or blocked */
    }
}

export function prefsKeyFor(file: { id?: string; name?: string } | null | undefined): string {
    if (!file) return '';
    const meta = parseMediaName(file.name || '');
    if (meta.hasMediaInfo) {
        const slug = meta.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        if (slug) return `${slug}|${meta.year ?? ''}`;
    }
    return `id:${file.id || ''}`;
}

export function getPrefs(key: string): PlaybackPrefs {
    if (!key) return {};
    return readAll()[key] ?? {};
}

export function savePrefs(key: string, patch: Partial<PlaybackPrefs>): void {
    if (!key || typeof window === 'undefined') return;
    const all = { ...readAll() };
    const next: PlaybackPrefs = { ...all[key], ...patch };
    // Drop undefined values so a preference can be reset with `undefined`.
    for (const k of Object.keys(next) as Array<keyof PlaybackPrefs>) {
        if (next[k] === undefined) delete next[k];
    }
    delete all[key];
    all[key] = next;

    // Cap the map: drop the oldest entries (insertion order).
    const keys = Object.keys(all);
    if (keys.length > MAX_ENTRIES) {
        for (const stale of keys.slice(0, keys.length - MAX_ENTRIES)) delete all[stale];
    }
    writeAll(all);
}

/** Stable label used to match a track back after a reload (language or codec). */
export function trackLabel(track: { language?: string; codec?: string } | null | undefined): string {
    const label = (track?.language || track?.codec || '').trim();
    return label.toLowerCase();
}
