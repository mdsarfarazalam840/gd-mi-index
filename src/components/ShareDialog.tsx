'use client';

import { useCallback, useEffect, useState } from 'react';
import { X, Link2, Copy, Check, Loader2, Share2 } from 'lucide-react';
import type { DriveFile } from '@/types';

const EXPIRY_OPTIONS: Array<{ hours: number; label: string }> = [
    { hours: 1, label: '1 hour' },
    { hours: 24, label: '24 hours' },
    { hours: 168, label: '7 days' },
    { hours: 720, label: '30 days' },
];

interface ShareDialogProps {
    file: DriveFile;
    onClose: () => void;
}

// Creates a signed, expiring link (/s/<token>) for a single Drive file. The
// link works without the site password until it expires.
export default function ShareDialog({ file, onClose }: ShareDialogProps) {
    const [hours, setHours] = useState(24);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [url, setUrl] = useState<string | null>(null);
    const [expiresAt, setExpiresAt] = useState<number | null>(null);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const createLink = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const response = await fetch('/api/share', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fileId: file.id, hours }),
            });
            const data = await response.json();
            if (!response.ok || !data.success) {
                throw new Error(data.error || 'Could not create the link');
            }
            setUrl(`${window.location.origin}${data.url}`);
            setExpiresAt(typeof data.expiresAt === 'number' ? data.expiresAt : null);
            setCopied(false);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not create the link');
        } finally {
            setLoading(false);
        }
    }, [file.id, hours]);

    const copy = useCallback(async () => {
        if (!url) return;
        try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
        } catch {
            /* clipboard blocked: the input is selectable */
        }
    }, [url]);

    const nativeShare = useCallback(async () => {
        if (!url || typeof navigator.share !== 'function') return;
        try {
            await navigator.share({ title: file.name, url });
        } catch {
            /* cancelled */
        }
    }, [url, file.name]);

    return (
        <div className="fixed inset-0 z-[160] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
            <div
                className="w-full max-w-md rounded-2xl bg-background border border-white/10 shadow-2xl p-5 space-y-4"
                onClick={(event) => event.stopPropagation()}
                role="dialog"
                aria-label="Share file"
            >
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <Link2 className="h-4 w-4 text-primary shrink-0" />
                            <h3 className="text-sm font-semibold text-foreground">Share file</h3>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground truncate" title={file.name}>{file.name}</p>
                    </div>
                    <button onClick={onClose} className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-white/10" aria-label="Close">
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <div>
                    <div className="text-[11px] uppercase tracking-wide text-muted-foreground mb-1.5">Link expires in</div>
                    <div className="grid grid-cols-4 gap-1.5">
                        {EXPIRY_OPTIONS.map((option) => (
                            <button
                                key={option.hours}
                                onClick={() => setHours(option.hours)}
                                className={`px-2 py-1.5 rounded-lg text-xs border transition-colors ${hours === option.hours
                                    ? 'bg-primary text-primary-foreground border-primary'
                                    : 'bg-white/5 border-white/10 text-foreground hover:bg-white/10'}`}
                                aria-pressed={hours === option.hours}
                            >
                                {option.label}
                            </button>
                        ))}
                    </div>
                </div>

                {!url ? (
                    <>
                        <button
                            onClick={createLink}
                            disabled={loading}
                            className="w-full h-10 rounded-xl bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2"
                        >
                            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                            Create link
                        </button>
                        <p className="text-[11px] text-muted-foreground/70">
                            Anyone with the link can view and download this file until it expires — no password needed.
                        </p>
                    </>
                ) : (
                    <>
                        <div className="flex items-center gap-2">
                            <input
                                readOnly
                                value={url}
                                onFocus={(event) => event.currentTarget.select()}
                                className="flex-1 h-10 px-3 rounded-xl bg-white/5 border border-white/10 text-xs text-foreground font-mono"
                                aria-label="Share link"
                            />
                            <button
                                onClick={copy}
                                className="h-10 px-3 rounded-xl bg-white/10 hover:bg-white/20 text-foreground text-xs flex items-center gap-1.5"
                                title="Copy link"
                            >
                                {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                                {copied ? 'Copied' : 'Copy'}
                            </button>
                        </div>
                        {expiresAt && (
                            <p className="text-[11px] text-muted-foreground" suppressHydrationWarning>
                                Expires {new Date(expiresAt * 1000).toLocaleString()}
                            </p>
                        )}
                        <div className="flex items-center gap-2">
                            <a href={url} target="_blank" rel="noreferrer" className="flex-1 h-9 rounded-xl bg-white/5 border border-white/10 hover:bg-white/10 text-xs text-foreground flex items-center justify-center">
                                Open link
                            </a>
                            {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                                <button onClick={nativeShare} className="h-9 px-3 rounded-xl bg-white/5 border border-white/10 hover:bg-white/10 text-xs text-foreground flex items-center gap-1.5">
                                    <Share2 className="h-3.5 w-3.5" /> Share
                                </button>
                            )}
                        </div>
                        <p className="text-[11px] text-muted-foreground/70">
                            To revoke every link at once, change SITE_PASSWORD (or SHARE_SECRET) and re-run the workflow.
                        </p>
                    </>
                )}

                {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
            </div>
        </div>
    );
}
