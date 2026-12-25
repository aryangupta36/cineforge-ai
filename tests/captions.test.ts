import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { captionRuns, DEFAULT_CAPTION_STYLE, groupCaptions, parseCaptionDocument, textChanged, wordsAligned } from "../src/lib/caption-model";
import { escapeAss, exportAss, exportSrt, srtTime } from "../src/lib/caption-export";
import type { TranscriptData } from "../src/lib/transcription-types";

const source = { sourceAssetId: "voice-id", transcriptId: "transcript-id", durationUs: 5_000_000 };
const transcript: TranscriptData = { version: 1, model: "base", language: "en", languageProbability: 1, durationUs: source.durationUs, text: "Make your story shine. Today.", segments: [{
  text: "Make your story shine. Today.", startUs: 500_000, endUs: 4_500_000,
  words: [
    { text: " Make", startUs: 500_000, endUs: 900_000, probability: 1 },
    { text: " your", startUs: 1_000_000, endUs: 1_250_000, probability: 1 },
    { text: " story", startUs: 1_400_000, endUs: 1_800_000, probability: 1 },
    { text: " shine.", startUs: 2_000_000, endUs: 2_600_000, probability: 1 },
    { text: " Today.", startUs: 4_000_000, endUs: 4_500_000, probability: 1 },
  ],
}] };
const make = () => groupCaptions(transcript, source.sourceAssetId, source.transcriptId);

test("groups words around punctuation and pauses without changing source word timestamps", () => {
  const doc = make();
  assert.equal(doc.cues.length, 2);
  assert.equal(doc.cues[0].startUs, 500_000);
  assert.equal(doc.cues[1].startUs, 4_000_000);
  assert.deepEqual(doc.cues.flatMap(cue => cue.words.map(word => [word.startUs, word.endUs])), transcript.segments.flatMap(segment => segment.words.map(word => [word.startUs, word.endUs])));
  assert.deepEqual(parseCaptionDocument(doc, source), doc);
});

test("validates source ownership, non-overlapping cues, styles, and bounded word timing", () => {
  const altered = (update: (doc: ReturnType<typeof make>) => void) => { const doc = make(); update(doc); return doc; };
  for (const doc of [
    altered(doc => { doc.sourceAssetId = "another-source"; }),
    altered(doc => { doc.cues[1].startUs = doc.cues[0].endUs - 1; }),
    altered(doc => { doc.cues[0].words[0].startUs = 0; }),
    altered(doc => { doc.cues[0].endUs = source.durationUs + 1; }),
    altered(doc => { doc.cues[1].id = doc.cues[0].id; }),
    altered(doc => { doc.style.fontFamily = "Arial,Injected"; }),
    altered(doc => { doc.style.textColor = "red"; }),
    altered(doc => { doc.style.fontSize = 1000; }),
    altered(doc => { doc.cues[0].text = "a\n\nb"; }),
  ]) assert.throws(() => parseCaptionDocument(doc, source));
});

test("retains word highlighting for corrections and line breaks, and disables it for unaligned rewrites", () => {
  const cue = make().cues[0];
  const corrected = textChanged(cue, "Let your\nstory shine.");
  assert.equal(wordsAligned(corrected), true);
  assert.equal(corrected.words[0].startUs, cue.words[0].startUs);
  assert.equal(captionRuns(corrected)[2].prefix, "\n");
  const doc = make(); doc.cues[0] = corrected;
  assert.ok(exportAss(doc).includes("\\N"));
  const rewritten = textChanged(cue, "A different number of words in this caption.");
  assert.equal(wordsAligned(rewritten), false);
  doc.cues[0] = rewritten;
  assert.ok(!exportAss(doc).split("Dialogue:")[1].includes("\\1c"));
});

test("exports Unicode SRT and styled ASS with safe text and accurate timing conversion", () => {
  const doc = make();
  doc.cues[0].text = "मेरी कहानी <b>shine</b>"; doc.cues[0].words = [];
  const srt = exportSrt(doc);
  assert.ok(srt.includes("00:00:00,500 --> 00:00:02,720"));
  assert.ok(srt.includes("मेरी कहानी &lt;b&gt;shine&lt;/b&gt;"));
  assert.equal(srtTime(3_599_999_500), "01:00:00,000");
  const ass = exportAss(doc);
  assert.ok(ass.includes("PlayResX: 1920"));
  assert.ok(ass.includes("\\pos(960,929)"));
  assert.ok(ass.includes("\\fad(120,120)"));
  const escaped = escapeAss("{\\p1}\\N");
  assert.ok(escaped.startsWith("\\{"));
  assert.ok(!escaped.includes("\\N"));
});

test("FFmpeg/libass renders exported captions and timed highlight into real pixels", { timeout: 60_000 }, async () => {
  const root = path.resolve(".test-output");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "caption-render-"));
  const execute = promisify(execFile);
  const doc = make();
  doc.style = { ...DEFAULT_CAPTION_STYLE, animation: "none" };
  try {
    await writeFile(path.join(directory, "captions.ass"), exportAss(doc), "utf8");
    await writeFile(path.join(directory, "captions.srt"), exportSrt(doc), "utf8");
    const probe = await execute(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-show_entries", "packet=pts_time,duration_time", "-of", "json", "captions.srt"], { cwd: directory, windowsHide: true, timeout: 10_000 });
    const packets = JSON.parse(probe.stdout).packets;
    assert.equal(Number(packets[0].pts_time), 0.5);
    assert.equal(Number(packets[0].duration_time), 2.22);
    const frame = async (time: number) => {
      const { stdout } = await execute(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=1920x1080:r=30", "-ss", String(time), "-vf", "ass=captions.ass,scale=320:180", "-frames:v", "1", "-threads", "2", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { cwd: directory, windowsHide: true, timeout: 20_000, encoding: "buffer", maxBuffer: 1024 * 1024 });
      return stdout;
    };
    const before = await frame(0.2);
    const during = await frame(0.7);
    assert.equal(before.length, 320 * 180 * 3);
    assert.equal(before.some(value => value > 30), false, "No cue may appear before its start");
    let white = 0, accent = 0;
    for (let index = 0; index < during.length; index += 3) {
      const [r, g, b] = [during[index], during[index + 1], during[index + 2]];
      if (r > 180 && g > 180 && b > 180) white++;
      if (r > 120 && r - g > 25 && g > 60 && b < 160) accent++;
    }
    assert.ok(white > 20, "Actual caption glyphs must be visible");
    assert.ok(accent > 5, "The current spoken word must render in the accent colour");
    await execute(process.env.FFMPEG_PATH || "ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=1920x1080:r=30", "-ss", "0.7", "-vf", "ass=captions.ass", "-frames:v", "1", "-threads", "2", path.join(root, "caption-ass-render.png")], { cwd: directory, windowsHide: true, timeout: 20_000 });
    assert.ok((await readFile(path.join(root, "caption-ass-render.png"))).length > 1000);
  } finally {
    const relative = path.relative(root, path.resolve(directory));
    assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
    await rm(directory, { recursive: true, force: true });
  }
});
