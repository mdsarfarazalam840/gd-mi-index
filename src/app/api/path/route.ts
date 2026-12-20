import { NextRequest, NextResponse } from 'next/server';
import { driveClient } from '@/lib/google-drive';

export const runtime = 'edge';

// `GET /api/path?fileId=<folderId>` → breadcrumb chain for a deep-linked folder:
//   { path: [{ id: 'root', name: 'Home' }, { id: '…', name: 'Movies' }, …] }
export async function GET(request: NextRequest) {
    const fileId = request.nextUrl.searchParams.get('fileId');
    if (!fileId || fileId === 'root') {
        return NextResponse.json(
            { path: [{ id: 'root', name: 'Home' }] },
            { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' } }
        );
    }

    try {
        const path = await driveClient.getFilePath(fileId);
        return NextResponse.json(
            { path },
            { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' } }
        );
    } catch (error) {
        console.error('Error resolving folder path:', error);
        return NextResponse.json({
            path: [{ id: 'root', name: 'Home' }, { id: fileId, name: 'Folder' }],
        });
    }
}
