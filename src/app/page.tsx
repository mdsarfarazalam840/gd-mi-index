import Header from '@/components/Header';
import Breadcrumb from '@/components/Breadcrumb';
import FileBrowser from '@/components/FileBrowser';
import { driveClient } from '@/lib/google-drive';
import { DriveFile } from '@/types';

export default async function HomePage() {
    let initialFiles: DriveFile[] = [];

    try {
        // Walk all pages so the server render has the complete root listing.
        let pageToken: string | undefined = undefined;
        do {
            const result = await driveClient.listFiles('root', pageToken, 1000);
            initialFiles.push(...result.files);
            pageToken = result.nextPageToken || undefined;
        } while (pageToken);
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
