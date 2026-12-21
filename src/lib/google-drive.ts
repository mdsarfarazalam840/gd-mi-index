import { DriveFile } from '@/types';
import { getFileCategory } from '@/utils/fileHelpers';
import { fileCache } from './cache';

const SCOPES = [
    'https://www.googleapis.com/auth/drive.readonly',
    'https://www.googleapis.com/auth/drive.metadata.readonly',
];

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const DRIVE_FILES_ENDPOINT = 'https://www.googleapis.com/drive/v3/files';

// Only the fields the UI actually reads. Every extra field is serialised into
// both the /api/files response and the server-rendered RSC payload, and the
// Workers free plan gives a request just 10 ms of CPU. Dropped: createdTime,
// iconLink, webViewLink, parents (unused in the app).
const FILE_FIELDS = 'id, name, mimeType, size, modifiedTime, thumbnailLink, webContentLink';

/**
 * Escape a user-supplied value for interpolation into a Drive `q` query.
 * Drive query strings delimit literals with single quotes, so a raw `'`
 * (or `\`) in the value would break out of the literal and let a caller
 * inject arbitrary query clauses. Backslash must be escaped first.
 */
function escapeDriveQueryValue(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export class GoogleDriveClient {
    private accessToken: string | null = null;
    private tokenExpiry: number = 0;
    /** In-flight token exchange, shared by concurrent requests on a cold isolate. */
    private tokenPromise: Promise<string> | null = null;

    constructor() {
        // Credentials are resolved lazily in getAccessToken(); nothing to do here.
    }

    private get redirectUri(): string {
        return process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/api/auth/callback';
    }

    /**
     * Resolve a valid access token. Order: valid cached token ->
     * refresh-token grant -> static GOOGLE_ACCESS_TOKEN env.
     */
    private async getAccessToken(): Promise<string> {
        // Reuse cached token until it is about to expire
        if (this.accessToken && Date.now() < this.tokenExpiry) {
            return this.accessToken;
        }
        // A player opens with a burst of parallel range requests. Without this
        // they would each start their own refresh-token exchange on a cold
        // isolate; share one instead.
        if (!this.tokenPromise) {
            this.tokenPromise = this.fetchAccessToken().finally(() => {
                this.tokenPromise = null;
            });
        }
        return this.tokenPromise;
    }

    private async fetchAccessToken(): Promise<string> {

        const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;

        if (refreshToken) {
            const body = new URLSearchParams({
                grant_type: 'refresh_token',
                client_id: process.env.GOOGLE_CLIENT_ID || '',
                client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
                refresh_token: refreshToken,
            });

            const response = await fetch(TOKEN_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body,
            });

            if (!response.ok) {
                const text = await response.text();
                console.error('Error refreshing access token:', response.status, text);
                throw new Error('Failed to refresh Google access token');
            }

            const data = await response.json();
            this.accessToken = data.access_token;
            // Refresh ~60s early to avoid edge expiry races
            const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
            this.tokenExpiry = Date.now() + (expiresIn - 60) * 1000;
            return this.accessToken as string;
        }

        // Fall back to a directly-provided access token
        const staticToken = process.env.GOOGLE_ACCESS_TOKEN;
        if (staticToken) {
            this.accessToken = staticToken;
            this.tokenExpiry = Date.now() + 60 * 60 * 1000;
            return staticToken;
        }

        throw new Error('No Google credentials available (refresh token or access token required)');
    }

    /**
     * Generate OAuth URL for user authorization
     */
    getAuthUrl(): string {
        const params = new URLSearchParams({
            client_id: process.env.GOOGLE_CLIENT_ID || '',
            redirect_uri: this.redirectUri,
            response_type: 'code',
            access_type: 'offline',
            prompt: 'consent',
            scope: SCOPES.join(' '),
        });
        return `${AUTH_ENDPOINT}?${params.toString()}`;
    }

    /**
     * Exchange authorization code for tokens
     */
    async getTokens(code: string) {
        const body = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            client_id: process.env.GOOGLE_CLIENT_ID || '',
            client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
            redirect_uri: this.redirectUri,
        });

        const response = await fetch(TOKEN_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body,
        });

        if (!response.ok) {
            const text = await response.text();
            console.error('Error exchanging code for tokens:', response.status, text);
            throw new Error('Failed to exchange authorization code');
        }

        const tokens = await response.json();
        if (tokens.access_token) {
            this.setAccessToken(tokens.access_token);
        }
        return tokens;
    }

    /**
     * Set access token
     */
    setAccessToken(token: string) {
        this.accessToken = token;
        this.tokenExpiry = Date.now() + 60 * 60 * 1000;
    }

    /**
     * Map a raw Drive REST file object to a DriveFile
     */
    private mapFile(file: any): DriveFile {
        return {
            id: file.id || '',
            name: file.name || 'Untitled',
            mimeType: file.mimeType || 'application/octet-stream',
            size: file.size || undefined,
            modifiedTime: file.modifiedTime || undefined,
            createdTime: file.createdTime || undefined,
            thumbnailLink: file.thumbnailLink || undefined,
            iconLink: file.iconLink || undefined,
            webViewLink: file.webViewLink || undefined,
            webContentLink: file.webContentLink || undefined,
            parents: file.parents || undefined,
            isFolder: file.mimeType === 'application/vnd.google-apps.folder',
            category: getFileCategory(file.mimeType || 'application/octet-stream'),
        };
    }

    /**
     * List files in a folder with pagination
     */
    async listFiles(folderId?: string, pageToken?: string, pageSize: number = 50): Promise<{ files: DriveFile[]; nextPageToken?: string | null }> {
        // Create cache key
        const cacheKey = `files:${folderId || 'root'}:${pageToken || 'first'}:${pageSize}`;

        // Check cache
        const cached = fileCache.get<{ files: DriveFile[]; nextPageToken?: string | null }>(cacheKey);
        if (cached) {
            console.log(`[Cache Hit] Serving files for ${cacheKey}`);
            return cached;
        }

        try {
            console.log(`[API Call] Fetching files for ${cacheKey}`);
            const token = await this.getAccessToken();

            const query = folderId && folderId !== 'root'
                ? `'${escapeDriveQueryValue(folderId)}' in parents and trashed = false`
                : `'root' in parents and trashed = false`;

            const params = new URLSearchParams({
                q: query,
                pageSize: String(pageSize),
                fields: `nextPageToken, files(${FILE_FIELDS})`,
                orderBy: 'folder,name',
            });
            if (pageToken) {
                params.set('pageToken', pageToken);
            }

            const response = await fetch(`${DRIVE_FILES_ENDPOINT}?${params.toString()}`, {
                headers: { Authorization: `Bearer ${token}` },
            });

            if (!response.ok) {
                const text = await response.text();
                console.error('Error listing files details:', {
                    status: response.status,
                    body: text,
                });
                const err: any = new Error('Failed to list files from Google Drive');
                err.code = response.status;
                throw err;
            }

            // Read the body once as text. `response.json()` on a Response whose
            // stream is already held by another reader throws "This ReadableStream
            // is currently locked to a reader" — logging that path separately makes
            // the failure diagnosable instead of a generic "Failed to list files".
            let text: string;
            try {
                text = await response.text();
            } catch (readError: any) {
                console.error('listFiles: could not read Drive response body', {
                    status: response.status,
                    contentType: response.headers.get('content-type'),
                    contentEncoding: response.headers.get('content-encoding'),
                    bodyUsed: response.bodyUsed,
                    message: readError?.message,
                    stack: readError?.stack,
                });
                throw readError;
            }

            const data = JSON.parse(text);

            const files = (data.files || []).map((file: any) => this.mapFile(file));

            // Seed the per-file cache too, so a /api/stream hit for any listed
            // file in this isolate skips the separate metadata call.
            for (const file of files) {
                fileCache.set(`file_${file.id}`, file, 300);
            }

            const result = {
                files,
                nextPageToken: (data.nextPageToken as string | undefined) ?? null,
            };

            // Store in cache
            fileCache.set(cacheKey, result);

            return result;
        } catch (error: any) {
            console.error('Error listing files details:', {
                message: error.message,
                code: error.code,
                status: error.status,
                errors: error.errors
            });
            throw new Error('Failed to list files from Google Drive');
        }
    }

    /**
     * Search files
     */
    async searchFiles(query: string): Promise<DriveFile[]> {
        try {
            const token = await this.getAccessToken();

            const searchQuery = `name contains '${escapeDriveQueryValue(query)}' and trashed = false`;

            const params = new URLSearchParams({
                q: searchQuery,
                pageSize: '50',
                fields: `files(${FILE_FIELDS})`,
                orderBy: 'name',
            });

            const response = await fetch(`${DRIVE_FILES_ENDPOINT}?${params.toString()}`, {
                headers: { Authorization: `Bearer ${token}` },
            });

            if (!response.ok) {
                const text = await response.text();
                console.error('Error searching files:', response.status, text);
                throw new Error('Failed to search files from Google Drive');
            }

            const data = await response.json();

            const files = (data.files || []).map((file: any) => this.mapFile(file));

            return files;
        } catch (error) {
            console.error('Error searching files:', error);
            throw new Error('Failed to search files from Google Drive');
        }
    }

    /**
     * Get file by ID
     */
    async getFile(fileId: string): Promise<DriveFile | null> {
        const cacheKey = `file_${fileId}`;
        const cached = fileCache.get<DriveFile>(cacheKey);
        if (cached) return cached;

        try {
            const token = await this.getAccessToken();

            const params = new URLSearchParams({ fields: FILE_FIELDS });

            const response = await fetch(`${DRIVE_FILES_ENDPOINT}/${fileId}?${params.toString()}`, {
                headers: { Authorization: `Bearer ${token}` },
            });

            if (!response.ok) {
                console.error('Error getting file:', response.status);
                return null;
            }

            const file = await response.json();
            const mapped = this.mapFile(file);

            if (mapped) {
                fileCache.set(cacheKey, mapped, 300);
            }

            return mapped;
        } catch (error) {
            console.error('Error getting file:', error);
            return null;
        }
    }

    /**
     * Resolve a folder's breadcrumb chain (root → … → folder). Walks parents
     * with lightweight `fields=id,name,parents` lookups; cached for 5 minutes.
     */
    async getFilePath(fileId: string): Promise<Array<{ id: string; name: string }>> {
        const cacheKey = `path_${fileId}`;
        const cached = fileCache.get<Array<{ id: string; name: string }>>(cacheKey);
        if (cached) return cached;

        const chain: Array<{ id: string; name: string }> = [];
        let current: string | undefined = fileId;
        for (let depth = 0; depth < 10 && current; depth++) {
            const token = await this.getAccessToken();
            const response = await fetch(`${DRIVE_FILES_ENDPOINT}/${current}?fields=id,name,parents`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!response.ok) break;
            const file = await response.json();
            const parents: string[] = Array.isArray(file.parents) ? file.parents : [];
            // The Drive root folder has no parents of its own: stop before it.
            if (parents.length === 0) break;
            chain.unshift({ id: file.id, name: file.name || 'Folder' });
            current = parents[0];
        }

        const path = [{ id: 'root', name: 'Home' }, ...chain];
        fileCache.set(cacheKey, path, 300);
        return path;
    }

    /**
     * Get streaming URL for video
     */
    getStreamUrl(fileId: string): string {
        return `/api/stream/${fileId}`;
    }

    /**
     * Get file stream with range support.
     * Returns the raw fetch Response from Google Drive — callers forward
     * `response.body` (a Web ReadableStream) and pass through status/headers
     * so 206/Content-Range/Accept-Ranges survive. Never buffers the body.
     */
    async getFileStream(fileId: string, range?: string): Promise<Response> {
        const token = await this.getAccessToken();

        const headers: Record<string, string> = {
            Authorization: `Bearer ${token}`,
            'Accept-Encoding': 'identity',
        };
        if (range) {
            headers.Range = range;
        }

        const response = await fetch(`${DRIVE_FILES_ENDPOINT}/${fileId}?alt=media`, {
            headers,
        });

        return response;
    }
}

// Export singleton instance
export const driveClient = new GoogleDriveClient();
