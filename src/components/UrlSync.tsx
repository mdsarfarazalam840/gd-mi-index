'use client';

import { useEffect, useRef } from 'react';
import { useFileStore } from '@/store/useFileStore';

// ---------------------------------------------------------------------------
// Keeps the browser URL and the file-browser state in sync, so views are
// shareable and reload-safe and the Back/Forward buttons navigate:
//
//   ?folder=<id>&q=<search>&view=list&sort=size_desc&cat=video&page=2
//
// Folder and search changes push a history entry; view/sort/page changes
// replace the current one. Unknown params (e.g. ?watch=…) are preserved.
// ---------------------------------------------------------------------------

const SYNCED_PARAMS = ['folder', 'q', 'view', 'sort', 'cat', 'page'];

function applyFromUrl(search: string): void {
    const params = new URLSearchParams(search);
    const store = useFileStore.getState();

    const folder = params.get('folder');
    const query = params.get('q') || '';
    const view = params.get('view');
    const sort = params.get('sort');
    const cat = params.get('cat');
    const page = Number(params.get('page') || '1');

    store.setSearchQuery(query);
    store.setFilters({ sortBy: sort || 'name_asc', category: cat || undefined });
    if (view === 'grid' || view === 'list' || view === 'details') store.setViewMode(view);
    else store.setViewMode('grid');

    const nextFolder = folder || null;
    if (nextFolder !== (store.currentFolder ?? null)) {
        store.setCurrentFolder(nextFolder);
        if (nextFolder) {
            fetch(`/api/path?fileId=${encodeURIComponent(nextFolder)}`)
                .then((response) => response.json())
                .then((data) => {
                    if (Array.isArray(data?.path) && useFileStore.getState().currentFolder === nextFolder) {
                        useFileStore.getState().setBreadcrumbs(data.path);
                    }
                })
                .catch(() => {
                    /* keep whatever breadcrumbs are there */
                });
        } else {
            store.setBreadcrumbs([{ id: 'root', name: 'Home' }]);
        }
    }

    store.setPage(Number.isFinite(page) && page > 1 ? page - 1 : 0);
}

export default function UrlSync() {
    const hydrated = useRef(false);
    const prevNav = useRef('');

    const currentFolder = useFileStore((s) => s.currentFolder);
    const searchQuery = useFileStore((s) => s.searchQuery);
    const viewMode = useFileStore((s) => s.viewMode);
    const filters = useFileStore((s) => s.filters);
    const currentPage = useFileStore((s) => s.currentPage);

    // 1. Read the URL once on mount (deep link / reload).
    useEffect(() => {
        if (window.location.search) applyFromUrl(window.location.search);
        const store = useFileStore.getState();
        prevNav.current = `${store.currentFolder || 'root'}|${store.searchQuery.trim()}`;
        hydrated.current = true;
    }, []);

    // 2. Write state changes back into the URL.
    useEffect(() => {
        if (!hydrated.current) return;

        const params = new URLSearchParams(window.location.search);
        for (const key of SYNCED_PARAMS) params.delete(key);

        if (currentFolder && currentFolder !== 'root') params.set('folder', currentFolder);
        const query = searchQuery.trim();
        if (query) params.set('q', query);
        if (viewMode !== 'grid') params.set('view', viewMode);
        const sortBy = filters.sortBy || 'name_asc';
        if (sortBy !== 'name_asc') params.set('sort', sortBy);
        if (filters.category) params.set('cat', filters.category);
        if (currentPage > 0) params.set('page', String(currentPage + 1));

        const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
        const currentUrl = `${window.location.pathname}${window.location.search}`;
        if (nextUrl === currentUrl) return;

        const navKey = `${currentFolder || 'root'}|${query}`;
        const push = prevNav.current !== '' && prevNav.current !== navKey;
        prevNav.current = navKey;

        if (push) window.history.pushState(null, '', nextUrl);
        else window.history.replaceState(null, '', nextUrl);
    }, [currentFolder, searchQuery, viewMode, filters, currentPage]);

    // 3. Back / Forward → apply the URL back into the store.
    useEffect(() => {
        const onPopState = () => {
            applyFromUrl(window.location.search);
            const store = useFileStore.getState();
            prevNav.current = `${store.currentFolder || 'root'}|${store.searchQuery.trim()}`;
        };
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, []);

    return null;
}
