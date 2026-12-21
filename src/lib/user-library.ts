// Client-side "user library": watch history (Continue Watching) and My List.
//
// Everything lives in localStorage, so there is no server, no account and no
// extra worker CPU. The players write progress here (throttled) and the home
// page reads it back through `useSyncExternalStore` hooks, which keeps every
// subscriber (cards, shelves, players) in sync and also picks up changes made
// in another tab (`storage` events).

import { useSyncExternalStore } from 'react';

export type LibraryKind = 'drive' | 'framex';

export interface WatchEntry {
    kind: LibraryKind;
    /** Drive file id, or the frameX TMDB id. */
    id: string;
    title: string;
    mimeType?: string;
    poster?: string;
    /** frameX series only. */
    season?: number;
    episode?: number;
    /** Playhead position in seconds. */
    time: number;
    /** Total duration in seconds, when known. */
    duration?: number;
    /** Epoch ms of the last update. */
    updatedAt: number;
}

export interface ListEntry {
    kind: LibraryKind;
    id: string;
    title: string;
    mimeType?: string;
    poster?: string;
    size?: string;
    /** frameX series only. */
    season?: number;
    episode?: number;
    /** Epoch ms when it was added. */
    addedAt: number;
}

const WATCH_KEY = 'gd_watch_history_v1';
const LIST_KEY = 'gd_my_list_v1';
const MAX_WATCH = 40;
const MAX_LIST = 100;
/** Anything shorter than this is not worth a Continue Watching card. */
const MIN_RESUME_SECONDS = 5;
/** Considered finished when this close to the end. */
const FINISH_MARGIN_SECONDS = 5;

const EMPTY_WATCH: WatchEntry[] = [];
const EMPTY_LIST: ListEntry[] = [];

let watchCache: WatchEntry[] | null = null;
let listCache: ListEntry[] | null = null;
const listeners = new Set<() => void>();

function readArray<T>(key: string): T[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
        return [];
    }
}

function writeArray<T>(key: string, value: T[]): void {
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        /* storage full or blocked */
    }
}

function emit(kind: 'watch' | 'list'): void {
    if (kind === 'watch') watchCache = null;
    else listCache = null;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
        if (event.key !== WATCH_KEY && event.key !== LIST_KEY) return;
        watchCache = null;
        listCache = null;
        listener();
    };
    window.addEventListener('storage', onStorage);
    return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', onStorage);
    };
}

function sameEntry(kind: LibraryKind, id: string, season: number | undefined, episode: number | undefined): (entry: { kind: LibraryKind; id: string; season?: number; episode?: number }) => boolean {
    return (entry) => entry.kind === kind && entry.id === id && (entry.season ?? 0) === (season ?? 0) && (entry.episode ?? 0) === (episode ?? 0);
}

// ── Watch history (Continue Watching) ──────────────────────────────────────

export function getWatchHistory(): WatchEntry[] {
    if (typeof window === 'undefined') return EMPTY_WATCH;
    if (watchCache) return watchCache;
    const stored = readArray<WatchEntry>(WATCH_KEY);
    watchCache = stored
        .filter((entry) => entry && typeof entry.id === 'string' && Number.isFinite(entry.time))
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return watchCache;
}

export function getWatchEntry(kind: LibraryKind, id: string, season?: number, episode?: number): WatchEntry | undefined {
    const match = sameEntry(kind, id, season, episode);
    return getWatchHistory().find(match);
}

export function removeWatchEntry(kind: LibraryKind, id: string, season?: number, episode?: number): void {
    if (typeof window === 'undefined') return;
    const match = sameEntry(kind, id, season, episode);
    const next = getWatchHistory().filter((entry) => !match(entry));
    watchCache = next;
    writeArray(WATCH_KEY, next);
    emit('watch');
}

export function clearWatchHistory(): void {
    if (typeof window === 'undefined') return;
    watchCache = [];
    writeArray(WATCH_KEY, []);
    emit('watch');
}

/**
 * Record the current playhead. Entries below the resume threshold or within a
 * few seconds of the end are dropped instead of stored (finished videos should
 * not sit in Continue Watching).
 */
export function recordWatch(input: Omit<WatchEntry, 'updatedAt'>): void {
    if (typeof window === 'undefined') return;
    const duration = Number.isFinite(input.duration) && (input.duration as number) > 0 ? input.duration : undefined;
    const finished = duration !== undefined && input.time >= duration - FINISH_MARGIN_SECONDS;
    if (finished || !Number.isFinite(input.time) || input.time < MIN_RESUME_SECONDS) {
        removeWatchEntry(input.kind, input.id, input.season, input.episode);
        return;
    }

    const match = sameEntry(input.kind, input.id, input.season, input.episode);
    const next = getWatchHistory().filter((entry) => !match(entry));
    next.unshift({ ...input, duration, updatedAt: Date.now() });
    const trimmed = next.slice(0, MAX_WATCH);
    watchCache = trimmed;
    writeArray(WATCH_KEY, trimmed);
    emit('watch');
}

// ── My List ────────────────────────────────────────────────────────────────

export function getMyList(): ListEntry[] {
    if (typeof window === 'undefined') return EMPTY_LIST;
    if (listCache) return listCache;
    const stored = readArray<ListEntry>(LIST_KEY);
    listCache = stored
        .filter((entry) => entry && typeof entry.id === 'string')
        .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    return listCache;
}

export function isInMyList(kind: LibraryKind, id: string, season?: number, episode?: number): boolean {
    const match = sameEntry(kind, id, season, episode);
    return getMyList().some(match);
}

/** Add or remove an entry. Returns true when it is now in the list. */
export function toggleMyListEntry(input: Omit<ListEntry, 'addedAt'>): boolean {
    if (typeof window === 'undefined') return false;
    const match = sameEntry(input.kind, input.id, input.season, input.episode);
    const current = getMyList();
    const exists = current.some(match);
    const next = exists
        ? current.filter((entry) => !match(entry))
        : [{ ...input, addedAt: Date.now() }, ...current].slice(0, MAX_LIST);
    listCache = next;
    writeArray(LIST_KEY, next);
    emit('list');
    return !exists;
}

// ── Legacy progress keys ───────────────────────────────────────────────────
// Players before the history store wrote `vid_progress_<fileId>` as a plain
// number. Cards still show a "resume" hint for those.

export function getLegacyResumeMap(): Record<string, number> {
    const out: Record<string, number> = {};
    if (typeof window === 'undefined') return out;
    try {
        for (let i = 0; i < window.localStorage.length; i++) {
            const key = window.localStorage.key(i);
            if (!key || !key.startsWith('vid_progress_')) continue;
            const id = key.slice('vid_progress_'.length);
            const value = Number(window.localStorage.getItem(key) || '0');
            if (Number.isFinite(value) && value > MIN_RESUME_SECONDS) out[id] = value;
        }
    } catch {
        /* storage blocked */
    }
    return out;
}

// ── React hooks ────────────────────────────────────────────────────────────

export function useWatchHistory(): WatchEntry[] {
    return useSyncExternalStore(subscribe, getWatchHistory, () => EMPTY_WATCH);
}

export function useMyList(): ListEntry[] {
    return useSyncExternalStore(subscribe, getMyList, () => EMPTY_LIST);
}

/** Formats seconds as `1:02:03` / `2:03`, for resume labels. */
export function formatPlayhead(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
}
