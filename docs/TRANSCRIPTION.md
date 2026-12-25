# Local Whisper transcription

The separate Node.js worker provides a persistent SQLite queue, local CPU speech recognition, original-source word timestamps, transcript playback and JSON download. Caption Studio and Silence review add editable/remapped subtitles. Generate Edit now runs recognition automatically when needed and continues through footage arrangement to a rendered video preview; see VIDEO_EDITOR.md for editing and final MP4 export.

## Run the prepared workspace

Start the web app in one PowerShell terminal:

```powershell
Set-Location 'C:\Users\aryan\OneDrive\Desktop\CineForge AI'
npm run dev
```

Start the worker in another terminal in the same directory:

```powershell
npm run worker
```

Open http://127.0.0.1:3000, open a project, and import your voiceover. In Voiceover transcription, select the recording language or automatic detection, then click Transcribe voiceover. You can close the page while the worker processes the job. Reopening the project restores its real status/result.

The current workspace already has a Python virtual environment, the CPU dependencies, the multilingual base model, and the database migration. The web app and worker are started after milestone verification; no configuration edit or API key is required to try transcription now.

Click a transcript word to seek the narration player to that timestamp. Playback highlights the current word. Download JSON includes the full transcript, source timestamps in integer microseconds, segment boundaries, word confidence, model, language, and detected-language probability. The browser preview displays up to 1,000 words; JSON retains the full result.

Whisper timings and confidence are model estimates and need review. Automatic detection chooses a primary language; mixed-language recordings may need a manual language choice and corrections. This milestone does not claim verified recognition accuracy for every supported language. The real speech integration fixture is English.

## Clean installation

Requires Node.js 24, Python 3.12, FFmpeg and FFprobe. Stop both web app and worker before regenerating Prisma on Windows, since running processes hold its DLL.

```powershell
npm ci
npm run setup
npm run whisper:setup
```

whisper:setup creates .venv if needed, installs workers/requirements.txt using the pinned requirements-lock.txt, downloads the configured model to storage/models, and verifies CPU model loading. It needs internet access once for Python packages and public model files. No recording is uploaded. Subsequent jobs use local_files_only and HF_HUB_OFFLINE; they do not download a model during processing.

The dependency lock pins PyAV 18.1.0: PyAV 19 removed metadata_errors, which faster-whisper 1.2.1 uses. The actual decoder and inference are tested with speech, not only package imports.

Default model: multilingual base, CPU int8, four threads, one processing job at a time. Optional .env settings:

```dotenv
# WHISPER_MODEL="base"
# WHISPER_THREADS="4"
# WHISPER_MODELS_DIR="C:/CineForgeModels"
# WHISPER_PYTHON="C:/path/to/.venv/Scripts/python.exe"
```

Supported model choices are tiny, base, and small. Threads can be 1–8. Python must be an executable file path, not a shell command. Existing .env files are preserved.

To prepare a different model:

```powershell
npm run whisper:setup -- --model small
```

Then set WHISPER_MODEL to small in .env and restart the web app and worker. Preparing a model alone does not change the configured model. If WHISPER_PYTHON points to a custom environment, setup installs the pinned packages into that environment.

## Jobs and recovery

- QUEUED: persisted immediately. An offline worker leaves the job queued; the UI reports that it is waiting.
- RUNNING: claimed transactionally by the worker. Loading and language detection show stage text; percentage updates come from processed source positions, with 100% only after a validated result commits.
- COMPLETED: transcript has been validated and saved atomically with job completion. A silent recording completes with zero words and a No speech detected message.
- FAILED: actual Python, source-file, result-validation, storage, or timeout error is retained. Use Transcribe again after correcting the issue. An earlier successful transcript stays available for the same source.
- CANCELLED: a queued job is cancelled immediately; a running job requests cancellation, then the worker kills its owned Python child and waits for it to exit. Removing a voiceover cancels its active jobs. Old-source transcripts are never attached to a replacement voiceover.

A unique active key permits one active transcription per project. A database lease permits one worker per database, even when two worker processes are launched. The worker updates its heartbeat every second; its lease expires after 15 seconds. Results can commit only while the worker still owns the lease and the job/source remain active.

Graceful worker shutdown requeues interrupted work. After a crash/forced stop, let the 15-second lease expire before launching a replacement; starting earlier reports that another worker is active. The replacement recovers interrupted jobs. Recovery is limited to three attempts, then records a failure for manual review. The Python subprocess watches its parent process handle on Windows and exits if the Node worker dies, preventing orphan inference continuing into a recovered attempt.

