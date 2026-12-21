'use client';

import { Download, Eye, Star } from 'lucide-react';
import { DriveFile } from '@/types';
import { formatFileSize, formatDate, getFileIcon, isFolder, isImage, isVideo } from '@/utils/fileHelpers';
import { useUIStore } from '@/store/useUIStore';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useRef, useCallback, useMemo, memo } from 'react';
import { useWatchHistory, useMyList, toggleMyListEntry, getLegacyResumeMap, formatPlayhead, type WatchEntry } from '@/lib/user-library';

interface FileListProps {
    files: DriveFile[];
    onFileClick: (file: DriveFile) => void;
    viewMode?: 'list' | 'details';
}

const ROW_HEIGHT = 56; // Height of each table row

// Memoized row component to prevent unnecessary re-renders
const FileRow = memo(function FileRow({
    file,
    index,
    totalFiles,
    viewMode,
    onFileClick,
    onPreview,
    onDownload,
    watch,
    pinned,
    onTogglePin,
}: {
    file: DriveFile;
    index: number;
    totalFiles: number;
    viewMode: 'list' | 'details';
    onFileClick: (file: DriveFile) => void;
    onPreview: (e: React.MouseEvent, file: DriveFile) => void;
    onDownload: (e: React.MouseEvent, file: DriveFile) => void;
    watch?: WatchEntry;
    pinned?: boolean;
    onTogglePin?: () => void;
}) {
    const canPreview = isImage(file.mimeType) || isVideo(file.mimeType);
    const progressPct = watch && watch.duration && watch.duration > 0
        ? Math.max(0, Math.min(100, (watch.time / watch.duration) * 100))
        : 0;

    return (
        <tr
            onClick={() => onFileClick(file)}
            className={`cursor-pointer hover:bg-white/5 smooth-transition group ${index !== totalFiles - 1 ? 'border-b border-white/5' : ''}`}
        >
            <td className="p-4">
                <div className="flex items-center gap-4">
                    <span className="text-2xl group-hover:scale-110 smooth-transition">
                        {isFolder(file.mimeType) ? '📁' : getFileIcon(file.mimeType)}
                    </span>
                    <div className="min-w-0 flex-1">
                        <p className="font-medium truncate group-hover:text-primary smooth-transition">{file.name}</p>
                        {watch && watch.time > 0 && (
                            <div className="mt-1 flex items-center gap-2">
                                <div className="h-1 w-28 rounded-full bg-white/10 overflow-hidden">
                                    <div
                                        className="h-full bg-primary"
                                        style={{ width: progressPct > 0 ? `${progressPct}%` : '100%' }}
                                    />
                                </div>
                                <span className="text-[11px] text-primary tabular-nums">
                                    {formatPlayhead(watch.time)}
                                </span>
                            </div>
                        )}
                        <p className="text-xs text-muted-foreground/80 md:hidden">
                            {file.size && formatFileSize(file.size)}
                        </p>
                    </div>
                </div>
            </td>

            <td className={`p-4 text-sm text-muted-foreground/80 ${viewMode === 'details' ? '' : 'hidden'}`}>
                <span className="capitalize">{file.category}</span>
            </td>

            <td className={`p-4 text-sm text-muted-foreground/80 ${viewMode === 'details' ? '' : 'hidden'}`}>
                {file.size ? formatFileSize(file.size) : '-'}
            </td>

            <td className={`p-4 text-sm text-muted-foreground/80 ${viewMode === 'details' ? '' : 'hidden'}`}>
                {/* Rendered in the viewer's local timezone, which the server
                    cannot know — keep the mismatch from tripping hydration. */}
                <span suppressHydrationWarning>{file.modifiedTime ? formatDate(file.modifiedTime) : '-'}</span>
            </td>

            <td className="p-4">
                <div className="flex items-center justify-end gap-2 smooth-transition">
                    {onTogglePin && (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onTogglePin();
                            }}
                            className={`p-2 rounded-full smooth-transition border ${pinned
                                ? 'bg-amber-400/90 text-black border-amber-300'
                                : 'opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-amber-300 border-white/10 hover:bg-white/10'}`}
                            title={pinned ? 'Remove from My List' : 'Add to My List'}
                            aria-label={pinned ? 'Remove from My List' : 'Add to My List'}
                        >
                            <Star className="h-4 w-4" fill={pinned ? 'currentColor' : 'none'} />
                        </button>
                    )}

                    <span className="flex items-center gap-2 opacity-0 group-hover:opacity-100 smooth-transition">
                    {canPreview && (
                        <button
                            onClick={(e) => onPreview(e, file)}
                            className="p-2 hover:bg-primary hover:text-primary-foreground text-primary rounded-full smooth-transition border border-primary/20 hover:border-transparent shadow-[0_0_10px_rgba(var(--primary),0.2)]"
                            title="Preview"
                        >
                            <Eye className="h-4 w-4" />
                        </button>
                    )}

                    {!isFolder(file.mimeType) && (
                        <button
                            onClick={(e) => onDownload(e, file)}
                            className="p-2 hover:bg-white/20 hover:text-white text-muted-foreground rounded-full smooth-transition border border-white/10"
                            title="Download"
                        >
                            <Download className="h-4 w-4" />
                        </button>
                    )}
                    </span>
                </div>
            </td>
        </tr>
    );
});

