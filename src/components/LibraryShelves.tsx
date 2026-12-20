'use client';

import { useCallback } from 'react';
import { Play, X, Clock, Film, HardDrive } from 'lucide-react';
import {
    useWatchHistory,
    useMyList,
    removeWatchEntry,
    toggleMyListEntry,
    formatPlayhead,
    type WatchEntry,
    type ListEntry,
} from '@/lib/user-library';
import { useUIStore } from '@/store/useUIStore';
import { useFileStore } from '@/store/useFileStore';
import { useFramexStore } from '@/store/useFramexStore';
import { isFolder, isImage, isVideo } from '@/utils/fileHelpers';
import type { DriveFile } from '@/types';

// ---------------------------------------------------------------------------
// Continue Watching + My List shelves, rendered on the home view above the
// Drive grid. Everything comes from localStorage (src/lib/user-library.ts), so
// there is no extra API call and no worker CPU.
// ---------------------------------------------------------------------------

const FALLBACK_MIME = 'video/mp4';

function driveFileFromEntry(entry: WatchEntry | ListEntry): DriveFile {
    const mimeType = entry.mimeType || FALLBACK_MIME;
    return {
        id: entry.id,
        name: entry.title,
        mimeType,
        thumbnailLink: entry.poster,
        isFolder: isFolder(mimeType),
        category: isFolder(mimeType) ? 'folder' : isImage(mimeType) ? 'image' : isVideo(mimeType) ? 'video' : 'other',
    };
}

function ProgressBar({ time, duration }: { time: number; duration?: number }) {
    const pct = duration && duration > 0 ? Math.max(0, Math.min(100, (time / duration) * 100)) : 100;
    return (
        <div className="h-1 w-full bg-white/15 rounded-full overflow-hidden">
            <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
        </div>
    );
}

function ShelfCard({
    title,
    subtitle,
    poster,
    icon,
    progress,
    onOpen,
    onRemove,
    removeLabel,
}: {
    title: string;
    subtitle?: string;
    poster?: string;
    icon: 'drive' | 'framex';
    progress?: { time: number; duration?: number };
    onOpen: () => void;
    onRemove?: () => void;
    removeLabel?: string;
}) {
    return (
        <div className="group relative w-56 shrink-0 cursor-pointer" onClick={onOpen}>
            <div className="relative aspect-video rounded-xl overflow-hidden bg-white/[0.03] border border-white/10 group-hover:border-primary/40 smooth-transition">
                {poster ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={poster} alt="" className="h-full w-full object-cover" loading="lazy" />
                ) : (
                    <div className="h-full w-full flex items-center justify-center bg-gradient-to-br from-primary/20 via-background to-accent/20">
                        {icon === 'framex' ? <Film className="h-8 w-8 text-white/50" /> : <HardDrive className="h-8 w-8 text-white/50" />}
                    </div>
                )}

                <div className="absolute inset-0 bg-black/20 group-hover:bg-black/50 smooth-transition flex items-center justify-center opacity-0 group-hover:opacity-100">
                    <div className="p-3 rounded-full bg-primary text-primary-foreground shadow-[0_0_18px_rgba(var(--primary),0.6)]">
                        <Play className="h-4 w-4" fill="currentColor" />
                    </div>
                </div>

                {onRemove && (
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            onRemove();
                        }}
                        className="absolute top-2 right-2 z-10 p-1.5 rounded-full bg-black/60 hover:bg-red-500/80 text-white/80 hover:text-white border border-white/10 opacity-0 group-hover:opacity-100 smooth-transition"
                        title={removeLabel || 'Remove'}
                        aria-label={removeLabel || 'Remove'}
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                )}

                {progress && (
                    <div className="absolute bottom-0 left-0 right-0 px-2 pb-2">
                        <ProgressBar time={progress.time} duration={progress.duration} />
                    </div>
                )}
            </div>

            <div className="mt-2 px-0.5">
                <p className="text-sm font-medium text-foreground truncate" title={title}>{title}</p>
                {subtitle && (
                    <p className="text-xs text-muted-foreground truncate flex items-center gap-1">
                        <Clock className="h-3 w-3 shrink-0" />
                        {subtitle}
                    </p>
                )}
            </div>
        </div>
    );
}

