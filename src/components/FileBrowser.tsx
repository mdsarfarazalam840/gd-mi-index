'use client';

import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useFileStore } from '@/store/useFileStore';
import { useUIStore } from '@/store/useUIStore';
import { useFramexStore } from '@/store/useFramexStore';
import { DriveFile } from '@/types';
import { isFolder } from '@/utils/fileHelpers';
import ViewToggle from '@/components/ViewToggle';
import dynamic from 'next/dynamic';
import FileGrid from '@/components/FileGrid';
import FileList from '@/components/FileList';
import Pagination from '@/components/Pagination';
import LibraryShelves from '@/components/LibraryShelves';
import VersionGroups, { type VersionGroup } from '@/components/VersionGroups';
import { collectFacets, matchesMediaFilters, mediaGroupKey, parseMediaName, type ActiveMediaFilters } from '@/lib/media-meta';
import { Layers, Loader2, X } from 'lucide-react';

const EMPTY_QUICK_FILTERS: ActiveMediaFilters = { resolutions: [], codecs: [], languages: [], tags: [] };
const VIDEO_EXT_RE = /\.(mkv|mp4|m4v|avi|mov|webm|wmv|flv|ts|m2ts|mpg|mpeg)$/i;

function isVideoFile(file: DriveFile): boolean {
    return file.category === 'video' || (file.mimeType || '').startsWith('video/') || VIDEO_EXT_RE.test(file.name);
}

