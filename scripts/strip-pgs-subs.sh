#!/usr/bin/env bash
#
# strip-pgs-subs.sh — Losslessly remux MKV/MP4 files to remove subtitle tracks.
#
# WHY: movi-player's bundled libav rejects our Blu-ray-remux MKVs with
# AVERROR_INVALIDDATA ("Failed to open media: File is corrupted or in an
# unsupported format") because of their PGS (hdmv_pgs_subtitle) tracks:
#   [matroska,webm] Unsupported encoding type
#   Could not find codec parameters for stream N (Subtitle: hdmv_pgs_subtitle)
# The video (HEVC) + audio (E-AC3/DDP5.1) streams are fine — only the image
# subtitle tracks trip the demuxer open. Dropping them lets movi open the file
# and decode audio. `-c copy` means NO re-encode: video/audio pass through
# bit-identical, so it's fast and lossless.
#
# USAGE:
#   scripts/strip-pgs-subs.sh <input-dir> [output-dir]
#
#   input-dir   Folder containing .mkv / .mp4 files to process (non-recursive).
#   output-dir  Where to write fixed files. Default: <input-dir>/nosubs
#
# Files that already have zero subtitle tracks are copied through untouched
# (they don't need fixing). Requires ffmpeg + ffprobe on PATH.

set -euo pipefail

IN_DIR="${1:-}"
if [[ -z "$IN_DIR" || ! -d "$IN_DIR" ]]; then
    echo "Usage: $0 <input-dir> [output-dir]" >&2
    echo "  <input-dir> must be an existing folder of .mkv/.mp4 files." >&2
    exit 1
fi

OUT_DIR="${2:-$IN_DIR/nosubs}"
mkdir -p "$OUT_DIR"

command -v ffmpeg  >/dev/null 2>&1 || { echo "ffmpeg not found on PATH." >&2; exit 1; }
command -v ffprobe >/dev/null 2>&1 || { echo "ffprobe not found on PATH." >&2; exit 1; }

shopt -s nullglob nocaseglob
files=("$IN_DIR"/*.mkv "$IN_DIR"/*.mp4)
shopt -u nocaseglob

if [[ ${#files[@]} -eq 0 ]]; then
    echo "No .mkv/.mp4 files found in: $IN_DIR" >&2
    exit 1
fi

echo "Found ${#files[@]} file(s) in $IN_DIR"
echo "Output -> $OUT_DIR"
echo

fixed=0; skipped=0; failed=0

for src in "${files[@]}"; do
    base="$(basename "$src")"
    dst="$OUT_DIR/$base"

    # Count subtitle streams. If none, nothing to strip.
    sub_count="$(ffprobe -v error -select_streams s \
        -show_entries stream=index -of csv=p=0 "$src" 2>/dev/null | grep -c . || true)"

    if [[ "${sub_count:-0}" -eq 0 ]]; then
        echo "SKIP  $base (no subtitle tracks)"
        skipped=$((skipped+1))
        continue
    fi

    echo "FIX   $base ($sub_count subtitle track(s)) ..."
    # -map 0  take all streams; -map -0:s drop every subtitle stream;
    # -c copy no re-encode; -sn extra guard against subtitles leaking through.
    if ffmpeg -y -hide_banner -loglevel error \
        -i "$src" -map 0 -map -0:s -c copy -sn "$dst"; then
        # Verify the output really has no subtitle streams left.
        left="$(ffprobe -v error -select_streams s \
            -show_entries stream=index -of csv=p=0 "$dst" 2>/dev/null | grep -c . || true)"
        if [[ "${left:-0}" -eq 0 ]]; then
            echo "  OK  -> $dst"
            fixed=$((fixed+1))
        else
            echo "  WARN: $left subtitle track(s) still present in output!" >&2
            failed=$((failed+1))
        fi
    else
        echo "  ERROR: ffmpeg failed on $base" >&2
        failed=$((failed+1))
    fi
done

echo
echo "Done. fixed=$fixed skipped=$skipped failed=$failed"
echo "Re-upload the files in $OUT_DIR to Google Drive to replace the originals."
