# CineForge background worker

Run npm run whisper:setup once, then npm run worker alongside the web app. worker.ts consumes persistent SQLite transcription, silence, narration-preview, Generate Edit, video-preview and MP4-export jobs. whisper_bridge.py runs local CPU Whisper; media_bridge.py supervises FFmpeg. video-generation.ts orchestrates the complete edit, and video-render.ts compiles shots sequentially, mixes narration/music, burns captions and verifies the output.

The worker claims jobs transactionally, runs one at a time, publishes real heartbeat/progress, and supports cancellation and lease-based recovery. Word timestamps, analyses, cut maps and video timelines are stored in SQLite. Renders use immutable timeline/caption/source snapshots and per-owner artifacts. EOF on the owning Node pipe kills/reaps FFmpeg, including after a forced Node exit. Only verified MP4 files are published; failed/cancelled artifacts are cleaned and originals are retained.

See ../docs/VIDEO_EDITOR.md, ../docs/NARRATION_CUTS.md and ../docs/TRANSCRIPTION.md for exact commands, paths, APIs, limits and tests. See ../docs/ARCHITECTURE.md for processing details.
