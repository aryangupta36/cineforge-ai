import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { DEFAULT_CAPTION_STYLE, type CaptionDocument } from "../src/lib/caption-model";
import { identityNarration, type RenderSnapshot } from "../src/lib/video-model";
import { mediaStep, renderVideoSnapshot } from "../workers/video-render";

test("real FFmpeg renders motion, transitions, captions, ducked music and verified 1080p MP4", { timeout: 180_000 }, async () => {
  const root = path.resolve(".test-output"); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "video-render-"));
  const previousRoot = process.env.MEDIA_ROOT; process.env.MEDIA_ROOT = directory;
  const execute = promisify(execFile), ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const options = { windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 ** 2 };
  const signal = new AbortController().signal;
  try {
    await mkdir(path.join(directory, "sources")); await mkdir(path.join(directory, "render"));
    for (const [name, color] of [["red", "red"], ["blue", "blue"]]) await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=320x180:r=24:d=2`, "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2", path.join(directory, "sources", `${name}.mp4`)], options);
    await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=if(lt(t\\,2)\\,0.3*sin(2*PI*440*t)\\,0):s=16000:d=4", "-c:a", "pcm_s16le", path.join(directory, "sources", "voice.wav")], options);
    await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=16000:duration=1", "-c:a", "pcm_s16le", path.join(directory, "sources", "music.wav")], options);
    const captions: CaptionDocument = { version: 1, width: 1920, height: 1080, sourceAssetId: "voice", transcriptId: "fixture", durationUs: 4_000_000, style: { ...DEFAULT_CAPTION_STYLE, fontSize: 80 }, cues: [{ id: "cue", text: "My edit.", startUs: 400_000, endUs: 1_400_000, words: [{ text: "My", startUs: 400_000, endUs: 800_000, important: false }, { text: "edit.", startUs: 800_000, endUs: 1_400_000, important: false }] }] };
    const snapshot: RenderSnapshot = { version: 1, timelineRevision: 1, captionRevision: 1, fingerprint: "render-test", captions,
      document: { version: 1, sourceAssetId: "voice", narrationRevision: null, narration: identityNarration("voice", 4_000_000), fps: 24, clips: [
        { id: "red", assetId: "red", inUs: 0, outUs: 2_000_000, frames: 48, motion: "zoom-in", transition: "cut" },
        { id: "blue", assetId: "blue", inUs: 0, outUs: 2_000_000, frames: 48, motion: "pan-right", transition: "fadeblack" },
      ], music: { assetId: "music", volumeDb: 0, ducking: true, fadeInMs: 200, fadeOutMs: 200 }, burnCaptions: true, transitionMs: 400, grade: "cinematic" },
      sources: [
        { id: "voice", kind: "VOICEOVER", relativePath: "sources/voice.wav", durationUs: 4_000_000, sampleRate: 16000, channels: 1 },
        { id: "music", kind: "MUSIC", relativePath: "sources/music.wav", durationUs: 1_000_000, sampleRate: 16000, channels: 1 },
        ...["red", "blue"].map(id => ({ id, kind: "VIDEO", relativePath: `sources/${id}.mp4`, durationUs: 2_000_000, sampleRate: null, channels: null })),
      ],
    };
    const stages: string[] = [];
    const artifact = await renderVideoSnapshot(snapshot, "render", "export", signal, event => { if (event.type === "stage") stages.push(String(event.stage)); });
    assert.equal(artifact.width, 1920); assert.equal(artifact.height, 1080); assert.equal(artifact.fps, 24);
    assert.ok(Math.abs(artifact.durationUs - 4_000_000) <= 100_000);
    assert.ok(stages.some(stage => stage.includes("shot 2")));
    const output = path.join(directory, artifact.relativePath);
    const mp4 = await readFile(output);
    assert.ok(mp4.indexOf(Buffer.from("moov")) < mp4.indexOf(Buffer.from("mdat")), "MP4 must support progressive playback");
    await execute(ffmpeg, ["-v", "error", "-i", output, "-f", "null", "-"], options);
    const frame = async (time: string) => (await execute(ffmpeg, ["-v", "error", "-ss", time, "-i", output, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { ...options, encoding: "buffer" as const })).stdout;
    const before = await frame("0.1"), during = await frame("0.65"), second = await frame("2.5"), join = await frame("2.0");
    const pixel = (data: Buffer, x: number, y: number) => [...data.subarray((y * 1920 + x) * 3, (y * 1920 + x) * 3 + 3)];
    assert.ok(pixel(before, 500, 500)[0] > 180 && pixel(second, 500, 500)[2] > 180, "Footage order must survive rendering");
    assert.ok(Math.max(...pixel(join, 500, 500)) < 35, "Fade-through-black must actually appear at the join");
    let captionPixels = 0;
    for (let y = 850; y < 1020; y++) for (let x = 500; x < 1400; x++) { const offset = (y * 1920 + x) * 3; if (during[offset] > 150 && during[offset + 1] > 100 && during[offset + 2] > 80 && before[offset + 1] < 50) captionPixels++; }
    assert.ok(captionPixels > 100, "Timed captions must be burned into actual frames");
    await execute(ffmpeg, ["-y", "-v", "error", "-ss", "0.65", "-i", output, "-frames:v", "1", path.join(root, "finished-video-frame.png")], options);
    const pcm = (await execute(ffmpeg, ["-v", "error", "-i", output, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"], { ...options, encoding: "buffer" as const })).stdout;
    const amplitude = (start: number, end: number, frequency: number) => {
      let real = 0, imag = 0; const first = Math.round(start * 16000), last = Math.round(end * 16000);
      for (let index = first; index < last; index++) { const sample = pcm.readFloatLE(index * 4), angle = 2 * Math.PI * frequency * index / 16000; real += sample * Math.cos(angle); imag += sample * Math.sin(angle); }
      return Math.hypot(real, imag) / (last - first) * 2;
    };
    const underVoice = amplitude(.8, 1.6, 880), inPause = amplitude(3.1, 3.6, 880);
    assert.ok(inPause > .03, "Music must be audible in the pause");
    assert.ok(underVoice < inPause * .65, `Ducking did not lower music: ${underVoice} vs ${inPause}`);
    assert.ok(amplitude(.8, 1.6, 440) > .2, "Narration must retain its original level");
    assert.ok(amplitude(.01, .05, 880) < inPause * .7, "Music must fade in");

    await mkdir(path.join(directory, "scenes"));
    await execute(ffmpeg, ["-v", "error", "-i", path.join(directory, "sources/red.mp4"), "-i", path.join(directory, "sources/blue.mp4"), "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2", path.join(directory, "sources/scenes.mp4")], options);
    const sceneResult = await mediaStep("scenes", { action: "scenes", input: path.join(directory, "sources/scenes.mp4") }, signal, () => {});
    assert.ok((sceneResult.points as number[]).some(point => Math.abs(point - 2_000_000) <= 500_000), "Real scene change was not detected");
  } finally {
    if (previousRoot === undefined) delete process.env.MEDIA_ROOT; else process.env.MEDIA_ROOT = previousRoot;
    const relative = path.relative(root, directory); assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
    await rm(directory, { recursive: true, force: true });
  }
});
