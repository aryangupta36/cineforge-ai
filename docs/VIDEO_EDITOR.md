# CineForge video editor and MP4 export

The local workflow is implemented: import your own voiceover and footage, click **Generate Edit**, review an actual rendered preview, adjust the timeline/captions/music, and export **1920 × 1080 MP4**. Processing stays on your machine. No script, stock-footage or voice-generation service is used.

## Run the prepared workspace

Open two PowerShell terminals:

```powershell
Set-Location 'C:\Users\aryan\OneDrive\Desktop\CineForge AI'
npm run dev
```

```powershell
Set-Location 'C:\Users\aryan\OneDrive\Desktop\CineForge AI'
npm run worker
```

Open http://127.0.0.1:3000. The server binds to loopback. The separate worker processes one job at a time and publishes its real heartbeat in the UI. To apply a future update, stop both processes before `npm run setup` or `npm run build` because Windows locks Prisma's DLL. Your existing .env is preserved; no API key or new dependency is required.

For a fresh installation, use README.md and TRANSCRIPTION.md first: `npm ci`, `npm run setup`, `npm run whisper:setup`. FFmpeg/FFprobe and the existing Python 3.12 environment must be available. Model setup needs a one-time download; runtime recognition is offline.

## Upload, generate, review, export

1. Create/open a project. Import one MP3/WAV voiceover, one or more MP4/MOV clips and optional MP3/WAV background music.
2. Click **Open Video Editor**, then **Generate Edit**. Existing current-source captions and reviewed silence decisions are reused. If necessary, generation runs real Whisper transcription, creates captions, detects pauses and applies padded suggestions, detects footage scene changes, arranges clips, and renders a review MP4.
3. Play/seek **Video preview**. It includes the actual narration cuts, footage, motion, transitions, caption burn-in and music mix. The separate library player is explicitly a source preview.
4. Click video blocks to choose a clip. Drag blocks or use move buttons to reorder. Adjust source in/out points, screen duration, motion and transitions; split at the playhead, duplicate/delete clips, or append footage from the library.
5. Use **Fit footage to narration** if coverage becomes too short. It repeats clips in the current order and trims the final block to fit. Alternatively extend the final clip's screen duration to hold its last frame. Extra footage after narration ends is trimmed at render time.
6. Edit caption text and original-source cue times in **Caption editing**. Save captions separately. **Caption Studio** provides font, colour, position, emphasis, word timing, animation and subtitle export. Changing saved captions invalidates preview freshness without changing an active render snapshot.
7. Adjust music dB, ducking, fade-in/out, colour finish, transition length, burned-in captions and export FPS. Save the timeline. Click **Render video preview** to review changes, then **Export 1080p MP4**.
8. Wait for stream verification and use **Download 1080p MP4** in Render jobs. Jobs can be cancelled and retried. Completed artifacts identify their saved revision; older snapshot downloads remain available.

Unsaved timeline/caption changes disable rendering, downloads and project switching. Reload/discard controls restore saved data; browser unload warns about unsaved changes. Save before using internal navigation. Revisions prevent an older tab from overwriting a newer save. Caption saves and timeline saves are separate operations.

## Automatic edit decisions

Generation settings include recording language, 1–30 second target shots, scene detection, subtle motion, straight cuts/fade-through-black, automatic silence removal and use of saved silence decisions. The shortage policy is visible and explicit: repeat footage in order (default), hold the final frame, or require enough footage.

Saved silence choices take precedence when **Use my saved silence choices** is enabled. Otherwise **Remove detected silence** runs a new -35 dB/700 ms analysis with 180 ms padding per edge and 80 ms protection around recognized words. New analysis and selected cuts are saved for review in **Silence review**. Turn both options off for the original narration. Silence detection measures amplitude, not meaning; review quiet speech and expressive pauses. NARRATION_CUTS.md explains timing, limits and adjustments.

Footage is used in imported order. Scene analysis samples two frames per second at a reduced size and detects changes using FFmpeg's scene score; it can miss changes between samples. Shot planning also considers nearby narration gaps and retained-audio joins. This is deterministic timing-based arrangement, not semantic matching of arbitrary footage to spoken words. Review visual relevance and reorder as needed.

