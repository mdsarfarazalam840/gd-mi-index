'use client';

import { memo, useMemo, useState } from 'react';
import { Download, Eye, MoreVertical, Clock, Star, Play, Share2 } from 'lucide-react';
import { DriveFile } from '@/types';
import { formatFileSize, formatRelativeDate, getFileIcon, getFileTypeColor, isFolder, isImage, isVideo } from '@/utils/fileHelpers';
import { formatPlayhead } from '@/lib/user-library';
import { mediaBadges, parseMediaName } from '@/lib/media-meta';
import ShareDialog from '@/components/ShareDialog';
import Image from 'next/image';

interface FileCardProps {
    file: DriveFile;
    onClick: () => void;
    onDownload?: () => void;
    onPreview?: () => void;
    /** Saved playhead for this file (Continue Watching). */
    watch?: { time: number; duration?: number };
    /** True when the file is in My List. */
    pinned?: boolean;
    onTogglePin?: () => void;
}

export default memo(function FileCard({ file, onClick, onDownload, onPreview, watch, pinned, onTogglePin }: FileCardProps) {
    const [shareOpen, setShareOpen] = useState(false);
    const canPreview = isImage(file.mimeType) || isVideo(file.mimeType);
    const showThumbnail = file.thumbnailLink && isImage(file.mimeType);
    const progressPct = watch && watch.duration && watch.duration > 0
        ? Math.max(0, Math.min(100, (watch.time / watch.duration) * 100))
        : 0;
    // Quality badges straight from the filename (1080p / HEVC 10-bit / DDP 5.1 / languages).
    const badges = useMemo(() => {
        const meta = parseMediaName(file.name);
        return meta.hasMediaInfo ? mediaBadges(meta, 4) : [];
    }, [file.name]);

    return (
        <div
            className="group relative glass-panel rounded-xl overflow-hidden hover:border-primary/30 card-hover cursor-pointer"
            onClick={onClick}
            // Read by the client-only MediaWarmer (hover prefetch): keeps the
            // warming code out of the server/edge bundle.
            data-warm-id={file.id}
            data-warm-name={file.name}
            data-warm-mime={file.mimeType}
        >
            {/* Thumbnail/Icon */}
            <div className="relative aspect-video bg-white/[0.02] group-hover:bg-white/[0.04] smooth-transition flex items-center justify-center overflow-hidden">
                {showThumbnail ? (
                    <Image
                        src={file.thumbnailLink!}
                        alt={file.name}
                        fill
                        className="object-cover"
                        sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                        unoptimized
                    />
                ) : (
                    <div className="text-6xl">
                        {isFolder(file.mimeType) ? '📁' : getFileIcon(file.mimeType)}
                    </div>
                )}

                {/* My List toggle */}
                {onTogglePin && (
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            onTogglePin();
                        }}
                        className={`absolute top-2 right-2 z-10 p-1.5 rounded-full backdrop-blur-md border transition-all ${pinned
                            ? 'bg-amber-400/90 text-black border-amber-300 opacity-100'
                            : 'bg-black/40 text-white/80 border-white/10 opacity-0 group-hover:opacity-100 hover:bg-black/60'}`}
                        title={pinned ? 'Remove from My List' : 'Add to My List'}
                        aria-label={pinned ? 'Remove from My List' : 'Add to My List'}
                    >
                        <Star className="h-3.5 w-3.5" fill={pinned ? 'currentColor' : 'none'} />
                    </button>
                )}

                {/* Playback progress (Continue Watching) */}
                {watch && watch.time > 0 && (
                    <div className="absolute bottom-0 left-0 right-0 z-10">
                        <div className="h-1 bg-black/50">
                            <div
                                className="h-full bg-primary shadow-[0_0_8px_rgba(var(--primary),0.8)]"
                                style={{ width: progressPct > 0 ? `${progressPct}%` : '100%' }}
                            />
                        </div>
                    </div>
                )}

                {/* Overlay on hover */}
                <div className="absolute inset-0 bg-black/20 backdrop-blur-[2px] group-hover:bg-black/40 smooth-transition flex items-center justify-center gap-3 opacity-0 group-hover:opacity-100">
                    {canPreview && onPreview && (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onPreview();
                            }}
                            className="p-2.5 bg-primary/80 hover:bg-primary text-primary-foreground rounded-full smooth-transition hover:scale-110 shadow-[0_0_15px_rgba(var(--primary),0.5)]"
                            title="Preview"
                        >
                            <Eye className="h-4 w-4" />
                        </button>
                    )}

                    {!isFolder(file.mimeType) && onDownload && (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onDownload();
                            }}
                            className="p-2.5 bg-white/10 hover:bg-white/20 text-white backdrop-blur-md rounded-full smooth-transition hover:scale-110 border border-white/10"
                            title="Download"
                        >
                            <Download className="h-4 w-4" />
                        </button>
                    )}

                    {!isFolder(file.mimeType) && (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                setShareOpen(true);
                            }}
                            className="p-2.5 bg-white/10 hover:bg-white/20 text-white backdrop-blur-md rounded-full smooth-transition hover:scale-110 border border-white/10"
                            title="Share link"
                        >
                            <Share2 className="h-4 w-4" />
                        </button>
                    )}
                </div>
            </div>

            {shareOpen && (
                <span onClick={(e) => e.stopPropagation()}>
                    <ShareDialog file={file} onClose={() => setShareOpen(false)} />
                </span>
            )}

            {/* File Info */}
            <div className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-medium truncate flex-1 group-hover:text-primary smooth-transition" title={file.name}>
                        {file.name}
                    </h3>
                    <button
                        onClick={(e) => e.stopPropagation()}
                        className="p-1 opacity-0 group-hover:opacity-100 hover:bg-accent rounded smooth-transition"
                    >
                        <MoreVertical className="h-4 w-4" />
                    </button>
                </div>

                {badges.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                        {badges.map((badge) => (
                            <span
                                key={badge}
                                className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-primary/10 text-primary border border-primary/20 whitespace-nowrap"
                            >
                                {badge}
                            </span>
                        ))}
                    </div>
                )}

                <div className="flex items-center justify-between text-xs">
                    <span className={`px-2 py-1 rounded-full ${getFileTypeColor(file.category)}`}>
                        {file.category}
                    </span>

                    {watch && watch.time > 0 ? (
                        <span className="flex items-center gap-1 text-primary font-medium">
                            <Play className="h-3 w-3" fill="currentColor" />
                            {formatPlayhead(watch.time)}
                        </span>
                    ) : file.size ? (
                        <span className="text-muted-foreground">
                            {formatFileSize(file.size)}
                        </span>
                    ) : null}
                </div>

                {file.modifiedTime && (
                    <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Clock className="h-3 w-3" />
                        {/* Relative time is computed against "now" on the server
                            and again in the browser, so the two can differ by a
                            minute at a boundary. */}
                        <span suppressHydrationWarning>{formatRelativeDate(file.modifiedTime)}</span>
                    </div>
                )}
            </div>
        </div>
    );
});
