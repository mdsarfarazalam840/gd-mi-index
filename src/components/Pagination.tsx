'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
    /** 0-based index of the page currently displayed. */
    currentPage: number;
    /** Total number of pages in the (filtered) result set. */
    totalPages: number;
    /** A page transition is in flight — disable controls. */
    isLoading: boolean;
    onPageChange: (pageIndex: number) => void;
}

/**
 * Build a compact, production-grade page list with first/last anchors and
 * ellipses, e.g.  1 … 4 [5] 6 … 20.  Values are 0-based page indices; the
 * literal string '…' marks a gap.
 */
function buildPageItems(currentPage: number, totalPages: number): (number | '…')[] {
    const WINDOW = 1; // pages to show on each side of the current page
    const items: (number | '…')[] = [];

    const first = 0;
    const last = totalPages - 1;
    const start = Math.max(first, currentPage - WINDOW);
    const end = Math.min(last, currentPage + WINDOW);

    // Always show the first page.
    items.push(first);
    if (start > first + 1) items.push('…');

    for (let i = start; i <= end; i++) {
        if (i !== first && i !== last) items.push(i);
    }

    if (end < last - 1) items.push('…');
    // Always show the last page (when there's more than one page).
    if (last > first) items.push(last);

    return items;
}

export default function Pagination({
    currentPage,
    totalPages,
    isLoading,
    onPageChange,
}: PaginationProps) {
    // Nothing to paginate.
    if (totalPages <= 1) return null;

    const canPrev = currentPage > 0 && !isLoading;
    const canNext = currentPage < totalPages - 1 && !isLoading;

    const items = buildPageItems(currentPage, totalPages);

    const btnBase =
        'inline-flex items-center justify-center h-9 min-w-9 px-3 rounded-lg text-sm font-medium border transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed';
    const btnIdle =
        'bg-muted dark:bg-white/5 border-border dark:border-white/10 text-foreground hover:bg-primary/10 hover:border-primary/40';
    const btnActive =
        'bg-primary text-primary-foreground border-primary shadow-[0_0_15px_rgba(var(--primary),0.4)]';

    return (
        <nav
            className="flex items-center justify-center gap-2 py-8 flex-wrap"
            aria-label="Pagination"
        >
            <button
                onClick={() => canPrev && onPageChange(currentPage - 1)}
                disabled={!canPrev}
                className={`${btnBase} ${btnIdle}`}
                aria-label="Previous page"
            >
                <ChevronLeft className="h-4 w-4" />
            </button>

            {items.map((item, idx) =>
                item === '…' ? (
                    <span key={`gap-${idx}`} className="px-1 text-muted-foreground select-none">
                        …
                    </span>
                ) : (
                    <button
                        key={item}
                        onClick={() => !isLoading && item !== currentPage && onPageChange(item)}
                        disabled={isLoading}
                        className={`${btnBase} ${item === currentPage ? btnActive : btnIdle}`}
                        aria-current={item === currentPage ? 'page' : undefined}
                    >
                        {item + 1}
                    </button>
                )
            )}

            <button
                onClick={() => canNext && onPageChange(currentPage + 1)}
                disabled={!canNext}
                className={`${btnBase} ${btnIdle}`}
                aria-label="Next page"
            >
                <ChevronRight className="h-4 w-4" />
            </button>
        </nav>
    );
}
