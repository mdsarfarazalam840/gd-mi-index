import { create } from 'zustand';
import { FileStore } from '@/types';

export const useFileStore = create<FileStore>((set) => ({
    // `files` holds the COMPLETE listing for the current folder (all Drive
    // pages walked server-side). Filtering, sorting and pagination are all
    // done client-side over this full set, so filters apply from page 1 and
    // the last page is always known.
    files: [],
    currentFolder: null,
    breadcrumbs: [{ id: 'root', name: 'Home' }],
    viewMode: 'grid',
    isLoading: false,
    error: null,
    searchQuery: '',
    filters: { query: '' },
    selectedFiles: [],

    // 0-based index of the page currently displayed.
    currentPage: 0,

    setFiles: (files) => set({ files }),

    setPage: (pageIndex) => set({ currentPage: pageIndex }),

    resetPagination: () => set({ currentPage: 0 }),

    setCurrentFolder: (folderId) =>
        set({
            currentFolder: folderId,
            files: [],
            currentPage: 0,
        }),

    setBreadcrumbs: (breadcrumbs) => set({ breadcrumbs }),

    setViewMode: (mode) => set({ viewMode: mode }),

    setIsLoading: (loading) => set({ isLoading: loading }),

    setError: (error) => set({ error }),

    setSearchQuery: (query) =>
        set((state) => ({
            searchQuery: query,
            filters: { ...state.filters, query },
        })),

    setFilters: (filters) =>
        set((state) => ({
            // Any filter change resets to the first page so results are visible
            // from page 1 rather than stranded on a later page.
            currentPage: 0,
            filters: { ...state.filters, ...filters },
        })),

    toggleFileSelection: (fileId) =>
        set((state) => ({
            selectedFiles: state.selectedFiles.includes(fileId)
                ? state.selectedFiles.filter((id) => id !== fileId)
                : [...state.selectedFiles, fileId],
        })),

    clearSelection: () => set({ selectedFiles: [] }),
}));
