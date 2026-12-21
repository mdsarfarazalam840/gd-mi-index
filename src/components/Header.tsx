'use client';

import { Search, Moon, Sun, Menu, HardDrive, Tv, Lock } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useFileStore } from '@/store/useFileStore';
import { useFramexStore } from '@/store/useFramexStore';
import { useState, useEffect, useRef } from 'react';

export default function Header() {
    const { theme, setTheme } = useTheme();
    const { searchQuery, setSearchQuery, setCurrentFolder, setBreadcrumbs, setFilters } =
        useFileStore();
    const setBrowserOpen = useFramexStore((s) => s.setBrowserOpen);
    const [mounted, setMounted] = useState(false);
    // Local echo of the input so typing is instant; the store (which drives
    // the /api/search fetch) updates after the debounce.
    const [inputValue, setInputValue] = useState(searchQuery);
    const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        setMounted(true);
    }, []);

    // Keep the input in sync when the query is cleared elsewhere (e.g. goHome).
    useEffect(() => {
        setInputValue(searchQuery);
    }, [searchQuery]);

    // Debounce so typing doesn't fire a /api/search request per keystroke.
    const handleSearch = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;
        setInputValue(value);
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => setSearchQuery(value), 350);
    };

    useEffect(() => {
        return () => {
            if (debounceRef.current) clearTimeout(debounceRef.current);
        };
    }, []);

    // Reset to the root listing: clear search, any active filter, and the
    // breadcrumb trail so the home view isn't stranded behind a stale filter.
    const goHome = () => {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        setInputValue('');
        setSearchQuery('');
        setFilters({ category: '' });
        setBreadcrumbs([{ id: 'root', name: 'Home' }]);
        setCurrentFolder('root');
    };

    return (
        <header className="sticky top-0 z-50 w-full border-b border-white/5 bg-background/50 backdrop-blur-xl supports-[backdrop-filter]:bg-background/30 shadow-[0_4px_30px_0_rgba(0,0,0,0.1)]">
            <div className="container flex h-16 max-w-screen-2xl items-center justify-between px-4">
                {/* Logo and Brand */}
                <div className="flex items-center gap-3">
                    <button className="lg:hidden p-2 hover:bg-white/10 rounded-xl smooth-transition">
                        <Menu className="h-5 w-5 text-muted-foreground hover:text-foreground" />
                    </button>

                    <div
                        onClick={goHome}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                goHome();
                            }
                        }}
                        className="flex items-center gap-2 group cursor-pointer"
                        aria-label="Go to homepage"
                    >
                        <div className="relative">
                            <HardDrive className="h-8 w-8 text-primary shadow-primary/20 drop-shadow-[0_0_8px_rgba(var(--primary),0.8)] group-hover:scale-105 smooth-transition" />
                            <div className="absolute -top-1 -right-1 h-3 w-3 bg-primary rounded-full border-2 border-background animate-pulse shadow-[0_0_10px_rgba(var(--primary),1)]" />
                        </div>
                        <div className="hidden sm:block ml-1">
                            <h1 className="text-xl font-bold tracking-tight bg-gradient-to-r from-primary to-accent bg-clip-text text-transparent group-hover:opacity-80 smooth-transition">
                                GD-Index
                            </h1>
                            <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">Google Drive Browser</p>
                        </div>
                    </div>
                </div>

                {/* Search Bar */}
                <div className="flex-1 max-w-2xl mx-6 hidden md:block">
                    <div className="relative group">
                        <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground group-focus-within:text-primary smooth-transition" />
                        <input
                            type="text"
                            placeholder="Search files and folders..."
                            value={inputValue}
                            onChange={handleSearch}
                            className="w-full h-10 pl-11 pr-16 rounded-full border border-white/10 bg-white/5 text-sm focus:outline-none focus:ring-1 focus:ring-primary/50 focus:border-primary/50 smooth-transition placeholder:text-muted-foreground/60 shadow-inner hover:bg-white/10"
                        />
                        <button
                            type="button"
                            onClick={() => window.dispatchEvent(new CustomEvent('gd:open-palette'))}
                            className="absolute right-2 top-1/2 -translate-y-1/2 hidden lg:inline-flex items-center gap-1 px-2 py-1 rounded-md border border-white/10 bg-white/5 text-[10px] font-medium text-muted-foreground hover:text-foreground hover:bg-white/10 smooth-transition"
                            title="Command palette (Ctrl/⌘ + K)"
                        >
                            ⌘K
                        </button>
                    </div>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-2">
                    {/* frameX watch button */}
                    <button
                        onClick={() => setBrowserOpen(true)}
                        className="flex items-center gap-2 px-3 py-2 rounded-xl bg-primary/10 hover:bg-primary/20 border border-primary/20 text-primary smooth-transition"
                        title="Browse frameX movies and series"
                    >
                        <Tv className="h-4 w-4" />
                        <span className="hidden sm:inline text-sm font-medium">Watch</span>
                    </button>

                    {/* Mobile Search Button — opens the command palette */}
                    <button
                        onClick={() => window.dispatchEvent(new CustomEvent('gd:open-palette'))}
                        className="md:hidden p-2 hover:bg-white/10 rounded-xl smooth-transition text-muted-foreground hover:text-foreground"
                        title="Search (command palette)"
                    >
                        <Search className="h-5 w-5" />
                    </button>

                    {/* Theme Toggle */}
                    {mounted && (
                        <button
                            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                            className="p-2 hover:bg-white/10 rounded-xl smooth-transition relative group overflow-hidden"
                            aria-label="Toggle theme"
                        >
                            <div className="absolute inset-0 bg-primary/20 rounded-xl opacity-0 group-hover:opacity-100 blur-md transition-opacity" />
                            <div className="relative z-10 flex items-center justify-center">
                                {theme === 'dark' ? (
                                    <Sun className="h-5 w-5 text-accent hover:text-white smooth-transition" />
                                ) : (
                                    <Moon className="h-5 w-5 text-primary hover:text-white smooth-transition" />
                                )}
                            </div>
                        </button>
                    )}

                    {/* Lock the site (clears the access cookie) */}
                    <button
                        onClick={async () => {
                            await fetch('/api/access', { method: 'DELETE' });
                            window.location.href = '/unlock';
                        }}
                        className="p-2 hover:bg-white/10 rounded-xl smooth-transition text-muted-foreground hover:text-foreground"
                        aria-label="Lock site"
                        title="Lock site"
                    >
                        <Lock className="h-5 w-5" />
                    </button>
                </div>
            </div>
        </header>
    );
}