export default function LibraryShelves() {
    const watchHistory = useWatchHistory();
    const myList = useMyList();

    const { setCurrentMediaFile, setImageViewerOpen, setVideoPlayerOpen } = useUIStore();
    const { setCurrentFolder, setBreadcrumbs, setSearchQuery, breadcrumbs } = useFileStore();
    const framexPlay = useFramexStore((s) => s.play);

    const openDriveEntry = useCallback(
        (entry: WatchEntry | ListEntry) => {
            const file = driveFileFromEntry(entry);
            if (isFolder(file.mimeType)) {
                setSearchQuery('');
                setCurrentFolder(file.id);
                setBreadcrumbs([...breadcrumbs, { id: file.id, name: file.name }]);
                window.scrollTo({ top: 0, behavior: 'instant' });
                return;
            }
            setCurrentMediaFile(file);
            if (isImage(file.mimeType)) setImageViewerOpen(true);
            else setVideoPlayerOpen(true);
        },
        [breadcrumbs, setBreadcrumbs, setCurrentFolder, setCurrentMediaFile, setImageViewerOpen, setSearchQuery, setVideoPlayerOpen]
    );

    const openFramexEntry = useCallback(
        (entry: WatchEntry | ListEntry) => {
            const season = entry.season;
            const episode = entry.episode;
            framexPlay({
                id: entry.id,
                type: season ? 'tv' : 'movie',
                title: entry.title,
                poster: entry.poster,
                season,
                episode,
            });
        },
        [framexPlay]
    );

    if (watchHistory.length === 0 && myList.length === 0) return null;

    return (
        <section className="px-4 pt-4 space-y-6" aria-label="Your library">
            {watchHistory.length > 0 && (
                <div>
                    <div className="flex items-center justify-between mb-3">
                        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Continue Watching</h2>
                    </div>
                    <div className="flex gap-4 overflow-x-auto pb-2 -mx-1 px-1">
                        {watchHistory.slice(0, 12).map((entry) => {
                            const remaining = entry.duration ? Math.max(0, entry.duration - entry.time) : undefined;
                            const subtitle = [
                                entry.season ? `S${entry.season}E${entry.episode ?? 1}` : null,
                                remaining !== undefined ? `${formatPlayhead(remaining)} left` : entry.time ? `at ${formatPlayhead(entry.time)}` : null,
                            ].filter(Boolean).join(' · ');
                            return (
                                <ShelfCard
                                    key={`${entry.kind}:${entry.id}:${entry.season ?? 0}:${entry.episode ?? 0}`}
                                    title={entry.title}
                                    subtitle={subtitle}
                                    poster={entry.poster}
                                    icon={entry.kind}
                                    progress={{ time: entry.time, duration: entry.duration }}
                                    onOpen={() => (entry.kind === 'framex' ? openFramexEntry(entry) : openDriveEntry(entry))}
                                    onRemove={() => removeWatchEntry(entry.kind, entry.id, entry.season, entry.episode)}
                                    removeLabel="Remove from Continue Watching"
                                />
                            );
                        })}
                    </div>
                </div>
            )}

            {myList.length > 0 && (
                <div>
                    <div className="flex items-center justify-between mb-3">
                        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">My List</h2>
                    </div>
                    <div className="flex gap-4 overflow-x-auto pb-2 -mx-1 px-1">
                        {myList.slice(0, 16).map((entry) => (
                            <ShelfCard
                                key={`${entry.kind}:${entry.id}:${entry.season ?? 0}:${entry.episode ?? 0}`}
                                title={entry.title}
                                subtitle={entry.kind === 'framex' ? 'frameX' : undefined}
                                poster={entry.poster}
                                icon={entry.kind}
                                onOpen={() => (entry.kind === 'framex' ? openFramexEntry(entry) : openDriveEntry(entry))}
                                onRemove={() =>
                                    toggleMyListEntry({
                                        kind: entry.kind,
                                        id: entry.id,
                                        title: entry.title,
                                        mimeType: entry.mimeType,
                                        poster: entry.poster,
                                        size: entry.size,
                                    })
                                }
                                removeLabel="Remove from My List"
                            />
                        ))}
                    </div>
                </div>
            )}
        </section>
    );
}
