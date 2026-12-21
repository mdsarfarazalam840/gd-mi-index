'use client';

import { useState, useCallback, useEffect } from 'react';
import { usePathname } from 'next/navigation';

// Key for session storage
const WELCOME_KEY = 'gd_index_welcome_seen';

// Reads sessionStorage; only ever called on the client (after mount).
function hasSeenWelcome(): boolean {
    try {
        return sessionStorage.getItem(WELCOME_KEY) === 'true';
    } catch {
        return false;
    }
}

export default function WelcomeOverlay({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();
    // The server has no sessionStorage, so the first client render MUST match
    // the server HTML (children, no overlay). Anything session-dependent is
    // decided in the effect below — deciding it in the initial state caused a
    // React hydration mismatch (#418) on every visit after the first one.
    const [mounted, setMounted] = useState(false);
    const [showWelcome, setShowWelcome] = useState(false);
    const [isAnimatingOut, setIsAnimatingOut] = useState(false);
    const [dismissed, setDismissed] = useState(false);

    useEffect(() => {
        setMounted(true);
        if (hasSeenWelcome()) {
            setDismissed(true);
        } else {
            setShowWelcome(true);
        }
    }, []);

    const handleOpenWorld = useCallback(() => {
        setIsAnimatingOut(true);
        try {
            sessionStorage.setItem(WELCOME_KEY, 'true');
        } catch { /* ignore */ }

        setTimeout(() => {
            setShowWelcome(false);
            setDismissed(true);
        }, 1500);
    }, []);

    // Never cover the access screen, stay out of the way before the
    // client-only decision is made, and skip once dismissed.
    // Never cover the access screen or public share pages.
    if (!mounted || pathname === '/unlock' || pathname.startsWith('/s/') || (dismissed && !showWelcome)) {
        return <>{children}</>;
    }

    // While welcome is active, do NOT render children at all
    if (showWelcome) {
        return (
            <div
                className={`fixed inset-0 z-[1000] flex items-center justify-center bg-background overflow-hidden transition-opacity duration-1000 ease-out ${isAnimatingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
            >
                {/* Dynamic Background Mesh */}
                <div
                    className={`absolute inset-0 bg-[radial-gradient(ellipse_at_center,_var(--tw-gradient-stops))] from-primary/20 via-background to-background transition-all duration-[1200ms] ease-in ${isAnimatingOut ? 'scale-150 opacity-0 blur-xl' : 'animate-pulse-glow'}`}
                />

                {/* Shutter Effects (Top and Bottom) */}
                <div
                    className={`absolute top-0 left-0 right-0 h-1/2 bg-black z-10 transition-transform duration-[1200ms] ease-[cubic-bezier(0.7,0,0.1,1)] ${isAnimatingOut ? '-translate-y-full' : 'translate-y-0'}`}
                />
                <div
                    className={`absolute bottom-0 left-0 right-0 h-1/2 bg-black z-10 transition-transform duration-[1200ms] ease-[cubic-bezier(0.7,0,0.1,1)] ${isAnimatingOut ? 'translate-y-full' : 'translate-y-0'}`}
                />

                <div className="relative z-20 flex flex-col items-center">
                    <div
                        className={`flex flex-col items-center gap-8 transition-all duration-[1200ms] ease-[cubic-bezier(0.7,0,0.1,1)] ${isAnimatingOut ? 'scale-[5] opacity-0 -translate-y-24' : 'scale-100 opacity-100 translate-y-0'}`}
                    >
                        <h1
                            className="text-4xl md:text-6xl lg:text-7xl font-bold tracking-tighter text-white drop-shadow-[0_0_15px_rgba(255,255,255,0.3)] animate-slide-in-bottom"
                            style={{ animationDelay: '0.2s', animationFillMode: 'both' }}
                        >
                            GD-Index
                        </h1>

                        <p
                            className="text-muted-foreground text-lg uppercase tracking-[0.2em] font-medium animate-fade-in"
                            style={{ animationDelay: '0.6s', animationFillMode: 'both' }}
                        >
                            Next-Generation Access
                        </p>

                        <button
                            onClick={handleOpenWorld}
                            className="group relative mt-12 px-8 py-4 bg-white/5 border border-white/10 rounded-full overflow-hidden backdrop-blur-md smooth-transition hover:border-primary/50 hover:bg-primary/10 hover:scale-105 active:scale-95 animate-fade-in"
                            style={{ animationDelay: '1s', animationFillMode: 'both' }}
                        >
                            <div className="absolute inset-0 bg-gradient-to-r from-primary/0 via-primary/20 to-primary/0 translate-x-[-100%] group-hover:translate-x-[100%] transition-transform duration-1000 ease-in-out" />
                            <span className="relative z-10 text-white font-semibold tracking-wider uppercase text-sm flex items-center gap-3">
                                <span className="w-2 h-2 rounded-full bg-primary animate-pulse shadow-[0_0_10px_hsl(var(--primary)/0.8)]" />
                                Open the World
                            </span>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // After animation completes, render children
    return <>{children}</>;
}
