import assert from "node:assert/strict";
import { test } from "node:test";
import { byteRange, downloadDisposition } from "../src/lib/media-range";
import { uploadDescription } from "../src/lib/media-probe";
import { MediaError, storagePath } from "../src/lib/media-storage";

test("media descriptions accept the supported file types and reject unsafe names", () => {
  assert.equal(uploadDescription("VIDEO", "मेरा वीडियो.MOV").mimeType, "video/quicktime");
  assert.equal(uploadDescription("VOICEOVER", "recording.WAV").extension, ".wav");
  for (const [kind, name] of [["VIDEO", "../outside.mp4"], ["VIDEO", "C:\\outside.mp4"], ["VIDEO", "bad\nname.mp4"], ["VIDEO", "clip.exe"], ["VOICEOVER", "clip.mp4"], ["UNKNOWN", "clip.mp4"]]) {
    assert.throws(() => uploadDescription(kind, name), MediaError);
  }
  assert.throws(() => storagePath("../outside.mp4"), MediaError);
});

test("byte ranges support seek, suffix, clamping, and reject invalid requests", () => {
  assert.deepEqual(byteRange("bytes=0-15", 100), { start: 0, end: 15 });
  assert.deepEqual(byteRange("bytes=50-", 100), { start: 50, end: 99 });
  assert.deepEqual(byteRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(byteRange("bytes=-500", 100), { start: 0, end: 99 });
  assert.deepEqual(byteRange("bytes=90-999", 100), { start: 90, end: 99 });
  for (const header of ["bytes=", "bytes=-", "bytes=-0", "bytes=100-", "bytes=50-40", "bytes=0-1,5-8", "bytes=999999999999999999999-", "items=0-1"]) {
    assert.throws(() => byteRange(header, 100), MediaError);
  }
});

test("download names retain Unicode without allowing header injection", () => {
  const header = downloadDisposition('मेरी "recording".wav');
  assert.ok(header.includes("filename*=UTF-8''"));
  assert.ok(header.includes("%E0%A4"));
  assert.ok(!downloadDisposition("bad\r\nname.wav").includes("\n"));
});
