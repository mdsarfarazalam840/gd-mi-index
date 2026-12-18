'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Search, Loader2, Play, Star, Calendar, ChevronLeft, ChevronRight, Tv, Film, Server } from 'lucide-react';
import { useFramexStore } from '@/store/useFramexStore';
import {
    type FramexMedia,
    type FramexListResponse,
    type FramexTitleDetail,
    type FramexSeason,
    type FramexEpisode,
    framexApiUrl,
} from '@/lib/framex';

// ---------------------------------------------------------------------------
// frameX browse drawer: trending grid, title search, detail sheet with the
// season/episode picker that hands off to the player.
// ---------------------------------------------------------------------------

const PAGE_SIZE = 24;

export default function FramexBrowser() {
    const { browserOpen, setBrowserOpen, play } = useFramexStore();

    const [query, setQuery] = useState('');
    const [debounced, setDebounced] = useState('');
    const [page, setPage] = useState(1);
    const [items, setItems] = useState<FramexMedia[]>([]);
    const [totalPages, setTotalPages] = useState(1);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const [detail, setDetail] = useState<FramexTitleDetail | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [season, setSeason] = useState(1);
    const [episodes, setEpisodes] = useState<FramexEpisode[]>([]);
    const [episodesLoading, setEpisodesLoading] = useState(false);

    const requestIdRef = useRef(0);

    // Debounce the search box so typing doesn't hammer the API.
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebounced(query.trim());
            setPage(1);
        }, 350);
        return () => clearTimeout(timer);
    }, [query]);

    // Listing: trending when the query is empty, search results otherwise.
    useEffect(() => {
        if (!browserOpen) return;
        const current = ++requestIdRef.current;
        const controller = new AbortController();

        setLoading(true);
        setError('');

        const path = debounced ? 'search' : 'trending';
        const params = new URLSearchParams();
        if (debounced) params.set('q', debounced);
        params.set('page', String(page));

        fetch(framexApiUrl(path, params.toString()), { signal: controller.signal })
            .then((response) => response.json())
            .then((data: FramexListResponse) => {
                if (current !== requestIdRef.current) return;
                const results = Array.isArray(data?.results) ? data.results : [];
                setItems(results);
                setTotalPages(Math.min(data?.totalPages || 1, 20));
                if (results.length === 0) setError('Nothing matched that search.');
            })
            .catch((err) => {
                if (controller.signal.aborted || current !== requestIdRef.current) return;
                setError(err instanceof Error ? err.message : 'Search failed.');
                setItems([]);
            })
            .finally(() => {
                if (current === requestIdRef.current) setLoading(false);
            });

        return () => controller.abort();
    }, [browserOpen, debounced, page]);

    const openDetail = useCallback((item: FramexMedia) => {
        setDetailLoading(true);
        setDetail({ ...item } as FramexTitleDetail);
        setSeason(1);
        setEpisodes([]);

        const path = item.type === 'tv' ? `tv/${item.id}` : `meta?id=${item.id}&type=movie`;
        fetch(framexApiUrl(path))
            .then((response) => response.json())
            .then((data: FramexTitleDetail) => {
                if (!data) return;
                setDetail({ ...item, ...data });
            })
            .catch(() => { /* keep the light version from the grid */ })
            .finally(() => setDetailLoading(false));
    }, []);

    // Load the episode list whenever the detail sheet is a series.
    useEffect(() => {
        if (!detail || detail.type !== 'tv') return;
        const controller = new AbortController();
        setEpisodesLoading(true);

        fetch(framexApiUrl(`tv/${detail.id}/season/${season}`), { signal: controller.signal })
            .then((response) => response.json())
            .then((data) => {
                const list: FramexEpisode[] = Array.isArray(data?.episodes) ? data.episodes : [];
                setEpisodes(list);
            })
            .catch(() => setEpisodes([]))
            .finally(() => setEpisodesLoading(false));

        return () => controller.abort();
    }, [detail?.id, detail?.type, season]);

    const seasons: FramexSeason[] = useMemo(() => {
        const list = Array.isArray(detail?.seasons) ? detail!.seasons! : [];
        return list.filter((s) => (s.season_number ?? 0) > 0).sort((a, b) => a.season_number - b.season_number);
    }, [detail]);

    if (!browserOpen) return null;

    const startMovie = (item: FramexMedia) => {
        play({
            id: item.id,
            type: 'movie',
            title: item.title,
            poster: item.poster || item.image,
            backdrop: item.backdrop,
            year: item.year,
        });
        setDetail(null);
    };

    const startEpisode = (episodeNumber: number) => {
        if (!detail) return;
        play({
            id: detail.id,
            type: 'tv',
            title: detail.title,
            poster: detail.poster || detail.image,
            backdrop: detail.backdrop,
            year: detail.year,
            season,
            episode: episodeNumber,
        });
        setDetail(null);
    };

    const startSeries = () => {
        if (!detail) return;
        const first = episodes[0];
        startEpisode(first?.episode_number ?? first?.number ?? 1);
    };

    return (
        <div className="fixed inset-0 z-[115] bg-black/80 backdrop-blur-sm flex items-stretch justify-center">
            <div className="relative w-full max-w-screen-2xl m-0 sm:m-4 sm:rounded-2xl bg-background border border-white/10 overflow-hidden flex flex-col shadow-2xl">
                {/* Header */}
                <div className="flex items-center gap-3 px-4 py-3 border-b border-white/10">
                    <div className="flex items-center gap-2 text-primary">
                        <Tv className="h-5 w-5" />
                        <span className="font-semibold tracking-tight">frameX</span>
                    </div>

                    <div className="flex-1 relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <input
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder="Search movies and series…"
                            className="w-full h-10 pl-10 pr-4 rounded-full border border-white/10 bg-white/5 text-sm focus:outline-none focus:ring-1 focus:ring-primary/50"
                        />
                    </div>

                    <button
                        onClick={() => setBrowserOpen(false)}
                        className="p-2.5 rounded-full bg-white/10 hover:bg-white/20 border border-white/10"
                        title="Close"
                    >
                        <X className="h-5 w-5" />
                    </button>
                </div>

                {/* Grid */}
                <div className="flex-1 overflow-y-auto p-4">
                    {loading && items.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-24 gap-3">
                            <Loader2 className="h-10 w-10 animate-spin text-primary" />
                            <p className="text-sm text-muted-foreground">Pulling the catalogue…</p>
                        </div>
                    ) : error && items.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-24 gap-2 text-center">
                            <p className="text-sm text-muted-foreground">{error}</p>
                        </div>
                    ) : (
                        <>
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-3">
                                {items.map((item) => (
                                    <button
                                        key={`${item.type}-${item.id}`}
                                        onClick={() => openDetail(item)}
                                        className="group relative text-left rounded-xl overflow-hidden border border-white/5 bg-white/[0.03] hover:border-primary/40 transition-all hover:-translate-y-0.5"
                                    >
                                        <div className="relative aspect-[2/3] bg-black/40">
                                            {item.poster || item.image ? (
                                                // eslint-disable-next-line @next/next/no-img-element
                                                <img
                                                    src={item.poster || item.image}
                                                    alt={item.title}
                                                    className="w-full h-full object-cover"
                                                    loading="lazy"
                                                />
                                            ) : (
                                                <div className="flex h-full items-center justify-center text-muted-foreground">
                                                    {item.type === 'tv' ? <Tv className="h-8 w-8" /> : <Film className="h-8 w-8" />}
                                                </div>
                                            )}
                                            <div className="absolute inset-0 opacity-0 group-hover:opacity-100 bg-black/50 transition-opacity flex items-center justify-center">
                                                <div className="h-11 w-11 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg">
                                                    <Play className="h-5 w-5" />
                                                </div>
                                            </div>
                                            {item.rating && item.rating !== 'N/A' && (
                                                <div className="absolute top-1.5 right-1.5 flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium">
                                                    <Star className="h-3 w-3 text-yellow-400" />
                                                    {item.rating}
                                                </div>
                                            )}
                                        </div>
                                        <div className="p-2">
                                            <p className="text-xs font-medium truncate" title={item.title}>{item.title}</p>
                                            <p className="text-[11px] text-muted-foreground flex items-center gap-1">
                                                <Calendar className="h-3 w-3" />
                                                {item.year || '—'}
                                                {item.type === 'tv' && <span className="ml-1 uppercase">SERIES</span>}
                                            </p>
                                        </div>
                                    </button>
                                ))}
                            </div>

                            {totalPages > 1 && (
                                <div className="flex items-center justify-center gap-3 py-6">
                                    <button
                                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                                        disabled={page <= 1 || loading}
                                        className="flex items-center gap-1 px-3 py-1.5 rounded-full border border-white/10 bg-white/5 text-sm disabled:opacity-40"
                                    >
                                        <ChevronLeft className="h-4 w-4" /> Prev
                                    </button>
                                    <span className="text-xs text-muted-foreground">
                                        {page} / {totalPages}
                                    </span>
                                    <button
                                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                        disabled={page >= totalPages || loading}
                                        className="flex items-center gap-1 px-3 py-1.5 rounded-full border border-white/10 bg-white/5 text-sm disabled:opacity-40"
                                    >
                                        Next <ChevronRight className="h-4 w-4" />
                                    </button>
                                </div>
                            )}
                        </>
                    )}
                </div>

                {/* Detail sheet */}
                {detail && (
                    <div className="absolute inset-0 z-20 bg-black/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-6">
                        <div className="relative w-full max-w-4xl max-h-full overflow-y-auto rounded-2xl bg-background border border-white/10 shadow-2xl">
                            <button
                                onClick={() => setDetail(null)}
                                className="absolute top-3 right-3 z-10 p-2 rounded-full bg-black/60 hover:bg-black/80 border border-white/10"
                            >
                                <X className="h-4 w-4" />
                            </button>

                            {detail.backdrop && (
                                <div className="relative h-40 sm:h-56 w-full overflow-hidden rounded-t-2xl">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={detail.backdrop} alt="" className="w-full h-full object-cover" />
                                    <div className="absolute inset-0 bg-gradient-to-t from-background via-background/50 to-transparent" />
                                </div>
                            )}

                            <div className="p-4 sm:p-6 -mt-12 relative">
                                <div className="flex gap-4">
                                    {detail.poster || detail.image ? (
                                        // eslint-disable-next-line @next/next/no-img-element
                                        <img
                                            src={detail.poster || detail.image}
                                            alt={detail.title}
                                            className="hidden sm:block w-28 rounded-lg border border-white/10 shrink-0"
                                        />
                                    ) : null}

                                    <div className="min-w-0 flex-1">
                                        <h2 className="text-xl sm:text-2xl font-bold tracking-tight">
                                            {detail.title}
                                            {detail.year ? <span className="text-muted-foreground font-normal"> ({detail.year})</span> : null}
                                        </h2>

                                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                            {detail.rating && detail.rating !== 'N/A' && (
                                                <span className="flex items-center gap-1">
                                                    <Star className="h-3 w-3 text-yellow-400" /> {detail.rating}
                                                </span>
                                            )}
                                            {Array.isArray(detail.genres) &&
                                                detail.genres.slice(0, 3).map((genre) => (
                                                    <span key={genre} className="px-2 py-0.5 rounded-full bg-white/10">
                                                        {genre}
                                                    </span>
                                                ))}
                                            <span className="px-2 py-0.5 rounded-full bg-primary/20 text-primary">
                                                {detail.type === 'tv' ? 'Series' : 'Movie'}
                                            </span>
                                        </div>

                                        {detail.overview && (
                                            <p className="mt-3 text-sm text-muted-foreground leading-relaxed line-clamp-4">
                                                {detail.overview}
                                            </p>
                                        )}

                                        <div className="mt-4 flex flex-wrap items-center gap-2">
                                            {detail.type === 'tv' ? (
                                                <button
                                                    onClick={startSeries}
                                                    className="flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-primary-foreground text-sm font-medium hover:opacity-90"
                                                >
                                                    <Play className="h-4 w-4" /> Play S{season}E{episodes[0]?.episode_number ?? 1}
                                                </button>
                                            ) : (
                                                <button
                                                    onClick={() => startMovie(detail)}
                                                    className="flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-primary-foreground text-sm font-medium hover:opacity-90"
                                                >
                                                    <Play className="h-4 w-4" /> Play
                                                </button>
                                            )}
                                            <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                                                <Server className="h-3 w-3" /> auto server cascade
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                {detail.type === 'tv' && (
                                    <div className="mt-5">
                                        {seasons.length > 0 && (
                                            <div className="flex flex-wrap gap-2 mb-3">
                                                {seasons.map((s) => (
                                                    <button
                                                        key={s.season_number}
                                                        onClick={() => setSeason(s.season_number)}
                                                        className={`px-3 py-1.5 rounded-full text-xs border transition-colors ${
                                                            season === s.season_number
                                                                ? 'bg-primary text-primary-foreground border-primary'
                                                                : 'bg-white/5 border-white/10 hover:bg-white/10'
                                                        }`}
                                                    >
                                                        {s.name || `Season ${s.season_number}`}
                                                    </button>
                                                ))}
                                            </div>
                                        )}

                                        {episodesLoading ? (
                                            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                                                <Loader2 className="h-4 w-4 animate-spin" /> Loading episodes…
                                            </div>
                                        ) : (
                                            <div className="grid sm:grid-cols-2 gap-2">
                                                {episodes.map((episode) => (
                                                    <button
                                                        key={episode.id ?? `${episode.season_number}-${episode.episode_number}`}
                                                        onClick={() =>
                                                            startEpisode(episode.episode_number ?? episode.number ?? 1)
                                                        }
                                                        className="flex gap-3 items-start p-2 rounded-lg border border-white/5 bg-white/[0.03] hover:border-primary/40 hover:bg-white/[0.06] transition-colors text-left"
                                                    >
                                                        {episode.still || episode.still_path ? (
                                                            // eslint-disable-next-line @next/next/no-img-element
                                                            <img
                                                                src={episode.still || episode.still_path}
                                                                alt=""
                                                                className="w-24 h-14 object-cover rounded shrink-0"
                                                                loading="lazy"
                                                            />
                                                        ) : (
                                                            <div className="w-24 h-14 rounded bg-black/40 shrink-0" />
                                                        )}
                                                        <div className="min-w-0">
                                                            <p className="text-xs font-medium truncate">
                                                                E{episode.episode_number ?? episode.number} · {episode.name}
                                                            </p>
                                                            <p className="text-[11px] text-muted-foreground line-clamp-2">
                                                                {episode.overview || 'No description.'}
                                                            </p>
                                                        </div>
                                                    </button>
                                                ))}
                                                {episodes.length === 0 && !episodesLoading && (
                                                    <p className="text-sm text-muted-foreground py-4">
                                                        No episodes listed for this season.
                                                    </p>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                )}

                                {detailLoading && (
                                    <div className="pointer-events-none absolute inset-0 flex items-start justify-center pt-6">
                                        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}