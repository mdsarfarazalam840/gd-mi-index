# Movi Player Integration Plan

## Current behaviour (shipped)

- **Engine choice** (`src/components/VideoPlayerMovi.tsx`): the native `<video>`
  element is used whenever the browser can decode the container — that means
  MP4/WebM play with the browser's own hardware pipeline (seeking, audio, no
  WASM). Matroska (`.mkv`) always goes to movi-player, because the native
  element cannot see the file's multiple audio tracks or embedded subtitles and
  silently plays unsupported codecs as silence. If the native element rejects a
  file (e.g. HEVC inside MP4), the player automatically hands it to movi-player.
- **Crash recovery**: the FFmpeg-WASM demuxer runs through Emscripten's Asyncify
  runtime, which can corrupt its instance when a seek races an in-flight range
  read (`RuntimeError: memory access out of bounds` in `doRewind`). Seeks are
  serialised and coalesced to one at a time, and if the engine still crashes the
  component rebuilds the player at the same position (up to twice). If it keeps
  crashing without 20s of healthy playback, playback falls back to the native
  `<video>` element instead of showing an error.
- **Resume**: saved progress is clamped to the file's real duration before it is
  used, so a stale value can no longer hand the demuxer an out-of-range offset.

## Why This Solves the Problem

Your test file: `Athiradi.2026.1080p.10bit...DDP5.1.x265.HEVC...mkv` (4.16 GB)
- **HEVC 10-bit video** — browsers can't decode this
- **E-AC3 (DDP 5.1) audio** — browsers can't decode this
- **4.16 GB size** — ffmpeg.wasm can't remux this (runs out of memory)

**movi-player (v0.3.5)** solves all three:
- Uses **WebCodecs** to access hardware HEVC decoders (Chrome 107+, Safari 16.4+)
- Decodes **AC-3/E-AC3** audio via its WASM audio pipeline
- Uses **range requests** — only reads what's needed, never downloads the whole file
- Native **multi-audio track switching** without remuxing

## Architecture Change

**Current (video.js + ffmpeg.wasm remux)**:
```
<video> element → proxy /api/stream → whole-file download → ffmpeg remux → swap source
```
Problems: 4GB memory, E-AC3 unsupported, HEVC unsupported

**New (movi-player + WebCodecs)**:
```
<canvas> element → MoviPlayer → range-request /api/stream → WASM demux → WebCodecs decode
```
Benefits: range reads only, hardware decode, AC-3/E-AC3/HEVC supported

## Implementation Steps

### 1. Install movi-player
```bash
npm install movi-player@0.3.5
```

### 2. Replace VideoPlayer.tsx
- Remove video.js dependency
- Import `MoviPlayer` from `'movi-player/player'`
- Replace `<video-js>` with `<canvas>`
- Initialize MoviPlayer with canvas ref
- Wire up events: `timeupdate`, `ended`, `statechange`
- Implement track switching via `selectAudioTrack(trackId)`

### 3. Remove Obsolete Code
- Delete `src/lib/audio-remux.ts` (whole-file remux no longer needed)
- Delete Phase 7c track probing (movi-player does this natively)
- Keep `src/lib/subtitle-extractor.ts` for now (subtitles handled separately)

### 4. Update package.json
- Remove: `video.js`, `@types/video.js`
- Add: `movi-player@0.3.5`
- Keep: ffmpeg libraries (still needed for subtitle extraction)

### 5. Test with Real File
Run `python test_audio_tracks.py` against the Athiradi.2026 file to verify:
- Video plays (HEVC decoded)
- Audio works (E-AC3 decoded)
- Multi-audio menu shows tracks
- Switching audio tracks works instantly (no remux)

## API Mapping

| Old (video.js) | New (movi-player) |
|---|---|
| `videojs(element, config)` | `new MoviPlayer({ canvas, source })` |
| `player.play()` | `await player.play()` |
| `player.pause()` | `player.pause()` |
| `player.currentTime(t)` | `player.seek(t)` |
| `player.currentTime()` | `player.getCurrentTime()` |
| `player.on('timeupdate')` | `player.on('timeupdate')` |
| N/A (manual remux) | `player.selectAudioTrack(id)` |
| `player.dispose()` | `player.destroy()` |

## Breaking Changes

1. **Canvas instead of `<video>`** — right-click save is disabled (content protection)
2. **No native controls** — must build custom UI (already have this)
3. **Async load** — `await player.load()` required before play
4. **Track IDs** — audio tracks have numeric IDs, not ordinals

## Risk Mitigation

- **Fallback**: Keep video.js code in a feature flag for H.264/AAC files
- **Browser support**: Chrome 107+, Safari 16.4+, Firefox 130+ (covers 95%+ of users)
- **Bundle size**: +180KB for programmatic player (acceptable)
- **Testing**: Verify with the actual 4GB test file before committing

## Next Action

Ready to implement? I'll:
1. Install movi-player
2. Rewrite VideoPlayer.tsx with the new API
3. Wire up multi-audio track switching
4. Remove obsolete remux code
5. Test with your Athiradi file

Say "proceed" and I'll start the integration.
