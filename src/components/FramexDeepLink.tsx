'use client';

import { useEffect } from 'react';
import { useFramexStore } from '@/store/useFramexStore';

// ---------------------------------------------------------------------------
// Reads ?watch=<id>&type=<movie|tv>&season=&episode= from the URL and opens
// the player. Makes watch links shareable and gives external tooling a
// deterministic entry point into the player.
//
//   /?watch=550&type=movie
//   /?watch=1396&type=tv&season=2&episode=5
// ---------------------------------------------------------------------------

export default function FramexDeepLink() {
    const play = useFramexStore((s) => s.play);
    const request = useFramexStore((s) => s.request);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const id = params.get('watch');
        if (!id) return;
        if (request?.id === id) return;

        const type = params.get('type') === 'tv' ? 'tv' : 'movie';
        const season = Number(params.get('season') || '1');
        const episode = Number(params.get('episode') || '1');
        const provider = params.get('provider') || undefined;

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
    }, [play, request?.id]);

    return null;
}