'use client';

import { useEffect, useRef } from 'react';
import { useFramexStore } from '@/store/useFramexStore';

// ---------------------------------------------------------------------------
// Reads ?watch=<id>&type=<movie|tv>&season=&episode= from the URL and opens
// the player. Makes watch links shareable and gives external tooling a
// deterministic entry point into the player.
//
//   /?watch=550&type=movie
//   /?watch=1396&type=tv&season=2&episode=5
//
// It opens the player once per page load and strips the watch parameters from
// the URL as soon as the player is opened, so closing the player (Esc / X)
// does not immediately re-open it.
// ---------------------------------------------------------------------------

const WATCH_PARAMS = ['watch', 'type', 'season', 'episode', 'provider'];

function stripWatchParams(): void {
    try {
        const url = new URL(window.location.href);
        if (!WATCH_PARAMS.some((key) => url.searchParams.has(key))) return;
        for (const key of WATCH_PARAMS) url.searchParams.delete(key);
        const search = url.searchParams.toString();
        window.history.replaceState(null, '', `${url.pathname}${search ? `?${search}` : ''}${url.hash}`);
    } catch {
        /* ignore */
    }
}

export default function FramexDeepLink() {
    const play = useFramexStore((s) => s.play);
    const openedRef = useRef(false);

    useEffect(() => {
        if (openedRef.current) return;
        const params = new URLSearchParams(window.location.search);
        const id = params.get('watch');
        if (!id) return;
        openedRef.current = true;

        const type = params.get('type') === 'tv' ? 'tv' : 'movie';
        const season = Number(params.get('season') || '1');
        const episode = Number(params.get('episode') || '1');
        const provider = params.get('provider') || undefined;

        // Drop the query so a refresh (or closing the player) does not reopen it.
        stripWatchParams();

        // Resolve a display title from the metadata bridge before opening.
        const path = type === 'tv' ? `meta?id=${id}&type=tv&season=${season}&episode=${episode}` : `meta?id=${id}&type=movie`;
        fetch(`/api/framex/${path}`)
            .then((response) => response.json())
            .then((data) => {
                play({
                    id,
                    type,
                    title: data?.title || `Title ${id}`,
                    poster: data?.poster,
                    backdrop: data?.backdrop,
                    season: type === 'tv' ? season : undefined,
                    episode: type === 'tv' ? episode : undefined,
                    provider,
                });
            })
            .catch(() => {
                play({
                    id,
                    type,
                    title: `Title ${id}`,
                    season: type === 'tv' ? season : undefined,
                    episode: type === 'tv' ? episode : undefined,
                    provider,
                });
            });
    }, [play]);

    return null;
}
