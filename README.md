# CineForge AI

Your local Windows workspace for personal YouTube production, using your recorded voiceovers and footage.

The complete local editing workflow is implemented: uploads, offline Whisper captions, reviewed silence cuts, automatic footage arrangement, editable video/audio/caption tracks, clip trims/reordering, zoom/pan, fade-through-black transitions, music ducking/fades, rendered preview and verified 1080p MP4 export. No sample projects are seeded. See [docs/VIDEO_EDITOR.md](docs/VIDEO_EDITOR.md) for the workflow, exact source paths, API, limits and verification.

## Run on Windows PowerShell

From the project directory:

```powershell
Set-Location cd "CineForge AI"
npm ci
npm run setup
npm run whisper:setup
npm run dev
```

Open http://127.0.0.1:3000. In a second terminal in the same folder, run npm run worker. Create/open a project, import your voiceover and footage (optional music), open Video Editor and click **Generate Edit**. Review the actual rendered video, adjust clips/captions/music, save and render a fresh preview, then **Export 1080p MP4**. Generation runs transcription as needed and can reuse manual caption/silence edits. Stop each process with Ctrl+C.

This workspace already has the Node/Python dependencies, multilingual base model, and database migrations. On future starts, run npm run dev and npm run worker in separate terminals. On updates, stop both before npm run setup or a production build: Windows locks Prisma's DLL while either is running. The setup commands reproduce a clean installation with Python 3.12 and a one-time model download.

Optional configuration: copy `.env.example` to `.env` **only if you do not already have an .env file**. Defaults work without it. DATABASE_URL, MEDIA_ROOT, MAX_UPLOAD_BYTES, FFMPEG_PATH, and FFPROBE_PATH are supported. Restart after editing settings. Store secrets only in ignored .env files; no API key is required.

## Verify

```powershell
npm run typecheck
npm run build
npm run test:fixtures
npm test
```

Build before `npm test`: the integration suite launches the production server, migrates its own temporary SQLite database, and checks actual API/pages plus project/media persistence across restarts. It never changes your database or imported sources. FFmpeg generates small WAV, MP3, MP4, and MOV fixtures; FFprobe validates actual uploads. The suite covers ranges/downloads, rejected files, size limits (including chunked transfers), interrupted-upload cleanup, source preservation, and cross-origin requests.

Browser checks use your installed Edge or Chrome in headless mode: create a project, upload source media, play/seek a video, remove an item, show a failed upload, search/reopen projects, and verify desktop/mobile layout. Screenshots are saved in ignored `.test-output/`. Set CINEFORGE_TEST_BROWSER for a different Chromium executable. If no supported browser is found, that subtest is explicitly skipped; API/database tests still run. No browser download is required.

Production local mode:

```powershell
npm run setup
npm run build
npm start
```

The server binds to 127.0.0.1. Keep it local; this build does not implement multi-user authentication.

## Main source paths

```text
src/app/page.tsx                      Dashboard (real database counts)
src/app/projects/page.tsx             Project library and search
src/app/projects/new/page.tsx         New project page
src/app/projects/[id]/page.tsx        Project uploads, source playback, clip library
src/app/settings/page.tsx             Live system checks
src/app/studio/[tool]/page.tsx        Video Editor, Caption Studio and silence review
src/components/video-editor.tsx      Timeline, manual trims/reordering, music and export controls
src/components/video-caption-panel.tsx  Integrated caption text/timing edits
src/lib/video-model.ts               Validated frame timeline and automatic footage arrangement
src/lib/video-filters.ts             Motion, colour, transitions and audio ducking compiler
src/lib/video-service.ts             Saved revisions, immutable render snapshots and APIs
src/app/api/projects/[id]/video/     Enqueue/save/status and completed MP4 streaming
src/app/api/projects/route.ts         GET list / POST create
src/app/api/health/route.ts           Database, Node, FFmpeg and FFprobe checks
src/app/api/projects/[id]/assets/     Streaming upload, list, detach, media serving
src/app/layout.tsx                    Sidebar and application shell
src/app/globals.css                   Dark cinematic visual design
src/components/                      Navigation, project form, project cards
src/lib/                             Database, settings, validation, system probes
prisma/schema.prisma                 Projects, assets, jobs, transcripts, captions, narration and video timelines
prisma/migrations/                   Versioned additive SQLite migrations
prisma.config.ts                     Shared Prisma CLI database configuration
scripts/initialize-database.ts        Safe Windows SQLite file initialization
storage/cineforge.db                 Local runtime database (ignored)
storage/projects/                    Imported originals (ignored)
workers/README.md                    Background worker entry guide
workers/worker.ts                    Persistent transcription and media worker
workers/video-generation.ts          Upload-to-preview workflow with reusable checkpoints
workers/video-render.ts              Sequential FFmpeg compiler, preview and 1080p verification
workers/media_bridge.py              FFmpeg analysis, PCM cuts and subprocess supervision
workers/whisper_bridge.py            CPU Whisper subprocess
src/components/transcription-panel.tsx  Timed transcript playback and job controls
docs/TRANSCRIPTION.md                Worker setup, APIs, source paths and verification
tests/projects.test.ts               Validation checks
tests/http.test.ts                   Local origin checks
tests/media.test.ts                  Media validation and byte ranges
tests/integration.test.ts            Real-media HTTP, browser and persistence checks
tests/video-model.test.ts            Arrangement, source/timing validation and footage policies
tests/video-render.test.ts           Actual 1080p pixels, caption burn-in, music ducking and scene detection
tests/video-workflow.test.ts         Complete upload-to-MP4 API/browser and render recovery checks
docs/VIDEO_EDITOR.md                 Full workflow, commands, paths, APIs and practical limits
docs/MEDIA_IMPORT.md                 Upload configuration, APIs, behavior and limits
docs/ARCHITECTURE.md                  Full pipeline and incremental roadmap
```

## APIs available now

`GET /api/projects` returns saved projects newest first. `POST /api/projects` accepts JSON `{ "name": "My video", "fps": 30 }`, validates names (1–100 characters), and supports 24, 25, 30, 50, or 60 FPS. It returns the persisted project with HTTP 201. `GET /api/health` checks the database and installed media tools; tools may report unavailable without making the dashboard unusable.

If SQLite is unavailable, run `npm run setup`. If a media tool is missing, set its executable path in .env and restart. Prisma CLI and app resolve the same default absolute database path, including Windows directories containing spaces.

See [docs/VIDEO_EDITOR.md](docs/VIDEO_EDITOR.md) for the full video workflow, [docs/NARRATION_CUTS.md](docs/NARRATION_CUTS.md) for silence detection, [docs/CAPTION_STUDIO.md](docs/CAPTION_STUDIO.md) for subtitle styling/export, [docs/TRANSCRIPTION.md](docs/TRANSCRIPTION.md) for Whisper setup, [docs/MEDIA_IMPORT.md](docs/MEDIA_IMPORT.md) for uploads, and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for processing details. Scene/pause timing assists arrangement; review semantic relevance and recognition accuracy. Preview is 640 × 360; final export is 1920 × 1080. CPU rendering is sequential and can take time for long videos.
