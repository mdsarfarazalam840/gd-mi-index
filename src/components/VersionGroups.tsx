'use client';

import { useEffect } from 'react';
import { X, Play, Download, Layers } from 'lucide-react';
import { DriveFile } from '@/types';
import { mediaBadges, parseMediaName } from '@/lib/media-meta';
import { formatFileSize } from '@/utils/fileHelpers';

// ---------------------------------------------------------------------------
// "Versions" sheet: different releases of the same title in the current folder
// (e.g. a 1080p HEVC 10-bit DDP 5.1 and a 720p AVC copy) grouped by the parsed
// title + year, so the viewer can see what they have and pick one.
// ---------------------------------------------------------------------------

export interface VersionGroup {
    key: string;
    title: string;
    year?: number;
    files: DriveFile[];
}

interface VersionGroupsProps {
    groups: VersionGroup[];
    onClose: () => void;
    onPlay: (file: DriveFile) => void;
}

function VersionRow({ file, onPlay }: { file: DriveFile; onPlay: (file: DriveFile) => void }) {
    const meta = parseMediaName(file.name);
    const badges = mediaBadges(meta, 5);

    return (
        <div className="flex items-center gap-3 p-3 rounded-lg hover:bg-white/5 smooth-transition">
            <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground truncate" title={file.name}>{file.name}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {badges.map((badge) => (
                        <span
                            key={badge}
                            className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-primary/10 text-primary border border-primary/20 whitespace-nowrap"
                        >
                            {badge}
                        </span>
                    ))}
                    {file.size && (
                        <span className="text-[11px] text-muted-foreground">{formatFileSize(file.size)}</span>
                    )}
                </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
                <button
                    onClick={() => onPlay(file)}
                    className="p-2 rounded-full bg-primary/20 hover:bg-primary text-primary hover:text-primary-foreground smooth-transition border border-primary/20"
                    title="Play this version"
                >
                    <Play className="h-4 w-4" fill="currentColor" />
                </button>
                <a
                    href={`/api/download/${file.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-2 rounded-full text-muted-foreground hover:text-white hover:bg-white/10 smooth-transition border border-white/10"
                    title="Download"
                >
                    <Download className="h-4 w-4" />
                </a>
            </div>
        </div>
    );
}

export default function VersionGroups({ groups, onClose, onPlay }: VersionGroupsProps) {
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    return (
        <div className="fixed inset-0 z-[95] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
            <div
                className="w-full max-w-3xl max-h-[80vh] overflow-hidden rounded-2xl bg-background border border-white/10 shadow-2xl flex flex-col"
                onClick={(event) => event.stopPropagation()}
            >
                <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
                    <div className="flex items-center gap-2">
                        <Layers className="h-4 w-4 text-primary" />
                        <h2 className="text-sm font-semibold text-foreground">
                            Multiple versions
                            <span className="ml-2 text-xs font-normal text-muted-foreground">{groups.length} titles</span>
                        </h2>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-2 rounded-lg text-muted-foreground hover:text-white hover:bg-white/10 smooth-transition"
                        title="Close (Esc)"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <div className="overflow-y-auto px-3 py-2 divide-y divide-white/5">
                    {groups.map((group) => (
                        <div key={group.key} className="py-2">
                            <div className="px-3 pt-2 pb-1 flex items-baseline gap-2">
                                <h3 className="text-sm font-medium text-foreground truncate">{group.title}</h3>
                                {group.year && <span className="text-xs text-muted-foreground">{group.year}</span>}
                                <span className="text-[11px] text-muted-foreground/70">{group.files.length} versions</span>
                            </div>
                            <div className="space-y-0.5">
                                {group.files.map((file) => (
                                    <VersionRow key={file.id} file={file} onPlay={onPlay} />
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
