import { NextRequest, NextResponse } from 'next/server';
import { driveClient } from '@/lib/google-drive';

export const runtime = 'edge';

export async function GET(request: NextRequest) {
    try {
        const searchParams = request.nextUrl.searchParams;
        const folderId = searchParams.get('folderId') || 'root';

        // Walk all Drive pages to get the complete folder listing.
        // Client-side filtering and pagination over the full set ensures
        // filters work from page 1 and the last page is known.
        const allFiles = [];
        let pageToken: string | undefined = undefined;

        do {
            const { files, nextPageToken } = await driveClient.listFiles(folderId, pageToken, 1000);
            allFiles.push(...files);
            pageToken = nextPageToken || undefined;
        } while (pageToken);

        return NextResponse.json(
            {
                success: true,
                data: allFiles,
                count: allFiles.length,
            },
            {
                headers: {
                    'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
                },
            }
        );
    } catch (error: any) {
        console.error('Error fetching files:', error);

        // Check if it's an authentication error
        if (error.message?.includes('No access') || error.code === 401) {
            return NextResponse.json(
                {
                    success: false,
                    error: 'Authentication required',
                    needsAuth: true,
                },
                { status: 401 }
            );
        }

        return NextResponse.json(
            {
                success: false,
                error: error.message || 'Failed to fetch files',
            },
            { status: 500 }
        );
    }
}
