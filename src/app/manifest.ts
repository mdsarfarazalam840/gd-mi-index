import type { MetadataRoute } from 'next';

// PWA manifest served at /manifest.webmanifest (excluded from the access gate
// in middleware so browsers can fetch it before unlocking).
export default function manifest(): MetadataRoute.Manifest {
    return {
        name: 'GD-Index — Google Drive Browser',
        short_name: 'GD-Index',
        description: 'Browse, stream, and download files from Google Drive with a fast inline player and frameX streaming.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#0b1120',
        theme_color: '#0f172a',
        icons: [
            { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
    };
}
