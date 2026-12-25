# Silence detection and narration cuts — milestone 5

Silence review analyzes your actual voiceover with FFmpeg, suggests pause removals, saves reviewed cut decisions, renders edited narration to WAV and exports synchronized SRT/ASS. The complete Video Editor now consumes these saved cuts for footage arrangement, music mixing and MP4 export; see VIDEO_EDITOR.md.

## Use it

1. Open a project and import a voiceover. Optionally transcribe it first and create/style captions in Caption Studio.
2. Select **Review silence and narration cuts** in the project, or open **Video Editor**, choose your project and click **Silence review**.
3. Set **Quiet threshold**, **Minimum pause** and **Keep each edge**, then click **Analyze silence**.
4. Listen to the original around each suggestion. Check the pauses to remove, use **Select all cuts**, or **Keep all pauses**. No cuts are applied by analysis alone.
5. Click **Save cut choices**, then **Render narration preview**. The worker renders and verifies the audio. Play and seek the actual output and download the edited WAV.
6. If saved captions exist for this voiceover, the output preview displays their remapped cues and word highlighting. Download **edited SRT** or **edited ASS** alongside the WAV. Caption Studio's own downloads continue to use the original timeline.

A new analysis does not replace the saved edit. Its new candidate list initially has no removals selected. Saving that list explicitly replaces the edit and increments its revision. Reloading discards local checkbox changes. The saved edit and its immutable preview-job snapshot remain in SQLite until explicitly replaced. Revisions are concurrency tokens, not a browsable edit history.

The cut map shows detected regions on source time. It is not a waveform or an assembled video timeline. Gold means selected for removal. Retained audio is decoded to 24-bit PCM at the recording's sample rate and channel count; source files and the original transcript/caption document remain unchanged. PCM export preserves retained decoded samples up to 24-bit output precision; it does not recover detail absent from MP3 or other source encodings.

## Detection and synchronization

Defaults: -35 dB, 700 ms minimum pause, 180 ms retained at each edge. Threshold range: -60 to -15 dB. Minimum pause: 300–10,000 ms. Edge padding: 50–1,000 ms. Adjust the threshold for your noise floor. A lower value detects only quieter audio. The detector considers all source channels together, so a silent left channel does not erase narration in the right channel.

FFmpeg silence detection measures amplitude. It does not understand whether a pause is expressive, or identify unnecessary words. Quiet speech, breaths and recording noise affect results. Review suggestions before approving them. Existing Whisper words are protected with 80 ms on either side using the transcript available when analysis starts. If transcription is absent or inaccurate, review is especially important. A new transcription does not silently alter a saved analysis; rerun analysis to use its new word spans.

Only detected padded candidates can be approved; arbitrary audio deletion and manual cut-boundary dragging arrive with the broader timeline. At most 500 suggestions and 10,000 raw quiet intervals are accepted. Increase the minimum pause or split longer recordings if these limits are exceeded. Fragments shorter than 100 ms after padding/word protection are omitted. Keeping every pause is a valid saved edit, including when there are no suggestions.

One source-to-output map stores retained source start/end and cumulative output start as integer microseconds. Rendering converts boundaries to the nearest source audio sample, which gives sample-level cut precision. Small cumulative sub-sample rounding differences can occur between the microsecond map and WAV duration; verification allows sample rounding and up to 100 ms of compressed-container trailing-duration difference. The actual verified WAV duration is shown. No stretching, pitch changes, loudness normalization or time-gap guessing is applied. Joins are hard cuts with retained pause padding, so review for any click or abrupt room-tone change.

Caption exports intersect each cue and word with retained intervals, shift each surviving fragment to output time and drop removed words. Aligned corrections, emphasis and styles survive. A word spanning a cut may be clipped or repeated across fragments and needs review. A custom rewrite without aligned timed words remains text-only on each retained cue fragment, with no invented word highlighting. Original captions are never rewritten by export. Browser font rendering remains an approximation of libass; ASS retains styling, SRT contains text and timing.

## Commands

The existing local Whisper Python environment is also used by the media supervisor. No new API keys or dependencies are needed. After an update, stop both processes before setup/build because Windows locks Prisma's DLL.

```powershell
Set-Location 'C:\Users\aryan\OneDrive\Desktop\CineForge AI'
npm run setup
npm run typecheck
npm run build
npm test
npm run dev
```

In a second terminal:

```powershell
Set-Location 'C:\Users\aryan\OneDrive\Desktop\CineForge AI'
npm run worker
```

