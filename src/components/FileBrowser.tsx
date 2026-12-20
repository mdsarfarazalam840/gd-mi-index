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
import { Loader2 } from 'lucide-react';

const FilterPanel = dynamic(() => import('@/components/FilterPanel'), { ssr: false });
const ImageViewer = dynamic(() => import('@/components/ImageViewer'), { ssr: false });
const VideoPlayer = dynamic(() => import('@/components/VideoPlayerMovi'), { ssr: false });
const FramexPlayer = dynamic(() => import('@/components/FramexPlayer'), { ssr: false });
const FramexBrowser = dynamic(() => import('@/components/FramexBrowser'), { ssr: false });
const FramexDeepLink = dynamic(() => import('@/components/FramexDeepLink'), { ssr: false });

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
        fetchListing();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentFolder, searchQuery]);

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
    }, [files, filters]);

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
                        <FilterPanel />
                        <ViewToggle />
                    </div>
                </div>
            </div>

            {/* Main Content */}
            <main className="container max-w-screen-2xl mx-auto py-6">
                {/* Continue Watching / My List — home view only. */}
                {!searchQuery.trim() && !currentFolder && <LibraryShelves />}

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

            {/* Media Viewers — mount only when open so their chunks load on demand */}
            {imageViewerOpen && <ImageViewer />}
            {videoPlayerOpen && <VideoPlayer />}
            {(framexBrowserOpen || framexRequest) && <FramexBrowser />}
            {framexRequest && <FramexPlayer />}
            <FramexDeepLink />
        </>
    );
}
