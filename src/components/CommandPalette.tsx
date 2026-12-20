'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import {
    Search,
    HardDrive,
    Tv,
    SunMoon,
    Lock,
    Home,
    LayoutGrid,
    List,
    Rows3,
    Loader2,
    CornerDownLeft,
    Film,
    Play,
} from 'lucide-react';
import { useFileStore } from '@/store/useFileStore';
import { useUIStore } from '@/store/useUIStore';
import { useFramexStore } from '@/store/useFramexStore';
import { isFolder, isImage, isVideo } from '@/utils/fileHelpers';
import { clearWatchHistory } from '@/lib/user-library';
import type { DriveFile } from '@/types';
import type { FramexMedia } from '@/lib/framex';

// ---------------------------------------------------------------------------
// ⌘K / Ctrl+K command palette: jump to a Drive file or folder, search frameX
// titles to stream, or run quick app actions.
// ---------------------------------------------------------------------------

interface PaletteItem {
    key: string;
    group: 'actions' | 'drive' | 'framex';
    title: string;
    subtitle?: string;
    icon: React.ReactNode;
    run: () => void;
}

function openDriveFile(file: DriveFile) {
    const store = useFileStore.getState();
    const ui = useUIStore.getState();

    if (isFolder(file.mimeType)) {
        store.setSearchQuery('');
        store.setCurrentFolder(file.id);
        store.setBreadcrumbs([{ id: 'root', name: 'Home' }, { id: file.id, name: file.name }]);
        // Resolve the real breadcrumb chain for nested folders.
        fetch(`/api/path?fileId=${encodeURIComponent(file.id)}`)
            .then((response) => response.json())
            .then((data) => {
                if (Array.isArray(data?.path) && useFileStore.getState().currentFolder === file.id) {
                    useFileStore.getState().setBreadcrumbs(data.path);
                }
            })
            .catch(() => {
                /* keep the two-level fallback */
            });
        return;
    }
    if (isVideo(file.mimeType)) {
        ui.setCurrentMediaFile(file);
        ui.setVideoPlayerOpen(true);
        return;
    }
    if (isImage(file.mimeType)) {
        ui.setCurrentMediaFile(file);
        ui.setImageViewerOpen(true);
        return;
    }
    window.open(`/api/download/${file.id}`, '_blank');
}

