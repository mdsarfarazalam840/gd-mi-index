import { create } from 'zustand';

export interface FramexPlayRequest {
    /** TMDB id, e.g. "550" or "1396". */
    id: string;
    type: 'movie' | 'tv';
    title: string;
    poster?: string;
    backdrop?: string;
    year?: string;
    season?: number;
    episode?: number;
    /** Provider id from /api/providers; omitted means "auto cascade". */
    provider?: string;
}

interface FramexStore {
    /** The title currently open in the player. */
    request: FramexPlayRequest | null;
    /** The browse drawer (title search) open state. */
    browserOpen: boolean;
    play: (request: FramexPlayRequest) => void;
    closePlayer: () => void;
    setBrowserOpen: (open: boolean) => void;
    /** Swap the provider for the currently open title without closing. */
    setProvider: (provider: string | undefined) => void;
    /** Move to another episode of the open series. */
    setEpisode: (season: number, episode: number) => void;
    /** Re-run the stream lookup for the open title (retry button). */
    reload: () => void;
    /** Bumped by `reload()`; the player keys its lookup effect on it. */
    nonce: number;
}

export const useFramexStore = create<FramexStore>((set) => ({
    request: null,
    browserOpen: false,
    nonce: 0,

    play: (request) => set({ request, browserOpen: false }),

    closePlayer: () => set({ request: null }),

    setBrowserOpen: (open) => set({ browserOpen: open }),

    setProvider: (provider) =>
        set((state) => (state.request ? { request: { ...state.request, provider } } : state)),

    setEpisode: (season, episode) =>
        set((state) =>
            state.request ? { request: { ...state.request, season, episode, provider: undefined } } : state
        ),

    reload: () => set((state) => ({ nonce: state.nonce + 1 })),
}));