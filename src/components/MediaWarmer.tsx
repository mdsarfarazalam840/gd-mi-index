'use client';

import { useEffect } from 'react';
import { warmForFile, warmPlayerChunk } from '@/lib/media-warm';

// ---------------------------------------------------------------------------
// Client-only playback prewarmer.
//
// Mounted with `dynamic(..., { ssr: false })` so the modules it pulls in
// (movi-player is ~11 MB of FFmpeg WASM) stay out of the edge/server bundle —
// in the Workers runtime every chunk is evaluated at boot and movi-player
// references `document`, which would crash the worker.
//
// It listens for hovers on cards marked with `data-warm-id` (see FileCard) and
// warms the player chunk while the page is idle.
// ---------------------------------------------------------------------------

export default function MediaWarmer() {
    useEffect(() => {
        const onOver = (event: MouseEvent) => {
            const target = event.target as HTMLElement | null;
            const card = target?.closest?.('[data-warm-id]') as HTMLElement | null;
            if (!card) return;
            warmForFile({
                id: card.getAttribute('data-warm-id') || '',
                name: card.getAttribute('data-warm-name') || undefined,
                mimeType: card.getAttribute('data-warm-mime') || undefined,
            });
        };
        document.addEventListener('mouseover', onOver, { passive: true });

        // Idle prefetch: the player component chunk is small; fetch it shortly
        // after the page settles so the first click does not wait for it.
        const timer = window.setTimeout(() => warmPlayerChunk(), 1500);

        return () => {
            document.removeEventListener('mouseover', onOver);
            window.clearTimeout(timer);
        };
    }, []);

    return null;
}
