# Caption Studio

Caption Studio generates cues from real Whisper word timestamps, supports manual text/timing corrections, and exports SRT or styled ASS. Silence review adds cuts and remapped subtitle exports; see NARRATION_CUTS.md. Video Editor now provides footage arrangement, music mixing and burned-in MP4 export, with an integrated caption text/timing panel; see VIDEO_EDITOR.md.

## Use the prepared workspace

The migration and dependencies are already prepared. For future sessions, use two terminals in this directory:

```powershell
Set-Location 'C:\Users\aryan\OneDrive\Desktop\CineForge AI'
npm run dev
```

```powershell
Set-Location 'C:\Users\aryan\OneDrive\Desktop\CineForge AI'
npm run worker
```

1. Open http://127.0.0.1:3000 and open a project.
2. Import a voiceover and complete local transcription.
3. Click Open Caption Studio below the transcript, or choose Caption Studio in the sidebar and select the project.
4. Click Generate captions. No second transcription is run; cues use the stored Whisper result.
5. Select a cue to seek the narration and edit its text or timing. Apply a preset or adjust the font, colours, size, outline, position, animation, and word highlighting.
6. Save changes before downloading SRT or ASS. Changes persist across reloads and server restarts.

The app and worker are restored after verification. Editing/exporting an existing caption track does not need the worker; generating the source transcript does.

## Timing and text editing

Cues initially group up to seven recognized words and target a maximum of 64 characters or three seconds. Sentence endings and pauses longer than 650 ms also split cues. Short end padding is limited by the next cue and the original recording duration. Recognized word timestamps remain unchanged.

Caption text accepts one or two explicit non-empty lines, up to 200 characters. Cue boundaries use seconds in the editor and integer microseconds in saved data. Cues must remain ordered, must not overlap, and must remain within the original voiceover. Timed words must remain inside their cue.

Changing text without changing its whitespace-delimited word count updates word labels while preserving their timestamps. If the word count changes, word highlighting switches off for that cue rather than inventing word alignment. Its cue-level text and timing still work. Timed-word fields retain the earlier words; editing those fields rebuilds the cue text from them. Use cue timing only clears the timed-word association while preserving the edited caption text.

Expand Word timing and emphasis to correct individual labels/times and mark important words. Word times are model estimates, so review the recording. Font and style changes do not change narration or cue times.

Split words divides an aligned cue at its middle word boundary. Merge next combines it with the next cue, retaining existing word timestamps. Splitting is rejected if the selected word boundary overlaps. Add at playhead inserts a manual text-only cue in an available gap. Delete cue removes it from the draft; Discard changes reloads the saved track.

There is no guessed semantic alignment between entirely rewritten text and narration. Manual timing is explicit. Recognition data stays in the immutable Transcript record; caption corrections do not rewrite the original Whisper result.

## Styles and preview

Presets: Clean, Cinema, Punch, and Word focus. Controls include:

- Font family, font size (24–120 pixels on a 1080p canvas), bold, and outline (0–8 pixels).
- Text, highlight, and outline colours using six-digit hex values.
- Horizontal position (10–90%) and vertical position (5–95%), measured from the canvas edges to the caption's centre.
- No animation, a 120 ms fade, or a subtle 94–100% pop.
- No highlighting, current spoken word, marked important words, or both.

Font names refer to fonts installed on the local machine. Arial, Segoe UI, Impact, Georgia, and Nirmala UI are suggested; a custom installed family can be entered. Font-file uploads are not implemented. Ensure a suitable font is installed for the recording's writing system.

The preview is a 1920 × 1080 dark canvas scaled to the available screen width. Its audio player uses the original voiceover as the master clock. Cue selection seeks that player; playback and seeking update the active cue and spoken word. Fade/pop state is calculated from narration time, so seeking does not restart an unrelated CSS animation.

This browser preview is not a rendered video or a preview of arranged footage. Font metrics and wrapping can differ between the browser and FFmpeg/libass. Text positioned near an edge can wrap or leave the frame; review the canvas after changes. The combined video preview and final burn-in are separate rendering work.

## Saves and source changes

Each project has one current CaptionTrack with its source transcript, JSON document, and integer revision. Save requires the revision last read by the browser. If another tab saved meanwhile, HTTP 409 prevents silently overwriting it. Reload saved loads the current database version. Unsaved edits disable downloads and project switching; the browser also warns before a full-page unload. Internal navigation is not a substitute for saving.

