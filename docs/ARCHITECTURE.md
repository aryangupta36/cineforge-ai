# CineForge AI architecture

## Scope and implementation status

Local, single-user Windows application for your own voiceovers and video footage. No script generation, footage searching, or voice generation. All media processing is local. Whisper model installation will require a one-time download; no audio will be sent to a transcription service.

The full local workflow is implemented: projects/imports, CPU Whisper, Caption Studio, reviewed silence cuts, automatic footage arrangement, manual video tracks/trims, motion/colour/transitions, music ducking, rendered preview and 1080p MP4 export. See VIDEO_EDITOR.md for the integrated workflow and source paths, plus NARRATION_CUTS.md, CAPTION_STUDIO.md, TRANSCRIPTION.md and MEDIA_IMPORT.md for individual modules.

## Boundaries

```text
Browser (127.0.0.1:3000)
  | Next.js App Router / React / TypeScript / Tailwind
  v
Next.js Node runtime API
  | validate metadata, stream uploads, serve byte ranges, enqueue jobs
  +---- Prisma ---- SQLite metadata + job queue
  +--------------- Local storage (outside public/)
                         ^
Separate Node worker ----+---- FFmpeg / FFprobe
  | claim jobs + heartbeat     proxies, audio analysis, transitions, export
  +--------------------------- Python faster-whisper (CPU int8)
                               word timestamps + transcription
```

Use Next.js route handlers rather than a separate Express server. This avoids a second web server and cross-origin configuration. The rendering worker is a separate process so requests stay responsive during CPU-heavy operations. Use CPU-compatible tools on the Ryzen 7; do not assume CUDA availability. Start with one processing job and four FFmpeg threads, and benchmark before raising limits. The UI is not a cloud-hosted Sites application.

Use Prisma 6.19.3 consistently for CLI and client with its built-in SQLite connector. This avoids adding a native SQLite npm driver for the first Windows milestone. Versions are locked in package-lock.json. Database location is resolved identically by Prisma CLI and application code.

## Local files

```text
storage/
  cineforge.db                       # implemented
  projects/<project-id>/             # imported source folders implemented
    originals/<asset-id>.<extension> # implemented, preserved when detached
    media-jobs/<job-id>-<owner-id>/preview.wav # implemented verified narration
    proxies/<asset-id>.mp4          # planned derived artifacts below
    waveforms/<asset-id>.json
    transcripts/<job-id>.json
    captions/<revision>.srt
    captions/<revision>.ass
    renders/<job-id>.partial.mp4
    renders/<job-id>.mp4
    temp/<job-id>/
```

IDs, never submitted filenames, form disk paths. Keep the submitted name only as metadata. Preserve originals; edit metadata and derive new files. Validate media using FFprobe after streaming to a temporary file. Limits, disk-space checks, cleanup on failure, and byte-range streaming belong to uploads. Do not buffer large videos with request.formData(). Serve assets through ID-based handlers with validated paths; never expose arbitrary filesystem reads.

The current repository is under OneDrive. Prefer a non-synced local folder for large media and the future shared SQLite queue, to avoid syncing transient files and active database journals. MEDIA_ROOT is configurable now; see MEDIA_IMPORT.md before changing it after import. Existing .env files are preserved.

## Models by milestone

Implemented: Project; Asset (source path, microsecond duration, metadata, unique audio slot); Job (queue, model/language snapshot, ownership, progress, cancellation, errors, attempts); Transcript (immutable result JSON with segments/words, language, confidence); WorkerState (singleton lease and heartbeat).

CaptionTrack stores a source-bound editable JSON document and a revision token for conflict detection. NarrationEdit stores source-bound selected candidates, cuts, retained intervals and output duration. VideoTimeline stores integer-frame shots, source trims, a narration-map snapshot and music/finish settings. Job.inputJson holds immutable generation options or full timeline/caption/source render snapshots; outputJson stores bounded analyses or verified artifact metadata. Original recognition data remains in Transcript.payloadJson. Revisions prevent stale saves; render artifacts retain historical snapshots. Browsable timeline history and artifact-retention management are separate future enhancements.

The implemented worker uses SQLite with WAL mode, a busy timeout, short write transactions, a singleton lease, and transactional job claiming. Inference stays outside transactions. Redis is unnecessary for this personal workstation.

## Canonical timeline and synchronization

The recorded voiceover is the master clock. Store time as integer microseconds in edit data; round at output boundaries. Every clip, caption, and audio segment references the same timeline revision. FFprobe source durations/timebases are retained for conversion to presentation timestamps.

1. Analyze narration silence without changing the source audio.
2. Propose retained source intervals. Preserve configurable head/tail padding, short expressive pauses, and breath room; display suggestions before committing.
3. Build one source-to-output map: each interval has source start/end and cumulative output start. All silence edits use this exact mapping.
4. Map Whisper word spans through that map. Clip words spanning a removed interval or flag for review; never just subtract total silence from all timestamps.
5. Arrange video in the resulting output duration. Clip trim, order, loop/reuse policy, and transition overlap are explicit. If footage runs out, let the user choose reuse, freeze frame, or shorten the plan; do not silently lose narration.
6. Use FFmpeg trim/atrim, setpts/asetpts, consistent FPS/scale/pad and audio sample rate for assembled outputs. Derive crossfade offsets from the canonical timeline so overlap does not shorten the narration.