export default function CommandPalette() {
    const { theme, setTheme } = useTheme();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [driveResults, setDriveResults] = useState<DriveFile[]>([]);
    const [framexResults, setFramexResults] = useState<FramexMedia[]>([]);
    const [loading, setLoading] = useState(false);
    const [activeIndex, setActiveIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    // Open/close triggers: Cmd/Ctrl+K and the header button's custom event.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
                event.preventDefault();
                setOpen((value) => !value);
            }
        };
        const onOpenEvent = () => setOpen(true);
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('gd:open-palette', onOpenEvent);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('gd:open-palette', onOpenEvent);
        };
    }, []);

    useEffect(() => {
        if (open) {
            setQuery('');
            setDriveResults([]);
            setFramexResults([]);
            setActiveIndex(0);
            window.setTimeout(() => inputRef.current?.focus(), 30);
        }
    }, [open]);

    // Debounced search across Drive + frameX.
    useEffect(() => {
        if (!open) return;
        const q = query.trim();
        if (q.length < 2) {
            setDriveResults([]);
            setFramexResults([]);
            setLoading(false);
            return;
        }
        setLoading(true);
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            Promise.allSettled([
                fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal }).then((r) => r.json()),
                fetch(`/api/framex/search?q=${encodeURIComponent(q)}&page=1`, { signal: controller.signal }).then((r) => r.json()),
            ]).then(([drive, framex]) => {
                if (controller.signal.aborted) return;
                const driveData = drive.status === 'fulfilled' && Array.isArray(drive.value?.data) ? drive.value.data : [];
                const framexData = framex.status === 'fulfilled' && Array.isArray(framex.value?.results) ? framex.value.results : [];
                setDriveResults(driveData.slice(0, 6));
                setFramexResults(framexData.slice(0, 6));
                setLoading(false);
                setActiveIndex(0);
            });
        }, 250);

        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [open, query]);

    const close = useCallback(() => setOpen(false), []);

    const goHome = useCallback(() => {
        const store = useFileStore.getState();
        store.setSearchQuery('');
        store.setFilters({ category: '' });
        store.setCurrentFolder('root');
        store.setBreadcrumbs([{ id: 'root', name: 'Home' }]);
        store.setPage(0);
    }, []);

    const lockSite = useCallback(async () => {
        try {
            await fetch('/api/access', { method: 'DELETE' });
        } finally {
            window.location.href = '/unlock';
        }
    }, []);

    const items = useMemo<PaletteItem[]>(() => {
        const q = query.trim().toLowerCase();
        const actionDefs: Array<PaletteItem & { keywords: string }> = [
            { key: 'action:home', group: 'actions', title: 'Go to Home', subtitle: 'Root folder', icon: <Home className="h-4 w-4" />, keywords: 'home root folder', run: goHome },
            { key: 'action:theme', group: 'actions', title: 'Toggle theme', subtitle: theme === 'dark' ? 'Switch to light' : 'Switch to dark', icon: <SunMoon className="h-4 w-4" />, keywords: 'theme dark light mode', run: () => setTheme(theme === 'dark' ? 'light' : 'dark') },
            { key: 'action:view-grid', group: 'actions', title: 'View: Grid', icon: <LayoutGrid className="h-4 w-4" />, keywords: 'view grid layout', run: () => useFileStore.getState().setViewMode('grid') },
            { key: 'action:view-list', group: 'actions', title: 'View: List', icon: <List className="h-4 w-4" />, keywords: 'view list layout', run: () => useFileStore.getState().setViewMode('list') },
            { key: 'action:view-details', group: 'actions', title: 'View: Details', icon: <Rows3 className="h-4 w-4" />, keywords: 'view details table', run: () => useFileStore.getState().setViewMode('details') },
            { key: 'action:framex', group: 'actions', title: 'Browse frameX (Watch)', subtitle: 'Stream movies & series', icon: <Tv className="h-4 w-4" />, keywords: 'watch framex stream movies series', run: () => useFramexStore.getState().setBrowserOpen(true) },
            { key: 'action:clear-history', group: 'actions', title: 'Clear Continue Watching', icon: <Play className="h-4 w-4" />, keywords: 'clear continue watching history', run: () => clearWatchHistory() },
            { key: 'action:lock', group: 'actions', title: 'Lock site', subtitle: 'Sign out of this browser', icon: <Lock className="h-4 w-4" />, keywords: 'lock logout sign out', run: lockSite },
        ];
        const actions: PaletteItem[] = actionDefs
            .filter((action) => !q || action.title.toLowerCase().includes(q) || action.keywords.includes(q))
            .map(({ keywords: _keywords, ...action }) => action);

        const driveItems: PaletteItem[] = driveResults.map((file) => ({
            key: `drive:${file.id}`,
            group: 'drive',
            title: file.name,
            subtitle: isFolder(file.mimeType) ? 'Folder' : file.category,
            icon: isFolder(file.mimeType) ? <HardDrive className="h-4 w-4" /> : <Film className="h-4 w-4" />,
            run: () => openDriveFile(file),
        }));

        const framexItems: PaletteItem[] = framexResults.map((media) => ({
            key: `framex:${media.id}`,
            group: 'framex',
            title: media.title,
            subtitle: [media.type === 'tv' ? 'Series' : 'Movie', media.year].filter(Boolean).join(' · '),
            icon: <Tv className="h-4 w-4" />,
            run: () =>
                useFramexStore.getState().play({
                    id: media.id,
                    type: media.type === 'tv' ? 'tv' : 'movie',
                    title: media.title,
                    poster: media.poster || media.image,
                    year: media.year,
                }),
        }));

        return [...actions, ...driveItems, ...framexItems];
    }, [query, theme, setTheme, goHome, lockSite, driveResults, framexResults]);

    // Keep the active row in range and scrolled into view.
    useEffect(() => {
        if (activeIndex > items.length - 1) setActiveIndex(Math.max(0, items.length - 1));
    }, [items.length, activeIndex]);

    useEffect(() => {
        const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
        node?.scrollIntoView({ block: 'nearest' });
    }, [activeIndex]);

    const runItem = useCallback(
        (item: PaletteItem | undefined) => {
            if (!item) return;
            setOpen(false);
            item.run();
        },
        []
    );

    const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex((index) => (items.length ? (index + 1) % items.length : 0));
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex((index) => (items.length ? (index - 1 + items.length) % items.length : 0));
        } else if (event.key === 'Enter') {
            event.preventDefault();
            runItem(items[activeIndex]);
        } else if (event.key === 'Escape') {
            event.preventDefault();
            close();
        }
    };

    if (!open) return null;

    const groups: Array<{ id: PaletteItem['group']; label: string }> = [
        { id: 'actions', label: 'Actions' },
        { id: 'drive', label: 'In your Drive' },
        { id: 'framex', label: 'Stream online (frameX)' },
    ];

    let runningIndex = -1;

    return (
        <div
            className="fixed inset-0 z-[120] bg-black/60 backdrop-blur-sm flex items-start justify-center pt-[12vh] px-4"
            onClick={close}
        >
            <div
                className="w-full max-w-xl rounded-2xl bg-background border border-white/10 shadow-2xl overflow-hidden"
                onClick={(event) => event.stopPropagation()}
                role="dialog"
                aria-label="Command palette"
            >
                <div className="flex items-center gap-3 px-4 py-3 border-b border-white/10">
                    <Search className="h-4 w-4 text-muted-foreground shrink-0" />
                    <input
                        ref={inputRef}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={onInputKeyDown}
                        placeholder="Search Drive + frameX, or type a command…"
                        className="flex-1 bg-transparent outline-none text-sm text-foreground placeholder:text-muted-foreground/60"
                        aria-label="Search or run a command"
                    />
                    {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                    <kbd className="hidden sm:inline text-[10px] text-muted-foreground border border-white/10 rounded px-1.5 py-0.5">Esc</kbd>
                </div>

                <div ref={listRef} className="max-h-[55vh] overflow-y-auto py-2">
                    {items.length === 0 && (
                        <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                            {loading ? 'Searching…' : query.trim().length >= 2 ? 'Nothing matched that.' : 'Type at least 2 characters to search.'}
                        </div>
                    )}

                    {groups.map((group) => {
                        const groupItems = items.filter((item) => item.group === group.id);
                        if (groupItems.length === 0) return null;
                        return (
                            <div key={group.id} className="mb-1">
                                <div className="px-4 py-1 text-[10px] uppercase tracking-wide text-muted-foreground/70">{group.label}</div>
                                {groupItems.map((item) => {
                                    runningIndex += 1;
                                    const index = runningIndex;
                                    const active = index === activeIndex;
                                    return (
                                        <button
                                            key={item.key}
                                            data-index={index}
                                            onMouseEnter={() => setActiveIndex(index)}
                                            onClick={() => runItem(item)}
                                            className={`w-full flex items-center gap-3 px-4 py-2 text-left smooth-transition ${active ? 'bg-primary/15' : 'hover:bg-white/5'}`}
                                        >
                                            <span className={active ? 'text-primary' : 'text-muted-foreground'}>{item.icon}</span>
                                            <span className="min-w-0 flex-1">
                                                <span className="block text-sm truncate text-foreground">{item.title}</span>
                                                {item.subtitle && <span className="block text-xs truncate text-muted-foreground">{item.subtitle}</span>}
                                            </span>
                                            {active && <CornerDownLeft className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
                                        </button>
                                    );
                                })}
                            </div>
                        );
                    })}
                </div>

                <div className="flex items-center justify-between px-4 py-2 border-t border-white/10 text-[11px] text-muted-foreground">
                    <span>↑↓ navigate · Enter select · Esc close</span>
                    <span className="hidden sm:inline">⌘K / Ctrl+K</span>
                </div>
            </div>
        </div>
    );
}
