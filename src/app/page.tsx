import Header from '@/components/Header';
import Breadcrumb from '@/components/Breadcrumb';
import FileBrowser from '@/components/FileBrowser';
import { driveClient } from '@/lib/google-drive';
import { DriveFile } from '@/types';

export const runtime = 'edge';

// Render per request: the listing must be fresh, not baked at build time.
export const dynamic = 'force-dynamic';

export default async function HomePage() {
    let initialFiles: DriveFile[] = [];

    try {
        // Fetch only the FIRST page for the server render. Walking every page
        // here made TTFB scale with the size of the root folder; FileBrowser
        // now completes the listing in the background after hydration.
        const result = await driveClient.listFiles('root', undefined, 1000);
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
                </div>
            </footer>
        </div>
    );
}