A new generation replaces the clip layout only after its preview succeeds, using a timeline revision check. It preserves current-source manual caption edits and can reuse reviewed cuts. Valid transcription/caption/silence checkpoints may remain after cancellation or a later generation error, so a retry can reuse completed work. If you change silence choices after generation, regenerate using saved cuts; the old timeline is marked stale and cannot be exported as current.

## Timeline and rendering

The saved VideoTimeline stores integer clip frame counts, source trims, a full narration source/output map, FPS, music and finish settings. Supported FPS: **24, 25, 30, 50, 60**. The narration controls output duration, rounded upward to one final video frame; audio is padded only to that boundary, never sped up or shortened to match footage. All tracks use output time. Original clips, recordings and recognition data are preserved.

The worker renders clips sequentially with two FFmpeg encoder/filter threads, then concatenates identical video streams. This avoids opening hundreds of decoders and a giant filter graph on a 16 GB machine. Preview and export use the same compiler/settings: **640 × 360** review video and **1920 × 1080** final video, both 16:9 and the chosen FPS. Aspect ratio is preserved using scale/pad. Clip audio is muted; narration is the primary track.

Motion choices: none, slow zoom in/out, pan left/right (4% overscan). Colour: natural, cinematic, warm. Transition choices: straight cuts or fade-through-black, with configurable 100–1,000 ms total length. Fades stay inside shot duration, so they do not shorten narration. This release does not implement overlapping dissolves, arbitrary compositing, multiple visual layers or waveform editing.

Narration cuts retain decoded samples in a temporary 24-bit PCM WAV at the original sample rate/channel count. Final audio is mixed at 48 kHz stereo and encoded to AAC 320 kbps. Music loops/trims to output duration, uses -40 to 0 dB gain and 0–10 second fades (clamped to half the output length). Automatic ducking uses FFmpeg sidechain compression keyed by edited narration; a limiter constrains mixed peaks. No pitch change, time stretch or voice synthesis is used. Decoding/re-encoding is required for mixing; the final MP4 audio is not bit-exact to the upload.

Saved captions are remapped through the same narration intervals and burned with libass, preserving installed fonts, emphasis, current-word highlighting and fade/pop tags. Browser caption canvases approximate font rendering; the actual video preview shows libass output. Font files are not bundled; install suitable fonts for your writing system. SRT/ASS downloads are available in Caption Studio and Silence review.

Final video uses **H.264/libx264**, **yuv420p**, AAC and MP4 **+faststart**. A partial MP4 is probed for codec, dimensions, exact frame count/FPS, duration and audio/video drift before it is atomically published. New browser edits cannot mutate an already queued render: its complete timeline, captions and source IDs are captured in Job.inputJson.

## Limits, recovery and local files

At most 500 timeline clips and 12 hours of planned footage are accepted. Caption/silence limits remain in their module docs. The PCM narration intermediate is capped at 2 GiB; very long recordings may need splitting. Disk-space checks reserve the estimated PCM/intermediate/final sizes plus 256 MiB. Long 1080p jobs are CPU work and can take substantial time on a Ryzen 7 7730U; no CUDA/GPU is assumed. Benchmark your typical footage before planning a long production session.

The persistent worker owns a 15-second renewable lease. Queued tasks survive web-server restarts. A forced worker interruption recovers after lease expiry, with up to three attempts. Python supervises FFmpeg through the owning Node pipe; cancellation or Node termination closes that pipe, kills/reaps FFmpeg and prevents orphan rendering. Completed state is fenced by job/lease ownership and active source IDs. Failed/cancelled artifacts are removed only inside the verified attempt directory; interrupted attempts are removed on retry. Originals are never deleted.

Runtime storage (or the configured MEDIA_ROOT):

```text
storage/projects/<projectId>/originals/<assetId>.<extension>
storage/projects/<projectId>/media-jobs/<jobId>-<workerOwnerId>/video.mp4
storage/projects/<projectId>/media-jobs/<jobId>-<workerOwnerId>/captions.ass
storage/cineforge.db
```

