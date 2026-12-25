import assert from "node:assert/strict";
import { test } from "node:test";
import type { MediaAsset } from "../src/lib/media-types";
import { arrangeFootage, DEFAULT_GENERATE_OPTIONS, identityNarration, parseVideoDocument, targetFrames, usedShots, type VideoDocument } from "../src/lib/video-model";
const asset = (id: string, durationSeconds: number, kind: MediaAsset["kind"] = "VIDEO"): MediaAsset => ({ id, projectId: "project", kind, originalName: `${id}.mp4`, mimeType: "video/mp4", durationSeconds, sizeBytes: "100", width: 320, height: 180, fps: 24, videoCodec: "h264", audioCodec: null, sampleRate: null, channels: null, createdAt: new Date(0).toISOString() });
const assets = [asset("a", 2), asset("b", 3), asset("music", 5, "MUSIC")];
const narration = identityNarration("voice", 11_010_000);
const make = (): VideoDocument => ({ version: 1, sourceAssetId: "voice", fps: 30, narrationRevision: null, narration, clips: arrangeFootage(assets, narration, 30, DEFAULT_GENERATE_OPTIONS), music: { assetId: "music", volumeDb: -18, ducking: true, fadeInMs: 1000, fadeOutMs: 1500 }, burnCaptions: true, transitionMs: 400, grade: "natural" });

test("automatic footage arrangement covers narration exactly and makes shortages explicit", () => {
  const document = make();
  assert.equal(document.clips.reduce((sum, clip) => sum + clip.frames, 0), targetFrames(document));
  assert.ok(document.clips.length > 2, "Repeat policy must explicitly reuse footage");
  assert.equal(usedShots(document).reduce((sum, clip) => sum + clip.frames, 0), 331);
  assert.throws(() => arrangeFootage(assets, narration, 30, { ...DEFAULT_GENERATE_OPTIONS, shortage: "error" }), /shorter than narration/);
  const frozen = arrangeFootage(assets, narration, 30, { ...DEFAULT_GENERATE_OPTIONS, shortage: "freeze" });
  assert.equal(frozen.length, 2);
  assert.ok(frozen[1].frames / 30 > (frozen[1].outUs - frozen[1].inUs) / 1_000_000);
  assert.throws(() => arrangeFootage([], narration, 30, DEFAULT_GENERATE_OPTIONS));
});

test("scene boundaries and nearby narration pauses guide cuts without shortening audio", () => {
  const clips = arrangeFootage([asset("a", 20)], identityNarration("voice", 8_000_000), 30, DEFAULT_GENERATE_OPTIONS, { a: [2_000_000, 6_000_000] }, [5_500_000]);
  assert.equal(clips[0].outUs, 2_000_000);
  assert.equal(clips[1].outUs, 5_500_000);
  assert.equal(clips.reduce((sum, clip) => sum + clip.frames, 0), 240);
});

test("manual edits validate source ownership, trims, frame counts and immutable narration", () => {
  const saved = make();
  assert.deepEqual(parseVideoDocument(saved, saved, assets), saved);
  for (const mutate of [
    (d: VideoDocument) => { d.clips[0].assetId = "foreign"; },
    (d: VideoDocument) => { d.clips[0].outUs = 9_000_000; },
    (d: VideoDocument) => { d.clips[0].frames = 0; },
    (d: VideoDocument) => { d.narration.segments[0].endUs = 1; },
    (d: VideoDocument) => { d.clips[1].id = d.clips[0].id; },
    (d: VideoDocument) => { d.fps = 29; },
    (d: VideoDocument) => { d.music.volumeDb = 10; },
  ]) { const changed = structuredClone(saved); mutate(changed); assert.throws(() => parseVideoDocument(changed, saved, assets)); }
  const short = { ...saved, clips: saved.clips.slice(0, 1) };
  assert.throws(() => usedShots(short), /short/);
  const extra = { ...saved, clips: [...saved.clips, { ...saved.clips[0], id: "extra" }] };
  assert.equal(usedShots(extra).reduce((sum, clip) => sum + clip.frames, 0), targetFrames(saved));
});
