'use client';

import { useEffect, useState } from 'react';

// Small footer status pill: pings the public /api/health endpoint once a
// minute and shows round-trip latency, so it is obvious at a glance whether
// the edge API is healthy.
export default function StatusIndicator() {
    const [status, setStatus] = useState<'checking' | 'ok' | 'down'>('checking');
    const [latency, setLatency] = useState<number | null>(null);

    useEffect(() => {
        let cancelled = false;

        const check = async () => {
            const started = performance.now();
            try {
                const response = await fetch('/api/health', { cache: 'no-store' });
                if (cancelled) return;
                setStatus(response.ok ? 'ok' : 'down');
                setLatency(Math.round(performance.now() - started));
            } catch {
                if (cancelled) return;
                setStatus('down');
                setLatency(null);
            }
        };

        check();
        const timer = window.setInterval(check, 60000);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, []);

    const dot = status === 'ok' ? 'bg-emerald-500' : status === 'down' ? 'bg-red-500' : 'bg-amber-400 animate-pulse';
    const label =
        status === 'ok'
            ? `API ok${latency !== null ? ` · ${latency} ms` : ''}`
            : status === 'down'
              ? 'API unreachable'
              : 'Checking API…';

    return (
        <span className="inline-flex items-center gap-1.5" role="status" aria-live="polite">
            <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
            <span>{label}</span>
        </span>
    );
}