The worker uses SQLite WAL and configures a busy timeout; transactions remain short and never contain inference. CPU inference happens in Python, outside both database transactions and Next.js handlers. Existing data is migrated additively.

## Files and limits

Python environment: .venv (ignored). Model cache: storage/models (ignored). Queue and transcript records: the configured SQLite database. Per-attempt JSON artifacts: MEDIA_ROOT/<project-id>/transcripts/<job-id>-<worker-id>.json. Temporary artifacts use .partial.json and become final only when fully written.

SQLite stores the authoritative transcript payload. Each transcript belongs to its captured asset ID and job ID. Word times reference the original uploaded voiceover and remain unchanged. Milestone 5 applies a separate shared timing map to approved narration cuts and edited-caption previews/exports.

Result JSON is limited to 32 MiB. Each inference attempt has a six-hour safety timeout. Input upload duration/size constraints still apply. Model decoding can use substantial memory for long recordings; split exceptionally long narration into separate projects. The UI does not show a fabricated ETA or simulated progress.

Cancellation/failure removes that attempt's uncommitted JSON files. A forced process death or power loss can leave orphan per-attempt artifacts. Recovery uses a unique attempt owner in filenames and never mistakes those artifacts for a committed transcript. Automatic orphan-file cleanup is not implemented yet.

For SQLite WAL backups, stop both processes before copying the database and its associated media, or use an SQLite-consistent backup method. Avoid syncing an active queue database through OneDrive; DATABASE_URL and MEDIA_ROOT can point to non-synced local locations.

## API and source paths

```text
GET  /api/worker
GET  /api/projects/<id>/transcription
POST /api/projects/<id>/transcription                  JSON: { "language": "auto" }
GET  /api/projects/<id>/transcription/<transcript-id>  Full JSON download
GET  /api/projects/<id>/jobs/<job-id>
POST /api/projects/<id>/jobs/<job-id>/cancel
```

POST returns HTTP 202 after enqueuing, not after running inference. Unsupported languages return 400, duplicates 409, missing prepared models 503. Mutation routes enforce the existing local-origin checks. Polling can send knownTranscriptId to avoid repeatedly downloading an unchanged transcript. Removed sources and foreign-project IDs cannot expose a current transcript.

```text
workers/worker.ts                       Persistent queue consumer, lease, cancellation, recovery
workers/run-python.ts                   Owned Python subprocess and JSON event protocol
workers/whisper_bridge.py               Offline Whisper, word timestamps, atomic JSON output
workers/requirements*.txt               Tested Python dependency pins
scripts/setup-whisper.ts                Reproducible environment/model preparation
scripts/download-speech-fixture.ts      Checksum-verified speech fixture setup
src/lib/whisper-config.ts               Model, interpreter, threads and worker readiness
src/lib/transcription-service.ts        Enqueue, status, preview and cancel operations
src/lib/transcription-types.ts          API types and timestamp validation
src/components/transcription-panel.tsx  Job status, transcript words and audio playback
prisma/schema.prisma                    Job, Transcript and WorkerState models
prisma/migrations/20261101020000_transcription_jobs/   Additive migration
tests/transcription.test.ts             Transcript validation
tests/integration.test.ts               Real speech + worker + browser integration
```

## Verify

Prepare the model and test recording once, then build and test:

```powershell
npm run whisper:setup
npm run test:fixtures
npm run typecheck
npm run build
npm test
```

The speech fixture is the upstream Whisper tests/jfk.flac recording, downloaded into ignored .test-output and verified against a pinned SHA-256. It is never imported into the user's database. No AI voice is generated. Tests use a separate migrated database and media folder, plus an actual separate Node worker and real CPU inference.

The suite covers queued persistence, cancellation, decoded speech with plausible word timestamps, JSON download, single-worker enforcement, crash/lease recovery, missing-source errors, genuine silence, browser transcription/word seeking, and all prior media checks. Browser checks use installed Edge/Chrome and are explicitly skipped if neither is found. Real inference tests require the prepared Python/model/fixture; missing prerequisites cause failure rather than silently substituting fake output.

Primary references: [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [upstream speech test](https://github.com/openai/whisper/blob/main/tests/test_transcribe.py), [PyAV release change](https://github.com/PyAV-Org/PyAV/releases/tag/v19.0.0), [SQLite WAL](https://www.sqlite.org/wal.html).