export default function FileList({ files, onFileClick, viewMode = 'list' }: FileListProps) {
    const { setCurrentMediaFile, setImageViewerOpen, setVideoPlayerOpen } = useUIStore();
    const tbodyRef = useRef<HTMLTableSectionElement>(null);
    const watchHistory = useWatchHistory();
    const myList = useMyList();
    const watchByFile = useMemo(() => {
        const map = new Map<string, WatchEntry>();
        for (const entry of watchHistory) {
            if (entry.kind === 'drive') map.set(entry.id, entry);
        }
        return map;
    }, [watchHistory]);
    const pinnedIds = useMemo(
        () => new Set(myList.filter((entry) => entry.kind === 'drive').map((entry) => entry.id)),
        [myList]
    );
    // Progress saved by the old player (`vid_progress_<id>` numbers without a
    // title or duration) — still worth a resume hint on the card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const legacyResume = useMemo(() => getLegacyResumeMap(), [watchHistory]);
    const watchFor = (id: string) => watchByFile.get(id) ?? (legacyResume[id] ? ({ kind: 'drive', id, title: '', time: legacyResume[id], updatedAt: 0 } as WatchEntry) : undefined);

    const handlePreview = useCallback((e: React.MouseEvent, file: DriveFile) => {
        e.stopPropagation();
        setCurrentMediaFile(file);
        if (isImage(file.mimeType)) {
            setImageViewerOpen(true);
        } else if (isVideo(file.mimeType)) {
            setVideoPlayerOpen(true);
        }
    }, [setCurrentMediaFile, setImageViewerOpen, setVideoPlayerOpen]);

    const handleDownload = useCallback((e: React.MouseEvent, file: DriveFile) => {
        e.stopPropagation();
        window.open(`/api/download/${file.id}`, '_blank');
    }, []);

    const virtualizer = useVirtualizer({
        count: files.length,
        getScrollElement: () => document.documentElement,
        estimateSize: () => ROW_HEIGHT,
        overscan: 10, // Render 10 extra rows for smooth scrolling
    });

    if (files.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center py-32 text-center">
                <div className="text-6xl mb-6 animate-float">📭</div>
                <h3 className="text-xl font-semibold mb-2 bg-gradient-to-r from-primary to-accent bg-clip-text text-transparent">No files found</h3>
                <p className="text-sm text-muted-foreground/80">
                    Try adjusting your search or filters
                </p>
            </div>
        );
    }

    const virtualRows = virtualizer.getVirtualItems();

    return (
        <div className="glass-panel rounded-xl overflow-hidden m-4 border border-white/5">
            <div className="overflow-x-auto">
                <table className="w-full">
                    <thead>
                        <tr className="border-b border-white/5 bg-white/5">
                            <th className="text-left p-4 font-medium text-sm text-muted-foreground">Name</th>
                            <th className={`text-left p-4 font-medium text-sm text-muted-foreground ${viewMode === 'details' ? '' : 'hidden'}`}>Type</th>
                            <th className={`text-left p-4 font-medium text-sm text-muted-foreground ${viewMode === 'details' ? '' : 'hidden'}`}>Size</th>
                            <th className={`text-left p-4 font-medium text-sm text-muted-foreground ${viewMode === 'details' ? '' : 'hidden'}`}>Modified</th>
                            <th className="text-right p-4 font-medium text-sm text-muted-foreground">Actions</th>
                        </tr>
                    </thead>
                    <tbody ref={tbodyRef}>
                        {/* Spacer row for items above the visible window */}
                        {virtualRows.length > 0 && virtualRows[0].start > 0 && (
                            <tr>
                                <td colSpan={5} style={{ height: virtualRows[0].start, padding: 0, border: 'none' }} />
                            </tr>
                        )}

                        {virtualRows.map((virtualRow) => {
                            const file = files[virtualRow.index];
                            return (
                                <FileRow
                                    key={file.id}
                                    file={file}
                                    index={virtualRow.index}
                                    totalFiles={files.length}
                                    viewMode={viewMode}
                                    onFileClick={onFileClick}
                                    onPreview={handlePreview}
                                    onDownload={handleDownload}
                                    watch={watchFor(file.id)}
                                    pinned={pinnedIds.has(file.id)}
                                    onTogglePin={() =>
                                        toggleMyListEntry({
                                            kind: 'drive',
                                            id: file.id,
                                            title: file.name,
                                            mimeType: file.mimeType,
                                            poster: file.thumbnailLink,
                                            size: file.size,
                                        })
                                    }
                                />
                            );
                        })}

                        {/* Spacer row for items below the visible window */}
                        {virtualRows.length > 0 && (
                            <tr>
                                <td
                                    colSpan={5}
                                    style={{
                                        height: virtualizer.getTotalSize() - (virtualRows[virtualRows.length - 1].end),
                                        padding: 0,
                                        border: 'none',
                                    }}
                                />
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
