'use client';

import { useEffect } from 'react';

// Registers the service worker that turns the site into an installable PWA
// with an offline app shell (public/sw.js). Skipped in dev — HMR and a
// caching worker do not mix.
export default function ServiceWorkerRegistrar() {
    useEffect(() => {
        if (process.env.NODE_ENV !== 'production') return;
        if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

        const register = () => {
            navigator.serviceWorker.register('/sw.js').catch(() => {
                /* registration is best-effort */
            });
        };
        if (document.readyState === 'complete') register();
        else window.addEventListener('load', register, { once: true });
        return () => window.removeEventListener('load', register);
    }, []);

    return null;
}
