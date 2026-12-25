# Media import milestone

The project workspace imports one voiceover (MP3/WAV), multiple video clips (MP4/MOV), and one optional music track (MP3/WAV). Source playback is separate from the planned combined video edit. Local Whisper and its background worker are now implemented; see TRANSCRIPTION.md for setup and use.

## Use it

Stop a running dev server with Ctrl+C before Prisma generation on Windows; the server locks Prisma's query-engine DLL.

```powershell
Set-Location 'C:\Users\aryan\OneDrive\Desktop\CineForge AI'
npm run setup
npm run dev
```

Open http://127.0.0.1:3000, create/open a project, and choose files in Your source material. Video selection supports multiple clips. Files upload sequentially in the browser, with genuine transfer progress followed by a separate FFprobe validation stage. Failed items show their actual server error. Cancel remaining stops the current request and queued files; a file already committed just before cancellation may still appear after reconciliation.

Choose an item in Clip library to preview it. The player uses original source media and supports seeking and original-file download. It does not trim, combine, caption, transcode, or render. Some MOV, HEVC, and unusual audio codecs are unsupported by the browser; the source remains imported, with a playback error and original download. Proxy conversion belongs to the worker milestone.

Remove from project detaches an item and frees its voiceover/music slot. It retains the imported copy on disk and does not delete your external recording. Permanent disk cleanup and restore controls are not implemented yet.

## Configuration

Existing .env files are preserved. Defaults work without adding settings:

```dotenv
# Optional; restart the server after changes.
# MEDIA_ROOT="C:/CineForgeMedia"
# MAX_UPLOAD_BYTES="4294967296"
# FFPROBE_PATH="C:/path/to/ffprobe.exe"
```

The default media root is storage/projects under this checkout; each source is stored at <project-id>/originals/<random-uuid>.<extension>. SQLite stores relative paths. Use a non-synced local folder if you want to keep large files out of OneDrive. If you change MEDIA_ROOT after importing, stop the server and move the existing media-root contents to the new folder before restarting, otherwise existing sources will be reported missing. No automatic migration of media folders is performed.

The per-file default limit is 4 GiB, configurable up to 64 GiB. Duration must be finite, positive, and no more than 12 hours. The UI and server both enforce size limits, and the server counts bytes even when no Content-Length is sent. Free-space checks reserve at least 256 MiB before admission, and repeat periodically during transfer. This is a guard against filling the disk, not a filesystem quota. At most two uploads/validations run concurrently in one server process; the UI sends its own batch one file at a time.

Changing or replacing a voiceover/music item requires removing the existing item first. A SQLite unique constraint enforces audio-slot uniqueness even during concurrent requests.

## Storage and validation

1. Validate project, media kind, filename, extension, slot availability, declared size, and free space.
2. Stream the raw request body to a uniquely named .uploading file with backpressure. Large uploads do not use request.formData() or arrayBuffer().
3. Enforce the actual byte limit and client-disconnect/timeout cancellation while writing.
4. Run FFprobe with no shell, local-file protocol/container restrictions, a 30-second timeout, and bounded JSON output. Validate real container, stream type, duration, video dimensions, and FPS.
5. Rename the completed file, save its metadata, and update the project timestamp in one database transaction. A transaction failure removes the new file.
6. Rejected and interrupted transfers remove temporary files. A hard process termination or power loss can leave an orphaned .uploading file or an unreferenced completed copy; startup crash reconciliation is not implemented in this milestone. Such files are never shown as successful assets without a committed database record.

Imported filenames never form disk paths. Serving validates the resolved file remains within the configured media root, including junction/symlink resolution. Metadata responses do not reveal storage paths. Sources are stored outside public/ and are accessed by project ID and asset ID.

FFprobe metadata validation does not decode every frame or guarantee an otherwise damaged file will fully play. Full render/decoding checks belong to the processing milestones.

## API

- GET /api/projects/<id>/assets: active media metadata, ordered by import time.
- POST /api/projects/<id>/assets?kind=VOICEOVER|VIDEO|MUSIC&name=<URL-encoded-filename>: raw file bytes, normally application/octet-stream. Returns HTTP 201 only after successful probe and persistence. This is not a multipart endpoint.
- DELETE /api/projects/<id>/assets/<asset-id>: remove the association while preserving imported media on disk.
- GET or HEAD /api/projects/<id>/assets/<asset-id>/media: original source. GET supports one byte range, suffix ranges, ETags, and If-Range. Unsatisfiable/malformed ranges return HTTP 416. HEAD returns full-file headers without a body.
- Add ?download=1 to the media URL for an original-file download with an encoded Unicode filename.

Examples of failure statuses: 400 invalid metadata, 403 origin/host rejection, 404 missing project/source, 409 occupied audio slot, 413 oversized file, 415 unsupported extension, 422 failed media validation, 429 upload capacity, 503 missing FFprobe or invalid upload-limit configuration, and 507 insufficient free space.

## Implementation files

```text
prisma/schema.prisma                                  Asset model and audio-slot uniqueness
prisma/migrations/20261101010000_media_assets/          Additive SQLite migration
src/lib/media-types.ts                                Serializable metadata and display helpers
src/lib/media-storage.ts                              Storage boundary, limits, disk checks
src/lib/media-probe.ts                                Filename/container/stream validation
src/lib/media-upload.ts                               Streaming import and cleanup
src/lib/media-range.ts                                Range and download headers
src/app/api/projects/[id]/assets/route.ts              List and upload
src/app/api/projects/[id]/assets/[assetId]/route.ts     Remove association
src/app/api/projects/[id]/assets/[assetId]/media/route.ts  Playback/download
src/components/source-material.tsx                    Upload queue, library, source player
src/app/projects/[id]/page.tsx                        Persisted project workspace
tests/media.test.ts                                   Names, traversal, ranges, filenames
tests/integration.test.ts                             Real FFmpeg fixtures, API, browser, restart
```

## Verify

With FFmpeg and FFprobe available in PATH (or configured in the environment):

```powershell
npm run typecheck
npm run build
npm test
```

Tests use their own migrated database, small synthetic test recordings, and temporary media root. They do not import into or delete user projects. Browser tests use installed Edge/Chrome, cover actual file inputs and playable source video, and save desktop/mobile screenshots in .test-output. No footage, voiceover, or music is downloaded.

Upstream documentation: [Next.js route handlers](https://nextjs.org/docs/app/getting-started/route-handlers), [FFprobe](https://ffmpeg.org/ffprobe.html), and [Node.js streams](https://nodejs.org/api/stream.html).
