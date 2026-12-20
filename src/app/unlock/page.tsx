'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { HardDrive, Loader2, Lock } from 'lucide-react';

/**
 * Only same-origin absolute paths are accepted as the post-unlock target.
 * Anything else (https://evil.example, //evil.example, /\evil.example) falls
 * back to the home page — otherwise /unlock?next=… became an open redirect
 * that fires right after the password is entered.
 */
function safeNextPath(raw: string | null): string {
    if (!raw) return '/';
    if (!raw.startsWith('/')) return '/';
    if (raw.startsWith('//') || raw.startsWith('/\\')) return '/';
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f]/.test(raw)) return '/';
    return raw;
}

function UnlockForm() {
    const searchParams = useSearchParams();
    const next = safeNextPath(searchParams.get('next'));

    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSubmitting(true);
        setError(null);
        try {
            const response = await fetch('/api/access', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password }),
            });
            const result = await response.json();
            if (!response.ok || !result.success) {
                throw new Error(result.error || 'Wrong password');
            }
            // Full navigation so the middleware sees the fresh cookie.
            window.location.href = next;
        } catch (err: any) {
            setError(err.message || 'Something went wrong');
            setSubmitting(false);
        }
    };

    return (
        <form onSubmit={submit} className="w-full max-w-sm">
            <div className="glass-panel rounded-2xl p-8 space-y-6">
                <div className="flex flex-col items-center gap-3 text-center">
                    <div className="p-3 rounded-2xl bg-primary/10 border border-primary/20 text-primary shadow-[0_0_25px_rgba(var(--primary),0.25)]">
                        <Lock className="h-7 w-7" />
                    </div>
                    <div>
                        <h1 className="text-xl font-semibold text-foreground">Private Library</h1>
                        <p className="text-sm text-muted-foreground mt-1">
                            Enter the access password to continue.
                        </p>
                    </div>
                </div>

                <input
                    type="password"
                    autoFocus
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    className="w-full h-11 px-4 rounded-xl border border-white/10 bg-white/5 text-sm focus:outline-none focus:ring-1 focus:ring-primary/50 focus:border-primary/50 smooth-transition placeholder:text-muted-foreground/60"
                />

                {error && (
                    <p className="text-sm text-destructive text-center" role="alert">
                        {error}
                    </p>
                )}

                <button
                    type="submit"
                    disabled={submitting || !password}
                    className="w-full h-11 rounded-xl bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 disabled:opacity-50 smooth-transition flex items-center justify-center gap-2"
                >
                    {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    Unlock
                </button>
            </div>

            <div className="mt-6 flex items-center justify-center gap-2 text-xs text-muted-foreground/60">
                <HardDrive className="h-3.5 w-3.5" />
                GD-Index
            </div>
        </form>
    );
}

export default function UnlockPage() {
    return (
        <div className="min-h-screen flex items-center justify-center px-4">
            <Suspense>
                <UnlockForm />
            </Suspense>
        </div>
    );
}