Revision numbers are concurrency tokens, not a saved-history browser. Prior caption drafts are not retained as separate versions; download a subtitle file if you need a backup. Original recognition transcripts remain available separately.

Generate captions is idempotent for the same source transcript and preserves saved corrections. If a newer transcript exists for the same voiceover, the editor keeps the saved captions and shows a notice. Replace captions from latest transcript explicitly replaces their cues while retaining style settings. Removing/replacing the voiceover hides its older captions and prevents exporting them as captions for the new recording.

Requests and documents are limited to 8 MiB, 5,000 cues, 50 timed words per cue, and 50,000 timed words total. Larger projects should be split. The cue list pages 25 cues at a time.

## Exports

SRT uses UTF-8 text, sequential numbering, CRLF block separators, and millisecond timestamps. It carries corrected text and timing. Style controls and animations are not part of SRT; display depends on the receiving player. HTML-like text is escaped so it is not interpreted as formatting.

ASS uses a 1920 × 1080 script, installed font family, chosen colours, outline, position, and fade/pop tags. Per-word colour transforms use the original or manually edited word times. Explicit line breaks are retained. Unaligned text-only cues render without per-word highlighting. ASS timestamps have centisecond precision; short cues may be expanded to one centisecond. Source timestamps stay at microsecond precision in the editable document.

ASS text is escaped for libass so user braces and backslash sequences cannot become override commands. Literal brace escapes are a libass extension and may differ in older ASS players. FFmpeg/libass is the target renderer.

Exports always use the saved revision. A stale revision query returns 409, and removed/foreign project sources return 404. Video Editor burns the saved caption document into preview/final MP4 using libass. Downloading ASS alone does not create a video.

## API and source files

```text
GET  /api/projects/<id>/captions
POST /api/projects/<id>/captions    { "revision": 0 }
PUT  /api/projects/<id>/captions    { "revision": 1, "document": <caption-document> }
GET  /api/projects/<id>/captions/export?format=srt&revision=2
GET  /api/projects/<id>/captions/export?format=ass&revision=2
```

POST creates cues from the current transcript or explicitly switches an existing track to a newer transcript. PUT validates the source identity, canvas, style, cue order, word bounds, text, and expected revision before saving transactionally. Mutation requests use the app's local-origin checks. JSON request bodies are byte-limited while reading.

```text
src/app/studio/[tool]/page.tsx             Caption Studio project selection
src/components/caption-studio.tsx         Editor, cue operations, saves, export controls
src/components/caption-preview.tsx        Narration-driven 1080p canvas preview
src/lib/caption-model.ts                  Document types, grouping, validation, text alignment
src/lib/caption-export.ts                 SRT and styled ASS generators
src/lib/caption-service.ts                Saved tracks, revision checks, request limits
src/app/api/projects/[id]/captions/       Read, generate, save, export handlers
prisma/schema.prisma                      CaptionTrack model
prisma/migrations/20261101030000_caption_studio/  Additive migration
tests/captions.test.ts                    Grouping, safe formats, real libass rendering
tests/integration.test.ts                 API, revision/source isolation, restart and browser checks
```

## Verification

Stop the web app and worker before Prisma generation on Windows, then run:

```powershell
npm run setup
npm run typecheck
npm run build
npm test
```

The full suite requires the existing Whisper environment/model and speech fixture; see TRANSCRIPTION.md for clean setup. Caption tests generate actual SRT/ASS, probe SRT packet times, render ASS using FFmpeg/libass, and inspect pixels for text and active-word colour. Browser tests generate captions from actual speech recognition, edit/save/reload them, split/merge, download formats, seek the narration, and check desktop/mobile layout. API tests reject stale revisions and invalid source/timing data and preserve saved captions when a newer transcript arrives.

All test media and databases live under the isolated .test-output tree. Test screenshots include caption-studio-desktop.png, caption-studio-mobile.png, and caption-ass-render.png. No test data is inserted into user projects.

Primary references: [ASS tags](https://aegisub.org/docs/latest/ass_tags/), [FFmpeg subtitles](https://ffmpeg.org/ffmpeg-filters.html#subtitles-1), [SRT format](https://loc.gov/preservation/digital/formats/fdd/fdd000569.shtml), [FFmpeg ASS text escaping](https://ffmpeg.org/doxygen/8.1/ass_8c_source.html).
