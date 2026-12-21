import Header from '@/components/Header';
import Breadcrumb from '@/components/Breadcrumb';
import FileBrowser from '@/components/FileBrowser';
import StatusIndicator from '@/components/StatusIndicator';
import { driveClient } from '@/lib/google-drive';
import { DriveFile } from '@/types';

export const runtime = 'edge';

// Render per request: the listing must be fresh, not baked at build time.
export const dynamic = 'force-dynamic';

export default async function HomePage() {
    let initialFiles: DriveFile[] = [];

    try {
        // Only a small prefix is server-rendered. FileBrowser immediately
        // refetches the complete listing from /api/files after hydration, so
        // anything more here just costs CPU: the Workers free plan allows
        // 10 ms per request and serialising ~600 Drive rows into the RSC
        // payload measured 7-11 ms, which intermittently returned 503
        // (error 1102, worker exceeded CPU limit).
        const result = await driveClient.listFiles('root', undefined, 60);
        initialFiles = result.files;
    } catch (error) {
        console.error('Error server-rendering initial listing:', error);
    }

    return (
        <div className="min-h-screen bg-background">
            <Header />
            <Breadcrumb />

            <FileBrowser initialFiles={initialFiles} />

            {/* Footer */}
            <footer className="border-t border-border dark:border-white/5 mt-12 py-8 bg-muted/50 dark:bg-black/20 backdrop-blur-lg">
                <div className="container max-w-screen-2xl px-4 text-center text-sm text-muted-foreground">
                    <p className="font-medium text-foreground">GD-Index <span className="text-primary mx-1">•</span> Next-Gen Browser</p>
                    <p className="mt-2 text-xs opacity-60">Built with Next.js & Tailwind</p>
                    <p className="mt-2 text-[11px] opacity-60">
                        <StatusIndicator />
                    </p>
                </div>
            </footer>
        </div>
    );
}
