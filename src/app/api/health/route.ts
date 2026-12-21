import { NextResponse } from 'next/server';

export const runtime = 'edge';

// Lightweight liveness probe for uptime monitors.
export async function GET() {
    return NextResponse.json(
        { status: 'ok', timestamp: new Date().toISOString() },
        { headers: { 'Cache-Control': 'no-store' } }
    );
}