Pause and scene-boundary heuristics suggest cut points. They do not establish the semantic relationship between arbitrary footage and spoken words. Initially use ordered footage with duration-aware cuts and manual overrides; semantic scene matching is outside the first editing milestone.

## Captions

Local faster-whisper now runs in a project Python 3.12 environment, starting with multilingual base on CPU int8 and four threads. tiny/base/small are configurable. Model installation is explicit and one-time; runtime inference is offline. The implemented UI includes language choice, real source-position progress, cancellation, errors, timed-word playback and JSON export. Mixed-language recognition still needs review.

Caption Studio groups words into readable cues, saves text/timing/style edits, and exports SRT or styled ASS. It uses per-word ASS colour transforms and fade/pop transforms, verified through real libass rendering. Its preview follows original narration time. Video Editor now previews these captions on actual cut narration and exports matching SRT/ASS using the shared map. Full-text rewrites that no longer match timed words remain text-only rather than inventing alignment. Both previews support installed font families.

## Worker and recovery

Implemented transcription, silence-analysis, narration-preview, Generate Edit, video-preview and MP4-export job states: queued -> running -> completed / failed / cancelled. One worker owns a 15-second renewable lease and processes one job at a time. Completion is fenced by lease/job ownership and source state. Cancellation stops the owned Python child; transcription uses a parent-process watchdog and media work uses ownership-pipe EOF to kill FFmpeg after forced Node termination. Interrupted jobs recover after lease expiry, with three attempts maximum. Per-owner artifacts avoid collisions across attempts; validated results and completed state commit atomically. Generation checkpoints valid recognition/caption/silence results and publishes a new video timeline only after a successful preview with a matching revision.

FFmpeg launches with spawn/execFile argument arrays, shell disabled, windowsHide enabled. Parse -progress pipe:1 for genuine progress and drain stderr with bounded retention. Keep large outputs on disk. Cancellation must stop the owned subprocess tree on Windows and clean only that job's validated temp directory. Do not delete source files.

Render an immutable timeline/settings snapshot so browser edits cannot change an active export. Write a partial artifact, verify duration/streams/resolution with FFprobe, then rename atomically to its final name. Display errors and retry controls. Use a worker heartbeat for readiness rather than a UI toggle.

## Preview, music, and export

Preview and final output use the same sequential compiler at 640 × 360 and 1920 × 1080. Each shot is decoded/normalized independently with two encoder/filter threads, then identical video streams are concatenated. Burn-in and mixing finish the output. This bounds active decoder/filter memory independently of shot count. The preview player seeks actual output time; separate tracks show clip/narration/caption/music timing, with trim, reorder, duplicate/delete and split controls. The library player is explicitly a source preview. No fake waveforms are displayed.

Music loops/trims to narration duration with user dB gain, fade-in/out and sidechaincompress keyed by edited narration. A limiter constrains mixed peaks. Narration is decoded to sample-level 24-bit PCM cuts, mixed at 48 kHz stereo and encoded to AAC. Pitch is unchanged; mixed output is not bit-exact to the upload. Tests quantify music attenuation under voice, restored level during pauses, fade-in and preserved narration level.

Final export is H.264/libx264, yuv420p, AAC 320 kbps, MP4 +faststart, 1920 × 1080 16:9 with aspect-preserving scale/pad and chosen FPS (24/25/30/50/60). CRF 18/veryfast balances CPU cost and quality. Subtle zoom/pan, natural/cinematic/warm grades and straight/fade-through-black cuts are implemented. Fades stay within shot duration and cannot shorten narration. FFprobe checks exact frame count, dimensions, FPS, codecs, duration and A/V drift before atomic publication. Tests also decode real outputs and inspect pixels for shot order, transitions and caption burn-in.

## Local access and verification

Bind dev and production servers to 127.0.0.1. No internet-facing hosting, authentication service, or external API keys are needed. Reject cross-origin mutations. Future file APIs must also validate origin and IDs and stay within the storage root. Do not expose media via public/ or let request parameters become shell fragments.

Verification includes TypeScript, production build, validation tests, and isolated live API/browser tests. Media uses actual FFmpeg fixtures. Whisper uses an upstream speech recording and real CPU inference, including word timing, queued persistence, cancellation, lease/crash recovery, failed sources, silence, transcript download, and browser word playback. Each milestone must pass before advancing.

## Delivery sequence

1. Architecture, folder structure, dashboard, real project metadata (complete).
2. Streaming audio/video/music upload, metadata validation, playback and range requests (complete).
3. Separate worker + local Whisper + persistent word timestamps (complete).
4. Synchronized caption editor, styles, SRT and ASS generation (complete).
5. Silence detection, suggested cuts, shared remapping and narration preview (complete).
6. Video timeline with clip order, trims, seek and rendered preview (complete).
7. Fade-through-black transitions, zoom/pan, music fades and narration-keyed ducking (complete).
8. Verified preview/final rendering, download, cancellation and restart recovery (complete).

Reference documentation: https://nextjs.org/docs/app/getting-started/installation ; https://www.prisma.io/docs/orm/v6/overview/databases/sqlite ; https://github.com/SYSTRAN/faster-whisper ; https://ffmpeg.org/ffmpeg-filters.html