Successful preview/export files remain until manually managed; automatic retention/cleanup and a browsable timeline undo history are not included. Current timeline revisions are concurrency tokens, while render jobs retain immutable output snapshots. Downloads remain available for completed historical renders even if you later edit the timeline or detach a source. Media is served by project/job IDs with byte ranges, never by a request-supplied path or public/ directory.

## API

Mutations accept same-origin application/json and enforce a 1 MiB request limit. The server validates project ownership, active asset kinds, source trim bounds, frame counts, narration-map immutability, settings ranges and revision tokens.

| Method/path | Request or result |
| --- | --- |
| GET `/api/projects/:id/video` | Assets, saved timeline/revision, source freshness, worker status and latest 30 video jobs/artifacts |
| POST `/api/projects/:id/video` | `{ "action": "generate", "revision": 0, "options": { "removeSilence": true, "useSavedCuts": true, "detectScenes": true, "animate": true, "shotSeconds": 4, "shortage": "repeat", "transition": "fadeblack", "language": "auto" } }` |
| PUT `/api/projects/:id/video` | `{ "revision": 1, "document": <saved-document-with-manual-changes> }` |
| POST `/api/projects/:id/video` | `{ "action": "preview", "revision": 2 }` or `{ "action": "export", "revision": 2 }` |
| POST `/api/projects/:id/video` | `{ "action": "retry", "revision": 2, "jobId": "failed-or-cancelled-id" }` renders the current saved edit using the failed job's preview/export kind |
| POST `/api/projects/:id/jobs/:jobId/cancel` | Cancels queued/running work |
| GET/HEAD `/api/projects/:id/video/:jobId/media` | Completed MP4 with byte ranges; `?download=1` returns an attachment |

Enqueue returns 202. Stale revisions/source changes return 409; invalid settings return 400; short coverage or render limits return 422. Retry generation using Generate Edit and its displayed settings. Preview freshness includes timeline and caption revisions/settings; older outputs are labelled as earlier snapshots.

## Exact source paths and verification

```text
src/app/studio/[tool]/page.tsx
src/components/video-editor.tsx
src/components/video-caption-panel.tsx
src/lib/video-model.ts
src/lib/video-filters.ts
src/lib/video-service.ts
src/app/api/projects/[id]/video/route.ts
src/app/api/projects/[id]/video/[jobId]/media/route.ts
workers/video-generation.ts
workers/video-render.ts
workers/media_bridge.py
workers/worker.ts
prisma/schema.prisma
prisma/migrations/20261101050000_video_timeline/migration.sql
tests/video-model.test.ts
tests/video-render.test.ts
tests/video-workflow.test.ts
```

```powershell
npm run setup
npm run typecheck
npm run build
npm run test:fixtures
npm test
```

Tests use isolated migrated SQLite databases and generated/imported test media under .test-output, never your studio database or recordings. Model tests cover exact duration, shortage decisions, scene/pause boundaries and rejected edits. Real FFmpeg tests inspect 1080p frame pixels for footage order/transitions/caption burn-in, decode the MP4, verify fast-start structure, measure music ducking/fades and narration level, and detect a real scene boundary. Workflow tests exercise actual Whisper generation, persistent edits, active-render snapshots, stale saves/captions, downloads/ranges, cancellation, forced worker recovery and the browser upload→generate→edit→preview→export flow. Screenshots: `.test-output/video-editor-desktop.png`, `video-editor-mobile.png`, `finished-video-frame.png`.

References: [FFmpeg filters](https://ffmpeg.org/ffmpeg-filters.html), [FFmpeg sidechaincompress](https://ffmpeg.org/ffmpeg-filters.html#sidechaincompress), [FFmpeg MOV/MP4 faststart](https://ffmpeg.org/ffmpeg-formats.html#mov_002c-mp4_002c-ismv), [ASS tags](https://aegisub.org/docs/latest/ass_tags/).
