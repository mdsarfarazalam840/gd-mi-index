// Minimal type surface for libass-wasm (JavascriptSubtitlesOctopus 4.x).
// The package ships no types; we only declare what VideoPlayer uses.
declare module 'libass-wasm' {
    export interface SubtitlesOctopusOptions {
        /** HTML5 <video> the overlay attaches its listeners + canvas to. */
        video?: HTMLVideoElement;
        /** Existing canvas to render into (otherwise one is created). */
        canvas?: HTMLCanvasElement;
        /** URL of the subtitle file. Provide this or subContent. */
        subUrl?: string;
        /** Raw subtitle text (ASS/SSA/SRT). Provide this or subUrl. */
        subContent?: string;
        /** URL of the WASM worker (served same-origin). */
        workerUrl?: string;
        /** URL of the legacy (asm.js) worker for non-WASM browsers. */
        legacyWorkerUrl?: string;
        /** Extra font file URLs to make available to the renderer. */
        fonts?: string[];
        /** Map of lowercase font-name → URL. */
        availableFonts?: Record<string, string>;
        /** Override the fallback font URL. */
        fallbackFont?: string;
        /** Blend mode: 'wasm-blend' (default), 'js-blend', or 'lossy'. */
        renderMode?: 'wasm-blend' | 'js-blend' | 'lossy';
        /** Rendering resolution scale. */
        targetFps?: number;
        onReady?: () => void;
        onError?: (error: unknown) => void;
    }

    export default class SubtitlesOctopus {
        constructor(options: SubtitlesOctopusOptions);
        /** Replace the current track with raw content. */
        setTrack(content: string): void;
        /** Replace the current track by URL. */
        setTrackByUrl(url: string): void;
        /** Remove the current subtitles without disposing. */
        freeTrack(): void;
        /** Tear down the worker + canvas. */
        dispose(): void;
    }
}
