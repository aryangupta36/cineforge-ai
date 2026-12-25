import assert from "node:assert/strict";
import { test } from "node:test";
import { validateTranscript, type TranscriptData } from "../src/lib/transcription-types";

const valid: TranscriptData = { version: 1, model: "base", language: "en", languageProbability: 1, durationUs: 2_000_000, text: "A test.", segments: [
  { text: "A test.", startUs: 0, endUs: 1_800_000, words: [{ text: "A", startUs: 100_000, endUs: 400_000, probability: 0.9 }, { text: " test.", startUs: 600_000, endUs: 1_800_000, probability: 0.95 }] },
] };

test("keeps original source word timestamps and validates their bounds", () => {
  assert.deepEqual(validateTranscript(valid, 2_000_000), valid);
  const reversed = structuredClone(valid);
  reversed.segments[0].words[1].startUs = 50_000;
  assert.throws(() => validateTranscript(reversed, 2_000_000), /word timing/);
  const beyond = structuredClone(valid);
  beyond.segments[0].words[1].endUs = 2_000_001;
  assert.throws(() => validateTranscript(beyond, 2_000_000), /word timing/);
  assert.throws(() => validateTranscript(valid, 1_000_000), /metadata/);
});

test("accepts a genuine empty transcription and rejects invalid confidence", () => {
  assert.equal(validateTranscript({ ...valid, text: "", segments: [] }, 2_000_000).segments.length, 0);
  const malformed = structuredClone(valid);
  malformed.segments[0].words[0].probability = Number.NaN;
  assert.throws(() => validateTranscript(malformed, 2_000_000), /word timing/);
});