Open http://127.0.0.1:3000/studio/editor and select Silence review. For a fresh machine, follow README.md and TRANSCRIPTION.md first, including `npm ci`, Python/model setup and `npm run test:fixtures`.

## API

All mutations accept same-origin JSON and reject cross-origin requests. Narration JSON is streamed with a 64 KB limit. Project/source ownership and saved revisions are checked transactionally.

| Method and path | Behavior |
| --- | --- |
| GET `/api/projects/:id/narration` | Active voiceover, latest completed analysis, saved edit/map, latest eight media jobs, worker readiness and current matching preview |
| POST `/api/projects/:id/narration` | `{ "action": "analyze", "options": { "thresholdDb": -35, "minimumMs": 700, "paddingMs": 180 } }` queues detection; returns 202 |
| PUT `/api/projects/:id/narration` | `{ "revision": 0, "analysisJobId": "...", "selectedIds": ["pause-1"] }` saves server-derived intervals; stale revisions return 409 |
| POST `/api/projects/:id/narration` | `{ "action": "preview", "revision": 1 }` queues an immutable saved-edit snapshot; returns 202 |
| POST `/api/projects/:id/jobs/:jobId/cancel` | Cancels queued/running transcription or media work |
| GET/HEAD `/api/projects/:id/narration/preview?job=...&revision=1` | Streams current verified WAV with byte ranges; add `download=1` for an attachment |
| GET `/api/projects/:id/captions/export?format=srt&revision=2&timeline=edited&editRevision=1` | Exports saved captions remapped through a matching saved edit; `format=ass` includes styles |

Changing saved cut choices invalidates previous preview URLs and requires a fresh preview. Edited subtitle downloads require a matching edit revision. The media worker publishes real source-position progress, processes one task at a time, and uses the same cancellation, fenced commits and three-attempt interruption recovery as transcription. Web requests enqueue work and stay responsive.

The Python media bridge owns FFmpeg through an open Node stdin pipe. Pipe EOF on cancellation or forced Node termination kills and reaps FFmpeg. Audio processing reads fixed PCM chunks and writes kept samples without loading the recording into RAM. FFprobe verifies the finished WAV before publication. Failed/cancelled attempts are removed only inside the validated job directory; interrupted attempts are cleaned on retry. Imported originals are retained.

Lossless preview output is limited to 2 GiB with an additional 256 MiB free-disk reserve. Successful previews from previous jobs remain on disk for now; automatic artifact retention management is a later task. Runtime artifacts live under `storage/projects/<projectId>/media-jobs/<jobId>-<ownerId>/preview.wav`, or the configured MEDIA_ROOT. No media is exposed through public/.

## Exact source paths

```text
src/app/studio/[tool]/page.tsx
src/components/narration-studio.tsx
src/components/caption-preview.tsx
src/lib/narration-model.ts
src/lib/narration-service.ts
src/app/api/projects/[id]/narration/route.ts
src/app/api/projects/[id]/narration/preview/route.ts
src/app/api/projects/[id]/captions/export/route.ts
workers/worker.ts
workers/process-media.ts
workers/run-media.ts
workers/media_bridge.py
prisma/schema.prisma
prisma/migrations/20261101040000_narration_cuts/migration.sql
tests/narration.test.ts
tests/media-supervision.test.ts
tests/integration.test.ts
```

## Verification

Model tests cover padding, known-word protection, rejected settings/IDs, source/output mapping, cue splits, removed words and unaligned rewrites. Integration tests use real FFmpeg stereo audio with leading, internal and trailing pauses, compare every retained PCM sample against the original decode, probe/play the output, check streaming ranges, preserve originals, reject stale/foreign edits, verify remapped subtitles from real Whisper words, and persist edits/previews through server restart. Browser tests exercise keep/remove/save/render/download/reload and edited-caption playback on desktop/mobile. A real-time FFmpeg supervision test checks that closing the ownership pipe reaps the child process.

Screenshots are in ignored `.test-output/narration-cuts-desktop.png`, `narration-cuts-mobile.png`, and `narration-captions-desktop.png`. Tests use isolated SQLite/media folders and never add fixture projects to your studio database.

Primary references: [FFmpeg silencedetect](https://ffmpeg.org/ffmpeg-filters.html#silencedetect), [FFmpeg PCM codecs](https://ffmpeg.org/ffmpeg-codecs.html#PCM), [Python wave writer](https://docs.python.org/3/library/wave.html).