function QuickChip({ label, count, active, onClick }: { label: string; count: number; active: boolean; onClick: () => void }) {
    return (
        <button
            onClick={onClick}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs border smooth-transition ${active
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-white/5 border-white/10 text-foreground hover:bg-white/10'}`}
            aria-pressed={active}
        >
            {label}
            <span className={`text-[10px] ${active ? 'text-primary-foreground/70' : 'text-muted-foreground'}`}>{count}</span>
        </button>
    );
}

const FilterPanel = dynamic(() => import('@/components/FilterPanel'), { ssr: false });
const ImageViewer = dynamic(() => import('@/components/ImageViewer'), { ssr: false });
const VideoPlayer = dynamic(() => import('@/components/VideoPlayerMovi'), { ssr: false });
const FramexPlayer = dynamic(() => import('@/components/FramexPlayer'), { ssr: false });
const FramexBrowser = dynamic(() => import('@/components/FramexBrowser'), { ssr: false });
const FramexDeepLink = dynamic(() => import('@/components/FramexDeepLink'), { ssr: false });
// Client-only: warms the player chunk and, on card hover, the movi engine.
const MediaWarmer = dynamic(() => import('@/components/MediaWarmer'), { ssr: false });
const UrlSync = dynamic(() => import('@/components/UrlSync'), { ssr: false });
const CommandPalette = dynamic(() => import('@/components/CommandPalette'), { ssr: false });

const PAGE_SIZE = 50;

interface FileBrowserProps {
    initialFiles: DriveFile[];
}

export default function FileBrowser({ initialFiles }: FileBrowserProps) {
    const {
        files,
        setFiles,
        setPage,
        resetPagination,
        currentPage,
        currentFolder,
        setCurrentFolder,
        breadcrumbs,
        setBreadcrumbs,
        viewMode,
        isLoading,
        setIsLoading,
        setError,
        searchQuery,
        setSearchQuery,
        filters,
    } = useFileStore();

    // Subscribe to viewer open-state so their dynamic chunks load only on demand
    const imageViewerOpen = useUIStore((s) => s.imageViewerOpen);
    const videoPlayerOpen = useUIStore((s) => s.videoPlayerOpen);
    const framexRequest = useFramexStore((s) => s.request);
    const framexBrowserOpen = useFramexStore((s) => s.browserOpen);

    // First mount uses the server-rendered first page: refetch the complete
    // listing quietly (no spinner, no scroll) so the rest appears seamlessly.
    const isFirstFetchRef = useRef(initialFiles.length > 0);

    // Quick media filters (from the parsed filenames of the current listing).
    const [quickFilters, setQuickFilters] = useState<ActiveMediaFilters>(EMPTY_QUICK_FILTERS);
    const [showVersions, setShowVersions] = useState(false);

    // Seed the store from the server-rendered first page, once.
    useEffect(() => {
        if (initialFiles.length > 0) {
            setFiles(initialFiles);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Fetch the COMPLETE listing for the current folder (or search results).
    // The API walks all Drive pages, so a single fetch returns everything;
    // filtering, sorting and pagination all happen client-side below.
    const fetchListing = useCallback(async () => {
        // Quiet refetch after the server render: keep the current view on
        // screen and swap in the full listing when it arrives.
        const quiet = isFirstFetchRef.current;
        isFirstFetchRef.current = false;

        if (!quiet) {
            setIsLoading(true);
            window.scrollTo({ top: 0, behavior: 'instant' });
        }
        setError(null);

        try {
            if (searchQuery.trim()) {
                const response = await fetch(`/api/search?q=${encodeURIComponent(searchQuery)}`);
                const result = await response.json();
                if (!response.ok) throw new Error(result.error || 'Failed to search files');
                setFiles(result.data || []);
                return;
            }

            const url = `/api/files?folderId=${currentFolder || 'root'}`;
            const response = await fetch(url);
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || 'Failed to fetch files');

            setFiles(result.data || []);
        } catch (error: any) {
            console.error('Error loading files:', error);
            // A failed background refetch keeps the server-rendered page.
            if (!quiet) {
                setError(error.message || 'Failed to load files');
                setFiles([]);
            }
        } finally {
            if (!quiet) setIsLoading(false);
        }
    }, [currentFolder, searchQuery, setFiles, setIsLoading, setError]);

    // Reload the full listing whenever the folder or search query changes.
    useEffect(() => {
        resetPagination();
        setQuickFilters(EMPTY_QUICK_FILTERS);
        setShowVersions(false);
        fetchListing();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentFolder, searchQuery]);

    // ── Media-aware helpers over the current listing ─────────────────────────
    const videoNames = useMemo(() => files.filter(isVideoFile).map((file) => file.name), [files]);
    const facets = useMemo(() => collectFacets(videoNames), [videoNames]);

    const activeQuickCount =
        quickFilters.resolutions.length + quickFilters.codecs.length + quickFilters.languages.length + quickFilters.tags.length;

    const toggleQuickFilter = useCallback((group: keyof ActiveMediaFilters, value: string) => {
        setQuickFilters((prev) => {
            const current = prev[group];
            const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
            return { ...prev, [group]: next };
        });
        setPage(0);
    }, [setPage]);

    // Different releases of the same title in this listing (version groups).
    const versionGroups = useMemo<VersionGroup[]>(() => {
        const byKey = new Map<string, DriveFile[]>();
        for (const file of files) {
            if (isVideoFile(file)) {
                const meta = parseMediaName(file.name);
                const key = mediaGroupKey(file.name, meta);
                if (!key) continue;
                const list = byKey.get(key);
                if (list) list.push(file);
                else byKey.set(key, [file]);
            }
        }
        return [...byKey.entries()]
            .filter(([, groupFiles]) => groupFiles.length > 1)
            .map(([key, groupFiles]) => {
                const meta = parseMediaName(groupFiles[0].name);
                return { key, title: meta.title, year: meta.year, files: groupFiles };
            })
            .sort((a, b) => b.files.length - a.files.length);
    }, [files]);

    // Filter + sort the FULL listing. This is the complete result set the
    // pagination bar operates over, so filters take effect from page 1.
    const filteredFiles = useMemo(() => {
        let filtered = [...files];

        // Category filter. "folder" is a pseudo-category matched by mimeType,
        // everything else matches the precomputed `category` field.
        if (filters.category) {
            if (filters.category === 'folder') {
                filtered = filtered.filter((file) => isFolder(file.mimeType));
            } else {
                filtered = filtered.filter((file) => file.category === filters.category);
            }
        }

        // Quick media chips (4K / HEVC / Hindi / 10-bit…) — all active chips
        // must match, which is what makes them useful for narrowing.
        if (activeQuickCount > 0) {
            filtered = filtered.filter((file) => matchesMediaFilters(file.name, quickFilters));
        }

        const [sortField, sortOrder] = (filters.sortBy || 'name_asc').split('_');

        filtered.sort((a, b) => {
            let comparison = 0;
            if (sortField === 'name') {
                comparison = a.name.localeCompare(b.name);
            } else if (sortField === 'size') {
                comparison = parseInt(a.size || '0') - parseInt(b.size || '0');
            } else if (sortField === 'date') {
                const dateA = new Date(a.modifiedTime || 0).getTime();
                const dateB = new Date(b.modifiedTime || 0).getTime();
                comparison = dateA - dateB;
            }
            return sortOrder === 'desc' ? -comparison : comparison;
        });

        return filtered;
    }, [files, filters, quickFilters, activeQuickCount]);

    // Client-side pagination over the filtered set.
    const totalPages = Math.max(1, Math.ceil(filteredFiles.length / PAGE_SIZE));

    // Clamp the current page if filtering shrank the result set below it.
    useEffect(() => {
        if (currentPage > totalPages - 1) {
            setPage(totalPages - 1);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [totalPages]);

    const safePage = Math.min(currentPage, totalPages - 1);
    const displayedFiles = useMemo(
        () => filteredFiles.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE),
        [filteredFiles, safePage]
    );

    const handlePageChange = (pageIndex: number) => {
        window.scrollTo({ top: 0, behavior: 'instant' });
        setPage(pageIndex);
    };

    const handleFileClick = (file: DriveFile) => {
        if (isFolder(file.mimeType)) {
            window.scrollTo({ top: 0, behavior: 'instant' });
            // Clear search query so we list folder contents instead of searching
            setSearchQuery('');
            setCurrentFolder(file.id);
            setBreadcrumbs([...breadcrumbs, { id: file.id, name: file.name }]);
        }
    };

    return (
        <>
            {/* Toolbar */}
            <div className="sticky top-16 z-40 bg-background/80 dark:bg-white/[0.02] backdrop-blur-xl border-b border-border dark:border-white/5 shadow-[0_4px_30px_0_rgba(0,0,0,0.05)] dark:shadow-[0_4px_30px_0_rgba(0,0,0,0.1)] transition-all duration-300">
                <div className="container max-w-screen-2xl px-4 py-3 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                        <h2 className="text-lg font-semibold text-foreground">
                            {searchQuery ? `Search: "${searchQuery}"` : breadcrumbs[breadcrumbs.length - 1]?.name || 'Drive'}
                        </h2>
                        <span className="text-sm font-medium bg-muted dark:bg-white/10 px-2.5 py-0.5 rounded-full text-muted-foreground border border-border dark:border-white/5">
                            {filteredFiles.length} {filteredFiles.length === 1 ? 'item' : 'items'}
                        </span>
                    </div>

                    <div className="flex items-center gap-2">
                        {versionGroups.length > 0 && (
                            <button
                                onClick={() => setShowVersions((open) => !open)}
                                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-foreground smooth-transition"
                                title="Different releases of the same title in this folder"
                            >
                                <Layers className="h-3.5 w-3.5 text-primary" />
                                Versions
                                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-primary/20 text-primary">{versionGroups.length}</span>
                            </button>
                        )}
                        <FilterPanel />
                        <ViewToggle />
                    </div>
                </div>
            </div>

            {/* Main Content */}
            <main className="container max-w-screen-2xl mx-auto py-6">
                {/* Continue Watching / My List — home view only. */}
                {!searchQuery.trim() && !currentFolder && <LibraryShelves />}

                {/* Quick media chips parsed from the filenames in this listing. */}
                {(facets.resolutions.length > 1 || facets.languages.length > 0 || facets.tags.length > 0 || facets.codecs.length > 0) && (
                    <div className="px-4 pt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-xs text-muted-foreground mr-1">Quick filters:</span>
                        {facets.resolutions.map(({ key, count }) => (
                            <QuickChip key={key} label={`${key}`} count={count} active={quickFilters.resolutions.includes(key)} onClick={() => toggleQuickFilter('resolutions', key)} />
                        ))}
                        {facets.codecs.map(({ key, count }) => (
                            <QuickChip key={key} label={key} count={count} active={quickFilters.codecs.includes(key)} onClick={() => toggleQuickFilter('codecs', key)} />
                        ))}
                        {facets.tags.map(({ key, count }) => (
                            <QuickChip key={key} label={key} count={count} active={quickFilters.tags.includes(key)} onClick={() => toggleQuickFilter('tags', key)} />
                        ))}
                        {facets.languages.map(({ key, count }) => (
                            <QuickChip key={key} label={key} count={count} active={quickFilters.languages.includes(key)} onClick={() => toggleQuickFilter('languages', key)} />
                        ))}
                        {activeQuickCount > 0 && (
                            <button
                                onClick={() => setQuickFilters(EMPTY_QUICK_FILTERS)}
                                className="ml-1 inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs text-muted-foreground hover:text-foreground hover:bg-white/10 smooth-transition"
                                title="Clear quick filters"
                            >
                                <X className="h-3 w-3" /> Clear
                            </button>
                        )}
                    </div>
                )}

                {isLoading ? (
                    <div className="flex flex-col items-center justify-center py-32 animate-fade-in">
                        <div className="relative">
                            <Loader2 className="h-12 w-12 animate-spin text-primary mb-6 drop-shadow-[0_0_15px_rgba(var(--primary),0.8)]" />
                            <div className="absolute inset-0 h-12 w-12 animate-ping bg-primary/20 rounded-full" />
                        </div>
                        <p className="text-lg font-medium text-muted-foreground/80 animate-pulse">Scanning Drive...</p>
                    </div>
                ) : (
                    <>
                        {viewMode === 'grid' ? (
                            <FileGrid files={displayedFiles} onFileClick={handleFileClick} />
                        ) : (
                            <FileList
                                files={displayedFiles}
                                onFileClick={handleFileClick}
                                viewMode={viewMode === 'details' ? 'details' : 'list'}
                            />
                        )}

                        <Pagination
                            currentPage={safePage}
                            totalPages={totalPages}
                            isLoading={isLoading}
                            onPageChange={handlePageChange}
                        />
                    </>
                )}
            </main>

            {showVersions && (
                <VersionGroups
                    groups={versionGroups}
                    onClose={() => setShowVersions(false)}
                    onPlay={(file) => {
                        const ui = useUIStore.getState();
                        ui.setCurrentMediaFile(file);
                        ui.setVideoPlayerOpen(true);
                        setShowVersions(false);
                    }}
                />
            )}

            {/* Media Viewers — mount only when open so their chunks load on demand */}
            {imageViewerOpen && <ImageViewer />}
            {videoPlayerOpen && <VideoPlayer />}
            {(framexBrowserOpen || framexRequest) && <FramexBrowser />}
            {framexRequest && <FramexPlayer />}
            <FramexDeepLink />
            <MediaWarmer />
            <UrlSync />
            <CommandPalette />
        </>
    );
}
