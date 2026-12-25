import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNarrationEdit, DEFAULT_SILENCE_OPTIONS, remapCaptions, silenceOptions, sourceTimeAt, suggestCuts, type SilenceAnalysis } from "../src/lib/narration-model";
import { DEFAULT_CAPTION_STYLE, type CaptionDocument } from "../src/lib/caption-model";

const durationUs = 6_000_000;
const analysis: SilenceAnalysis = { version: 1, sourceAssetId: "voice", durationUs, transcriptId: null, options: DEFAULT_SILENCE_OPTIONS, detectedCount: 1,
  candidates: [{ id: "pause-1", startUs: 2_000_000, endUs: 4_000_000, silenceStartUs: 1_800_000, silenceEndUs: 4_200_000 }] };

test("silence suggestions preserve padding and protect known word spans", () => {
  const options = silenceOptions(DEFAULT_SILENCE_OPTIONS);
  assert.deepEqual(suggestCuts([{ startUs: 0, endUs: 1_000_000 }, { startUs: 3_000_000, endUs: 6_000_000 }], durationUs, options, [{ startUs: 4_000_000, endUs: 5_000_000 }]).map(({ startUs, endUs }) => ({ startUs, endUs })), [
    { startUs: 180_000, endUs: 820_000 }, { startUs: 3_180_000, endUs: 3_920_000 }, { startUs: 5_080_000, endUs: 5_820_000 },
  ]);
  assert.deepEqual(suggestCuts([{ startUs: 0, endUs: 300_000 }], durationUs, options), []);
  for (const value of [null, { ...options, thresholdDb: -1 }, { ...options, minimumMs: NaN }, { ...options, paddingMs: 0 }]) assert.throws(() => silenceOptions(value));
});

test("cut decisions produce a reversible source/output map and reject foreign or duplicate IDs", () => {
  const edit = buildNarrationEdit(analysis, "analysis", ["pause-1"]);
  assert.equal(edit.outputDurationUs, 4_000_000);
  assert.deepEqual(edit.segments, [{ startUs: 0, endUs: 2_000_000, outputStartUs: 0 }, { startUs: 4_000_000, endUs: 6_000_000, outputStartUs: 2_000_000 }]);
  assert.equal(sourceTimeAt(edit.segments, 1_000_000), 1_000_000);
  assert.equal(sourceTimeAt(edit.segments, 2_000_000), 4_000_000);
  assert.equal(sourceTimeAt(edit.segments, 3_000_000), 5_000_000);
  assert.equal(sourceTimeAt(edit.segments, 4_000_000), 6_000_000);
  assert.equal(buildNarrationEdit(analysis, "analysis", []).outputDurationUs, durationUs);
  for (const selected of [["foreign"], ["pause-1", "pause-1"], "pause-1", [1]]) assert.throws(() => buildNarrationEdit(analysis, "analysis", selected));
});

test("caption remapping splits at cuts, drops removed words, and never invents rewrite alignment", () => {
  const source: CaptionDocument = { version: 1, width: 1920, height: 1080, sourceAssetId: "voice", transcriptId: "transcript", durationUs, style: DEFAULT_CAPTION_STYLE,
    cues: [{ id: "cue", startUs: 1_000_000, endUs: 5_000_000, text: "Before removed after", words: [
      { text: "Before", startUs: 1_000_000, endUs: 1_500_000, important: true },
      { text: "removed", startUs: 2_500_000, endUs: 3_000_000, important: false },
      { text: "after", startUs: 4_000_000, endUs: 4_500_000, important: false },
    ] }] };
  const before = JSON.stringify(source), edit = buildNarrationEdit(analysis, "analysis", ["pause-1"]);
  const mapped = remapCaptions(source, edit);
  assert.equal(mapped.durationUs, 4_000_000);
  assert.deepEqual(mapped.cues.map(cue => [cue.text, cue.startUs, cue.endUs]), [["Before", 1_000_000, 2_000_000], ["after", 2_000_000, 3_000_000]]);
  assert.equal(mapped.cues[1].words[0].startUs, 2_000_000);
  assert.equal(mapped.cues[0].words[0].important, true);
  assert.equal(JSON.stringify(source), before, "Original captions must stay unchanged");
  source.cues[0].text = "A complete custom rewrite";
  const rewrite = remapCaptions(source, edit);
  assert.equal(rewrite.cues[0].text, "A complete custom rewrite");
  assert.deepEqual(rewrite.cues[0].words, []);
  assert.throws(() => remapCaptions(source, { ...edit, sourceAssetId: "different" }));
});
