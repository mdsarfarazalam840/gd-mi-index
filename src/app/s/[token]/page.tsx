import type { Metadata } from 'next';
import { driveClient } from '@/lib/google-drive';
import { verifyShareToken } from '@/lib/share';
import { formatFileSize } from '@/utils/fileHelpers';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: 'Shared file · GD-Index',
    robots: { index: false, follow: false },
};

function Notice({ title, body }: { title: string; body: string }) {
    return (
        <div className="min-h-screen flex items-center justify-center px-4">
            <div className="glass-panel rounded-2xl p-8 max-w-md text-center space-y-2">
                <h1 className="text-xl font-semibold text-foreground">{title}</h1>
                <p className="text-sm text-muted-foreground">{body}</p>
            </div>
        </div>
    );
}

// Public, token-authenticated share page: /s/<token>
// Single-file view with an inline player (native <video>/<audio>/<img>) that
// streams through /api/share/stream with HTTP Range support.
export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    const verified = await verifyShareToken(decodeURIComponent(token));

    if (!verified.ok) {
        if (verified.reason === 'expired') {
            return <Notice title="Link expired" body="This share link is no longer valid. Ask for a new one." />;
        }
        if (verified.reason === 'disabled') {
            return <Notice title="Sharing is disabled" body="File sharing is turned off on this site." />;
        }
        return <Notice title="Invalid link" body="This share link is not valid." />;
    }

    const file = await driveClient.getFile(verified.share.fileId);
    if (!file) {
        return <Notice title="File not found" body="The shared file is no longer available." />;
    }

    const mime = file.mimeType || '';
    const isVideo = mime.startsWith('video/');
    const isAudio = mime.startsWith('audio/');
    const isImage = mime.startsWith('image/');
    const streamUrl = `/api/share/stream?token=${encodeURIComponent(token)}`;
    const downloadUrl = `/api/share/download?token=${encodeURIComponent(token)}`;
    const expires = new Date(verified.share.expiresAt * 1000);

    return (
        <div className="min-h-screen flex flex-col">
            <main className="flex-1 container max-w-screen-xl mx-auto px-4 py-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                        <h1 className="text-lg font-semibold text-foreground truncate" title={file.name}>{file.name}</h1>
                        <p className="text-xs text-muted-foreground">
                            {file.size ? formatFileSize(file.size) : mime || 'file'}
                            {' · '}link expires{' '}
                            <time dateTime={expires.toISOString()} suppressHydrationWarning>
                                {expires.toISOString().replace('T', ' ').slice(0, 16)} UTC
                            </time>
                        </p>
                    </div>
                    <a
                        href={downloadUrl}
                        className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 transition-opacity"
                    >
                        Download
                    </a>
                </div>

                {isVideo && (
                    <div className="rounded-2xl overflow-hidden bg-black border border-white/10">
                        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                        <video controls preload="metadata" playsInline className="w-full max-h-[75vh] bg-black" src={streamUrl} />
                    </div>
                )}

                {isAudio && (
                    <div className="glass-panel rounded-2xl p-6">
                        <audio controls preload="metadata" className="w-full" src={streamUrl} />
                    </div>
                )}

                {isImage && (
                    <div className="rounded-2xl overflow-hidden bg-black/40 border border-white/10 flex items-center justify-center">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={streamUrl} alt={file.name} className="max-h-[75vh] w-auto object-contain" />
                    </div>
                )}

                {!isVideo && !isAudio && !isImage && (
                    <div className="glass-panel rounded-2xl p-8 text-center space-y-3">
                        <p className="text-sm text-muted-foreground">This file type cannot be previewed — download it instead.</p>
                        <a
                            href={downloadUrl}
                            className="inline-block px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 transition-opacity"
                        >
                            Download file
                        </a>
                    </div>
                )}

                <p className="text-[11px] text-muted-foreground/60 text-center pt-4">
                    Shared with GD-Index · single-file expiring link
                </p>
            </main>
        </div>
    );
}
