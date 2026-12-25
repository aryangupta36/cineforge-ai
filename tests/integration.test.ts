import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { existsSync, mkdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { promisify } from "node:util";
import type { MediaAsset } from "../src/lib/media-types";
import { request as httpRequest } from "node:http";
import type { JobView, TranscriptionView } from "../src/lib/transcription-types";
import { CAPTION_PRESETS, textChanged, type CaptionView } from "../src/lib/caption-model";
import { DEFAULT_SILENCE_OPTIONS, remapCaptions, type NarrationView } from "../src/lib/narration-model";
import { exportSrt } from "../src/lib/caption-export";

// Tests run against a production Next server and their own migrated SQLite database.
// No test reads, deletes, or changes your studio database.
test("local studio API, media, Whisper worker, browser workflow, and restart persistence", { timeout: 300_000 }, async t => {
  const baseDirectory = path.resolve(".test-output");
  mkdirSync(baseDirectory, { recursive: true });
  const directory = await mkdtemp(path.join(baseDirectory, "studio-"));
  const env = {
    ...process.env,
    DATABASE_URL: `file:${path.join(directory, "test.db").replaceAll("\\", "/")}`,
    NEXT_TELEMETRY_DISABLED: "1",
    MEDIA_ROOT: path.join(directory, "media"),
    MAX_UPLOAD_BYTES: String(1024 * 1024),
    WHISPER_MODEL: "base",
    WHISPER_MODELS_DIR: path.resolve("storage/models"),
    WHISPER_PYTHON: path.resolve(".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"),
    WHISPER_THREADS: "4",
  };
  let server: ChildProcess | undefined;
  let worker: ChildProcess | undefined;
  let workerLogs = "";
  let logs = "";
  let base = "";
  const videoFile = path.join(directory, "clip.mp4");
  const movFile = path.join(directory, "clip.mov");
  const voiceFile = path.join(directory, "voice.wav");
  const musicFile = path.join(directory, "music.mp3");
  const silenceFile = path.join(directory, "silence.wav");
  const pausedFile = path.join(directory, "paused.wav");

  async function stopWorker() {
    if (worker && worker.exitCode === null) {
      const exited = once(worker, "exit");
      worker.kill();
      await exited;
    }
    worker = undefined;
  }

  async function startWorker() {
    worker = spawn(process.execPath, ["--import", "tsx", path.resolve("workers/worker.ts")], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    worker.stdout?.on("data", data => { workerLogs = (workerLogs + data.toString()).slice(-8000); });
    worker.stderr?.on("data", data => { workerLogs = (workerLogs + data.toString()).slice(-8000); });
    let failed: Error | undefined;
    worker.on("error", error => { failed = error; });
    for (let attempt = 0; attempt < 150; attempt++) {
      if (failed) throw failed;
      if (worker.exitCode !== null) throw new Error(`Worker exited: ${workerLogs}`);
      const response = await fetch(`${base}/api/worker`);
      if (response.ok && (await response.json()).online) return;
      await delay(200);
    }
    throw new Error(`Worker did not become ready: ${workerLogs}`);
  }

  async function waitJob(project: string, jobId: string, states: string[], timeout = 90_000) {
    const deadline = Date.now() + timeout;
    let latest: JobView | undefined;
    while (Date.now() < deadline) {
      const response = await fetch(`${base}/api/projects/${project}/jobs/${jobId}`);
      assert.equal(response.status, 200);
      latest = await response.json() as JobView;
      if (states.includes(latest.status)) return latest;
      await delay(150);
    }
    throw new Error(`Job did not reach ${states.join("/")}: ${JSON.stringify(latest)}\n${workerLogs}`);
  }

  async function stop() {
    if (server && server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    server = undefined;
  }

  async function start() {
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const address = socket.address() as net.AddressInfo;
    const port = address.port;
    await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    base = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: process.cwd(), env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    server.stdout?.on("data", data => { logs = (logs + data.toString()).slice(-8000); });
    server.stderr?.on("data", data => { logs = (logs + data.toString()).slice(-8000); });
    let spawnFailure: Error | undefined;
    server.on("error", error => { spawnFailure = error; });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (spawnFailure) throw spawnFailure;
      if (server.exitCode !== null) throw new Error(`Server exited unexpectedly: ${logs}`);
      try {
        const response = await fetch(`${base}/api/projects`);
        if (response.ok) return;
      } catch { /* Wait for Next to listen. */ }
      await delay(200);
    }
    throw new Error(`Server did not become ready: ${logs}`);
  }

  async function create(body: unknown, headers: Record<string, string> = {}) {
    return fetch(`${base}/api/projects`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  }

  try {
    const initialize = spawn(process.execPath, ["--import", "tsx", "scripts/initialize-database.ts"], { env, windowsHide: true, stdio: "pipe" });
    let initializationLog = "";
    initialize.stderr.on("data", data => { initializationLog += data.toString(); });
    const [initializationCode] = await once(initialize, "exit");
    assert.equal(initializationCode, 0, initializationLog);
    const migration = spawn(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env, windowsHide: true, stdio: "pipe" });
    let migrationLog = "";
    migration.stdout.on("data", data => { migrationLog += data.toString(); });
    migration.stderr.on("data", data => { migrationLog += data.toString(); });
    const [exitCode] = await once(migration, "exit");
    assert.equal(exitCode, 0, migrationLog);
    const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
    const execute = promisify(execFile);
    const options = { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 };
    await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "2", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", videoFile], options);
    await execute(ffmpeg, ["-v", "error", "-i", videoFile, "-c", "copy", movFile], options);
    assert.ok(existsSync(".test-output/fixtures/jfk.flac"), "Run npm run test:fixtures before testing real speech.");
    await execute(ffmpeg, ["-v", "error", "-i", path.resolve(".test-output/fixtures/jfk.flac"), "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", voiceFile], options);
    await execute(ffmpeg, ["-v", "error", "-i", voiceFile, "-c:a", "libmp3lame", musicFile], options);
    await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "2", "-c:a", "pcm_s16le", silenceFile], options);
    await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0|if(between(t\\,0.8\\,1.8)+between(t\\,3.2\\,4.2)\\,0.2*sin(2*PI*440*t)\\,0):s=16000:d=5", "-c:a", "pcm_s16le", pausedFile], options);
    await start();

    await t.test("starts with an empty database and honest dashboard", async () => {
      assert.deepEqual(await (await fetch(`${base}/api/projects`)).json(), []);
      const response = await fetch(base);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.ok(html.includes("Every great video starts here."));
      assert.ok(html.includes("YOUR LOCAL WORKFLOW"));
    });

    await t.test("rejects invalid input without saving it", async () => {
      for (const body of [{ name: "" }, { name: "x".repeat(101) }, { name: "Film", fps: 120 }, null]) {
        assert.equal((await create(body)).status, 400);
      }
      const malformed = await fetch(`${base}/api/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
      assert.equal(malformed.status, 400);
      const incorrectType = await fetch(`${base}/api/projects`, { method: "POST", body: "name=Film" });
      assert.equal(incorrectType.status, 415);
      assert.deepEqual(await (await fetch(`${base}/api/projects`)).json(), []);
    });

    await t.test("rejects cross-origin writes", async () => {
      assert.equal((await create({ name: "Unauthorized" }, { Origin: "https://another.example" })).status, 403);
      assert.equal((await create({ name: "Unauthorized" }, { "Sec-Fetch-Site": "cross-site" })).status, 403);
    });

    let id = "";
    let savedVideo: MediaAsset | undefined;
    let savedVoice: MediaAsset | undefined;
    const upload = (kind: string, name: string, body: Buffer, target = id) => fetch(`${base}/api/projects/${target}/assets?${new URLSearchParams({ kind, name })}`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream", Origin: base }, body: new Uint8Array(body),
    });
    const transcribe = (language = "en") => fetch(`${base}/api/projects/${id}/transcription`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ language }) });
    const captionWrite = (method: "POST" | "PUT", body: unknown, extraHeaders: Record<string, string> = {}) => fetch(`${base}/api/projects/${id}/captions`, { method, headers: { "Content-Type": "application/json", Origin: base, ...extraHeaders }, body: JSON.stringify(body) });
    const narrationWrite = (target: string, method: "POST" | "PUT", body: unknown, extraHeaders: Record<string, string> = {}) => fetch(`${base}/api/projects/${target}/narration`, { method, headers: { "Content-Type": "application/json", Origin: base, ...extraHeaders }, body: JSON.stringify(body) });
    let pauseProject = "";
    await t.test("creates a real project and displays saved settings", async () => {
      const response = await create({ name: "  My mountain story  ", fps: 24 }, { Origin: base });
      assert.equal(response.status, 201);
      const project = await response.json();
      id = project.id;
      assert.equal(project.name, "My mountain story");
      assert.equal(project.fps, 24);
      assert.equal(project.width, 1920);
      assert.equal(project.height, 1080);
      assert.ok(project.createdAt);
      const page = await fetch(`${base}/projects/${id}`);
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.ok(html.includes("My mountain story"));
      assert.ok(html.includes("Your project is saved."));
      assert.ok(html.includes("export your finished video in 1080p"));
      assert.ok((await (await fetch(base)).text()).includes("My mountain story"));
    });

    await t.test("searches actual project names", async () => {
      assert.ok((await (await fetch(`${base}/projects?q=mountain`)).text()).includes("My mountain story"));
      assert.ok((await (await fetch(`${base}/projects?q=doesnotexist`)).text()).includes("No matching projects"));
    });

    await t.test("serves navigation pages, system health, and 404s", async () => {
      for (const route of ["/projects/new", "/settings", "/studio/captions", "/studio/editor"]) {
        assert.equal((await fetch(`${base}${route}`)).status, 200, route);
      }
      assert.equal((await fetch(`${base}/projects/nonexistent`)).status, 404);
      assert.equal((await fetch(`${base}/studio/unknown`)).status, 404);
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);
      const status = await health.json();
      assert.equal(status.database, "connected");
      assert.equal(typeof status.ffmpeg.available, "boolean");
      assert.equal(typeof status.ffprobe.available, "boolean");
    });

    await t.test("rejects unsafe names, mismatched containers, corrupt files, and oversized transfers", async () => {
      assert.equal((await transcribe()).status, 400, "A voiceover is required");
      assert.equal((await transcribe("unsupported")).status, 400);
      assert.equal((await upload("VIDEO", "../outside.mp4", Buffer.from("bad"))).status, 400);
      assert.equal((await upload("VIDEO", "clip.exe", Buffer.from("bad"))).status, 415);
      assert.equal((await upload("UNKNOWN", "clip.mp4", Buffer.from("bad"))).status, 400);
      assert.equal((await upload("VIDEO", "corrupt.mp4", Buffer.from("not a movie"))).status, 422);
      assert.equal((await upload("VIDEO", "wrong.mp4", await readFile(voiceFile))).status, 422);
      assert.equal((await upload("VIDEO", "huge.mp4", Buffer.alloc(1024 * 1024 + 1))).status, 413);
      assert.equal((await upload("VIDEO", "clip.mp4", await readFile(videoFile), "missing-project")).status, 404);
      const response = await fetch(`${base}/api/projects/${id}/assets?kind=VIDEO&name=chunked.mp4`, {
        method: "POST", body: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); controller.close(); } }), duplex: "half",
      } as RequestInit & { duplex: "half" });
      assert.equal(response.status, 413, "Must enforce the byte limit even without Content-Length");
      const rejected = await fetch(`${base}/api/projects/${id}/assets?kind=VIDEO&name=clip.mp4`, { method: "POST", headers: { Origin: "https://remote.example" }, body: "bad" });
      assert.equal(rejected.status, 403);
      assert.deepEqual(await (await fetch(`${base}/api/projects/${id}/assets`)).json(), []);
      const files = await readdir(env.MEDIA_ROOT, { recursive: true });
      assert.equal(files.some(file => /\.(uploading|mp4|wav)$/.test(file)), false, "Rejected uploads must leave no source or temporary files");
    });

    await t.test("imports real WAV, MP3, MP4, and MOV fixtures and enforces audio slot uniqueness", async () => {
      const voice = await readFile(voiceFile);
      const concurrent = await Promise.all([upload("VOICEOVER", "voice.wav", voice), upload("VOICEOVER", "other-voice.wav", voice)]);
      assert.deepEqual(concurrent.map(response => response.status).sort(), [201, 409]);
      savedVoice = await concurrent.find(response => response.status === 201)!.json();
      assert.equal(savedVoice?.sampleRate, 16000);
      assert.equal(savedVoice?.audioCodec, "pcm_s16le");
      const music = await upload("MUSIC", "music.mp3", await readFile(musicFile));
      assert.equal(music.status, 201);
      const clip = await upload("VIDEO", "मेरा clip.mp4", await readFile(videoFile));
      assert.equal(clip.status, 201);
      const video = await clip.json() as MediaAsset;
      assert.equal(video.width, 320);
      assert.equal(video.height, 180);
      assert.equal(video.fps, 24);
      assert.equal(video.videoCodec, "h264");
      assert.ok(video.durationSeconds >= 1.9 && video.durationSeconds <= 2.1);
      assert.equal(video.sizeBytes, String((await readFile(videoFile)).length));
      assert.equal("relativePath" in video, false);
      savedVideo = video;
      assert.equal((await upload("VIDEO", "clip.mov", await readFile(movFile))).status, 201);
      const assets = await (await fetch(`${base}/api/projects/${id}/assets`)).json() as MediaAsset[];
      assert.equal(assets.length, 4);
      assert.equal(assets.filter(asset => asset.kind === "VIDEO").length, 2);
      assert.equal((await upload("MUSIC", "another.mp3", await readFile(musicFile))).status, 409);
    });

    await t.test("streams byte-identical originals with HEAD, seek ranges, downloads, and project isolation", async () => {
      assert.ok(savedVideo);
      const url = `${base}/api/projects/${id}/assets/${savedVideo.id}/media`;
      const original = await readFile(videoFile);
      const response = await fetch(url);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "video/mp4");
      assert.equal(response.headers.get("accept-ranges"), "bytes");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), original);
      for (const [range, start, end] of [["bytes=10-99", 10, 100], ["bytes=-32", original.length - 32, original.length], ["bytes=50-", 50, original.length]] as const) {
        const part = await fetch(url, { headers: { Range: range } });
        assert.equal(part.status, 206);
        assert.equal(part.headers.get("content-range"), `bytes ${start}-${end - 1}/${original.length}`);
        assert.deepEqual(Buffer.from(await part.arrayBuffer()), original.subarray(start, end));
      }
      const head = await fetch(url, { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get("content-length"), String(original.length));
      assert.equal((await head.arrayBuffer()).byteLength, 0);
      const invalid = await fetch(url, { headers: { Range: `bytes=${original.length}-` } });
      assert.equal(invalid.status, 416);
      assert.equal(invalid.headers.get("content-range"), `bytes */${original.length}`);
      assert.equal((await fetch(url, { headers: { "If-None-Match": response.headers.get("etag")! } })).status, 304);
      const download = await fetch(`${url}?download=1`);
      assert.ok(download.headers.get("content-disposition")?.includes("filename*=UTF-8''"));
      await download.arrayBuffer();
      const ifRange = await fetch(url, { headers: { Range: "bytes=0-9", "If-Range": '"outdated"' } });
      assert.equal(ifRange.status, 200);
      await ifRange.arrayBuffer();
      assert.equal((await fetch(`${base}/api/projects/wrong-project/assets/${savedVideo.id}/media`)).status, 404);
    });

    await t.test("cleans up an interrupted upload without adding a database record", async () => {
      const pending = httpRequest(`${base}/api/projects/${id}/assets?kind=VIDEO&name=interrupted.mp4`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "Transfer-Encoding": "chunked" } });
      pending.on("error", () => { /* Expected client-side disconnect. */ });
      try {
        pending.write(Buffer.alloc(4096));
        let started = false;
        for (let attempt = 0; attempt < 50; attempt++) {
          const files = await readdir(env.MEDIA_ROOT, { recursive: true });
          if (files.some(file => file.endsWith(".uploading"))) { started = true; break; }
          await delay(50);
        }
        assert.equal(started, true, "The interrupted upload must actually start writing");
      } finally { pending.destroy(); }
      let clean = false;
      for (let attempt = 0; attempt < 50; attempt++) {
        const files = await readdir(env.MEDIA_ROOT, { recursive: true });
        if (!files.some(file => file.endsWith(".uploading"))) { clean = true; break; }
        await delay(50);
      }
      assert.equal(clean, true, "Disconnected uploads must remove their temporary file");
      assert.equal((await (await fetch(`${base}/api/projects/${id}/assets`)).json()).length, 4);
    });

    await t.test("removes an audio slot from the project, preserves the imported copy, and permits replacement", async () => {
      assert.ok(savedVoice);
      const before = await readdir(env.MEDIA_ROOT, { recursive: true });
      const removed = await fetch(`${base}/api/projects/${id}/assets/${savedVoice.id}`, { method: "DELETE", headers: { Origin: base } });
      assert.equal(removed.status, 200);
      assert.deepEqual(await readdir(env.MEDIA_ROOT, { recursive: true }), before);
      assert.equal((await fetch(`${base}/api/projects/${id}/assets/${savedVoice.id}/media`)).status, 404);
      assert.equal((await (await fetch(`${base}/api/projects/${id}/assets`)).json()).length, 3);
      assert.equal((await upload("VOICEOVER", "replacement.wav", await readFile(voiceFile))).status, 201);
    });

    await t.test("persists queued work across a web-server restart and cancels it before execution", async () => {
      const status = await (await fetch(`${base}/api/worker`)).json();
      assert.equal(status.modelReady, true);
      assert.equal(status.online, false);
      const queued = await transcribe();
      assert.equal(queued.status, 202);
      const job = await queued.json() as JobView;
      assert.equal((await transcribe()).status, 409);
      const silenceQueue = await narrationWrite(id, "POST", { action: "analyze", options: DEFAULT_SILENCE_OPTIONS });
      assert.equal(silenceQueue.status, 202);
      const silenceJob = (await silenceQueue.json() as NarrationView).jobs[0];
      assert.equal((await narrationWrite(id, "POST", { action: "analyze", options: DEFAULT_SILENCE_OPTIONS })).status, 409);
      await stop();
      await start();
      assert.equal((await waitJob(id, job.id, ["QUEUED"])).attempts, 0);
      assert.equal((await fetch(`${base}/api/projects/${id}/jobs/${job.id}/cancel`, { method: "POST", headers: { Origin: "https://remote.example" } })).status, 403);
      const response = await fetch(`${base}/api/projects/${id}/jobs/${job.id}/cancel`, { method: "POST" });
      assert.equal(response.status, 200);
      assert.equal((await waitJob(id, job.id, ["CANCELLED"])).attempts, 0);
      assert.equal((await waitJob(id, silenceJob.id, ["QUEUED"])).attempts, 0);
      await fetch(`${base}/api/projects/${id}/jobs/${silenceJob.id}/cancel`, { method: "POST" });
      assert.equal((await waitJob(id, silenceJob.id, ["CANCELLED"])).attempts, 0);
      assert.equal((await fetch(`${base}/api/projects/wrong-project/jobs/${job.id}`)).status, 404);
    });

    await t.test("starts a separate worker and cancels actual running inference", async () => {
      await startWorker();
      const response = await transcribe();
      assert.equal(response.status, 202);
      const job = await response.json() as JobView;
      await waitJob(id, job.id, ["RUNNING"]);
      const before = Date.now();
      assert.equal((await fetch(base)).status, 200);
      assert.ok(Date.now() - before < 5000, "The UI must remain responsive during inference");
      await fetch(`${base}/api/projects/${id}/jobs/${job.id}/cancel`, { method: "POST" });
      await waitJob(id, job.id, ["CANCELLED"], 15_000);
      const view = await (await fetch(`${base}/api/projects/${id}/transcription`)).json() as TranscriptionView;
      assert.equal(view.transcriptId, null);
    });

    await t.test("transcribes real speech offline with word timestamps and preserves the result after restart", async () => {
      const response = await transcribe();
      assert.equal(response.status, 202);
      const job = await response.json() as JobView;
      const finished = await waitJob(id, job.id, ["COMPLETED", "FAILED"]);
      assert.equal(finished.status, "COMPLETED", `${finished.error}\n${workerLogs}`);
      assert.equal(finished.progress, 100);
      const view = await (await fetch(`${base}/api/projects/${id}/transcription`)).json() as TranscriptionView;
      assert.ok(view.transcript);
      assert.match(view.transcript.text.toLowerCase(), /fellow americans/);
      assert.match(view.transcript.text.toLowerCase(), /your country/);
      assert.ok(view.transcript.wordCount >= 20);
      const words = view.transcript.words;
      for (let index = 0; index < words.length; index++) {
        assert.ok(words[index].startUs >= 0 && words[index].endUs >= words[index].startUs);
        if (index) assert.ok(words[index].startUs >= words[index - 1].startUs);
      }
      const americans = words.find(word => /americans/i.test(word.text));
      assert.ok(americans && americans.startUs <= 2_500_000 && americans.endUs >= 1_000_000);
      const download = await fetch(`${base}/api/projects/${id}/transcription/${view.transcript.id}`);
      assert.equal(download.status, 200);
      const payload = await download.json();
      assert.equal(payload.model, "base");
      assert.ok(payload.segments.every((segment: { words: unknown[] }) => Array.isArray(segment.words)));
      const known = await (await fetch(`${base}/api/projects/${id}/transcription?knownTranscriptId=${view.transcript.id}`)).json();
      assert.equal(known.transcript, null, "Status polling must not resend the full transcript");
      await stop();
      await start();
      const persisted = await (await fetch(`${base}/api/projects/${id}/transcription`)).json() as TranscriptionView;
      assert.equal(persisted.transcript?.id, view.transcript.id);
      assert.equal(persisted.transcript?.wordCount, view.transcript.wordCount);
    });

    await t.test("generates and saves real captions with conflict protection, downloads, and restart persistence", async () => {
      const initial = await (await fetch(`${base}/api/projects/${id}/captions`)).json() as CaptionView;
      assert.equal(initial.track, null);
      const created = await captionWrite("POST", { revision: 0 });
      assert.equal(created.status, 200);
      const view = await created.json() as CaptionView;
      assert.ok(view.track && view.track.document.cues.length >= 2);
      assert.equal(view.track.revision, 1);
      const original = view.track.document;
      const broken = structuredClone(original);
      broken.sourceAssetId = "foreign-asset";
      assert.equal((await captionWrite("PUT", { revision: 1, document: broken })).status, 400);
      const overlapping = structuredClone(original);
      overlapping.cues[1].startUs = overlapping.cues[0].startUs;
      assert.equal((await captionWrite("PUT", { revision: 1, document: overlapping })).status, 400);
      const updated = structuredClone(original);
      updated.cues[0] = textChanged(updated.cues[0], updated.cues[0].text.replace(/^\S+/u, "Listen"));
      updated.cues[0].words[0].important = true;
      updated.style = { ...CAPTION_PRESETS.punch.style, fontSize: 64, y: 80 };
      const saved = await captionWrite("PUT", { revision: 1, document: updated });
      assert.equal(saved.status, 200);
      const savedView = await saved.json() as CaptionView;
      assert.equal(savedView.revision, 2);
      assert.equal((await captionWrite("PUT", { revision: 1, document: original })).status, 409);
      assert.equal((await captionWrite("PUT", { revision: 2, document: updated }, { Origin: "https://remote.example" })).status, 403);
      const again = await (await captionWrite("POST", { revision: 2 })).json() as CaptionView;
      assert.equal(again.revision, 2, "Generating twice must preserve saved corrections");
      assert.ok(again.track?.document.cues[0].text.startsWith("Listen"));
      const srt = await fetch(`${base}/api/projects/${id}/captions/export?format=srt&revision=2`);
      assert.equal(srt.status, 200);
      const text = await srt.text();
      assert.ok(text.includes("Listen"));
      assert.match(text, /\d{2}:\d{2}:\d{2},\d{3} -->/);
      const ass = await fetch(`${base}/api/projects/${id}/captions/export?format=ass&revision=2`);
      assert.equal(ass.status, 200);
      const styled = await ass.text();
      assert.ok(styled.includes("Style: Default,Impact,64,"));
      assert.ok(styled.includes("\\pos(960,864)"));
      assert.ok(styled.includes("\\fscx94"));
      assert.equal((await fetch(`${base}/api/projects/${id}/captions/export?format=srt&revision=1`)).status, 409);
      assert.equal((await fetch(`${base}/api/projects/${id}/captions/export?format=invalid`)).status, 400);
      assert.equal((await fetch(`${base}/api/projects/missing-project/captions`)).status, 404);
      await stop(); await start();
      const restored = await (await fetch(`${base}/api/projects/${id}/captions`)).json() as CaptionView;
      assert.deepEqual(restored.track?.document, savedView.track?.document);
      assert.equal(restored.revision, 2);
    });

    await t.test("detects actual stereo pauses, saves cut decisions, renders sample-exact audio and persists it", async () => {
      pauseProject = (await (await create({ name: "Pause review fixture" })).json()).id;
      const imported = await upload("VOICEOVER", "paused.wav", await readFile(pausedFile), pauseProject);
      assert.equal(imported.status, 201);
      const voice = await imported.json() as MediaAsset;
      const sourceUrl = `${base}/api/projects/${pauseProject}/assets/${voice.id}/media`;
      assert.equal((await narrationWrite(pauseProject, "POST", { action: "analyze", options: DEFAULT_SILENCE_OPTIONS }, { Origin: "https://remote.example" })).status, 403);
      assert.equal((await narrationWrite(pauseProject, "POST", { action: "analyze", options: { ...DEFAULT_SILENCE_OPTIONS, thresholdDb: 0 } })).status, 400);
      assert.equal((await narrationWrite(pauseProject, "POST", { action: "preview", revision: 0 })).status, 400);
      const queued = await narrationWrite(pauseProject, "POST", { action: "analyze", options: DEFAULT_SILENCE_OPTIONS });
      assert.equal(queued.status, 202);
      const job = (await queued.json() as NarrationView).jobs[0];
      const done = await waitJob(pauseProject, job.id, ["COMPLETED", "FAILED"]);
      assert.equal(done.status, "COMPLETED", `${done.error}\n${workerLogs}`);
      const analyzed = await (await fetch(`${base}/api/projects/${pauseProject}/narration`)).json() as NarrationView;
      assert.equal(analyzed.analysis!.result.detectedCount, 3, "One silent channel must not erase narration in the other");
      assert.equal(analyzed.analysis!.result.candidates.length, 3);
      assert.equal(analyzed.edit, null, "Analysis must not apply cuts automatically");
      const choices = { revision: analyzed.revision, analysisJobId: job.id, selectedIds: analyzed.analysis!.result.candidates.map(candidate => candidate.id) };
      assert.equal((await narrationWrite(id, "PUT", choices)).status, 404, "Foreign project analysis must not be accepted");
      assert.equal((await narrationWrite(pauseProject, "PUT", { ...choices, selectedIds: ["foreign"] })).status, 400);
      const saved = await narrationWrite(pauseProject, "PUT", choices);
      assert.equal(saved.status, 200);
      const savedView = await saved.json() as NarrationView;
      assert.ok(Math.abs(savedView.edit!.document.outputDurationUs - 3_080_000) < 1000);
      assert.equal((await narrationWrite(pauseProject, "PUT", choices)).status, 409);
      const render = await narrationWrite(pauseProject, "POST", { action: "preview", revision: savedView.revision });
      assert.equal(render.status, 202);
      const renderJob = (await render.json() as NarrationView).jobs[0];
      const rendered = await waitJob(pauseProject, renderJob.id, ["COMPLETED", "FAILED"]);
      assert.equal(rendered.status, "COMPLETED", `${rendered.error}\n${workerLogs}`);
      const ready = await (await fetch(`${base}/api/projects/${pauseProject}/narration`)).json() as NarrationView;
      assert.ok(ready.preview && Math.abs(ready.preview.durationUs - ready.edit!.document.outputDurationUs) < 1000);
      const previewUrl = `/api/projects/${pauseProject}/narration/preview?job=${ready.preview.jobId}&revision=${ready.revision}`;
      const wav = await fetch(`${base}${previewUrl}&download=1`);
      assert.equal(wav.status, 200);
      assert.ok(wav.headers.get("content-disposition")?.includes("edited-narration.wav"));
      const previewBytes = Buffer.from(await wav.arrayBuffer());
      const editedFile = path.join(directory, "edited.wav");
      await import("node:fs/promises").then(fs => fs.writeFile(editedFile, previewBytes));
      const decode = async (file: string) => (await execute(ffmpeg, ["-v", "error", "-i", file, "-c:a", "pcm_s24le", "-f", "s24le", "pipe:1"], { ...options, encoding: "buffer" as const })).stdout;
      const originalPcm = await decode(pausedFile), editedPcm = await decode(editedFile);
      const expected = Buffer.concat(ready.edit!.document.segments.map(segment => originalPcm.subarray(Math.round(segment.startUs * 16000 / 1_000_000) * 6, Math.round(segment.endUs * 16000 / 1_000_000) * 6)));
      assert.deepEqual(editedPcm, expected, "Every retained audio sample must match the original decoded PCM");
      const range = await fetch(`${base}${previewUrl}`, { headers: { Range: "bytes=8-31" } });
      assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), previewBytes.subarray(8, 32));
      assert.equal((await fetch(`${base}${previewUrl}`, { method: "HEAD" })).headers.get("content-length"), String(previewBytes.length));
      assert.equal((await fetch(`${base}${previewUrl}`, { headers: { Range: "bytes=999999999-" } })).status, 416);
      assert.equal((await fetch(`${base}/api/projects/${id}/narration/preview?job=${ready.preview.jobId}&revision=1`)).status, 404);
      assert.deepEqual(Buffer.from(await (await fetch(sourceUrl)).arrayBuffer()), await readFile(pausedFile), "Cuts must not alter imported sources");
      await stop(); await start();
      const restored = await (await fetch(`${base}/api/projects/${pauseProject}/narration`)).json() as NarrationView;
      assert.deepEqual(restored.edit, ready.edit); assert.deepEqual(restored.preview, ready.preview);
      const resaved = await narrationWrite(pauseProject, "PUT", { ...choices, revision: ready.revision });
      assert.equal(resaved.status, 200);
      assert.equal((await fetch(`${base}${previewUrl}`)).status, 409, "Changed cuts must invalidate older previews");
      assert.equal((await resaved.json() as NarrationView).preview, null);
    });

    await t.test("protects actual Whisper words and exports captions on the approved narration timeline", async () => {
      const queued = await narrationWrite(id, "POST", { action: "analyze", options: { thresholdDb: -35, minimumMs: 300, paddingMs: 50 } });
      assert.equal(queued.status, 202);
      const job = (await queued.json() as NarrationView).jobs[0];
      const finished = await waitJob(id, job.id, ["COMPLETED", "FAILED"]);
      assert.equal(finished.status, "COMPLETED", finished.error || workerLogs);
      const result = await (await fetch(`${base}/api/projects/${id}/narration`)).json() as NarrationView;
      assert.ok(result.analysis!.result.transcriptId);
      const transcript = await (await fetch(`${base}/api/projects/${id}/transcription`)).json() as TranscriptionView;
      assert.equal(transcript.job!.model, "base", "Silence jobs must not replace the transcription status");
      for (const cut of result.analysis!.result.candidates) for (const word of transcript.transcript!.words) assert.ok(cut.endUs <= word.startUs || cut.startUs >= word.endUs, "A suggestion intersects a known spoken word");
      const save = await narrationWrite(id, "PUT", { revision: result.revision, analysisJobId: job.id, selectedIds: result.analysis!.result.candidates.map(candidate => candidate.id) });
      assert.equal(save.status, 200);
      const edited = await save.json() as NarrationView;
      const caption = await (await fetch(`${base}/api/projects/${id}/captions`)).json() as CaptionView;
      const exportUrl = `${base}/api/projects/${id}/captions/export?format=srt&revision=${caption.revision}&timeline=edited&editRevision=${edited.revision}`;
      const response = await fetch(exportUrl);
      assert.equal(response.status, 200);
      assert.equal(await response.text(), exportSrt(remapCaptions(caption.track!.document, edited.edit!.document)));
      assert.equal((await fetch(exportUrl.replace(`editRevision=${edited.revision}`, "editRevision=999"))).status, 409);
      assert.equal((await fetch(exportUrl.replace(`&editRevision=${edited.revision}`, ""))).status, 409);
      assert.equal((await fetch(exportUrl.replace("format=srt", "format=ass"))).status, 200);
      const unchanged = await (await fetch(`${base}/api/projects/${id}/captions`)).json() as CaptionView;
      assert.deepEqual(unchanged.track, caption.track, "Remapped exports must not modify source captions");
    });

    await t.test("enforces one worker and recovers an interrupted job using its persistent lease", async () => {
      const duplicate = spawn(process.execPath, ["--import", "tsx", path.resolve("workers/worker.ts")], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let duplicateLogs = "";
      duplicate.stdout?.on("data", data => { duplicateLogs += data.toString(); });
      duplicate.stderr?.on("data", data => { duplicateLogs += data.toString(); });
      const [code] = await once(duplicate, "close", { signal: AbortSignal.timeout(30_000) });
      assert.equal(code, 1);
      assert.match(duplicateLogs, /already active/);
      const response = await transcribe();
      const job = await response.json() as JobView;
      await waitJob(id, job.id, ["RUNNING"]);
      await stopWorker();
      const expiryDeadline = Date.now() + 20_000;
      while ((await (await fetch(`${base}/api/worker`)).json()).online && Date.now() < expiryDeadline) await delay(200);
      assert.equal((await (await fetch(`${base}/api/worker`)).json()).online, false);
      await startWorker();
      const recovered = await waitJob(id, job.id, ["COMPLETED", "FAILED"]);
      assert.equal(recovered.status, "COMPLETED", recovered.error || workerLogs);
      assert.equal(recovered.attempts, 2);
      const captions = await (await fetch(`${base}/api/projects/${id}/captions`)).json() as CaptionView;
      assert.equal(captions.outdated, true, "A new transcript must not silently replace caption edits");
      assert.ok(captions.track?.document.cues[0].text.startsWith("Listen"));
      const regenerated = await (await captionWrite("POST", { revision: captions.revision })).json() as CaptionView;
      assert.equal(regenerated.revision, 3);
      assert.equal(regenerated.outdated, false);
      assert.equal(regenerated.track?.document.style.fontSize, 64, "Explicit regeneration preserves user styling");
    });

    await t.test("reports a real missing-source failure and handles an actual silent recording", async () => {
      const assets = await (await fetch(`${base}/api/projects/${id}/assets`)).json() as MediaAsset[];
      const voice = assets.find(asset => asset.kind === "VOICEOVER")!;
      const source = path.join(env.MEDIA_ROOT, id, "originals", `${voice.id}.wav`);
      await rename(source, `${source}.held`);
      try {
        const response = await transcribe();
        const job = await response.json() as JobView;
        const failed = await waitJob(id, job.id, ["FAILED"]);
        assert.ok(failed.error?.includes("ENOENT"));
      } finally { await rename(`${source}.held`, source); }
      await fetch(`${base}/api/projects/${id}/assets/${voice.id}`, { method: "DELETE" });
      assert.equal((await fetch(`${base}/api/projects/${id}/captions/export?format=srt`)).status, 404, "Captions for a removed voiceover must not attach to a replacement");
      const silenceResponse = await upload("VOICEOVER", "silence.wav", await readFile(silenceFile));
      assert.equal(silenceResponse.status, 201);
      const silence = await silenceResponse.json() as MediaAsset;
      const response = await transcribe();
      const job = await response.json() as JobView;
      const finished = await waitJob(id, job.id, ["COMPLETED", "FAILED"]);
      assert.equal(finished.status, "COMPLETED", finished.error || workerLogs);
      const view = await (await fetch(`${base}/api/projects/${id}/transcription`)).json() as TranscriptionView;
      assert.equal(view.transcript?.wordCount, 0);
      const captions = await (await fetch(`${base}/api/projects/${id}/captions`)).json() as CaptionView;
      assert.equal((await captionWrite("POST", { revision: captions.revision })).status, 422, "Silent audio must not produce fake captions");
      await fetch(`${base}/api/projects/${id}/assets/${silence.id}`, { method: "DELETE" });
      assert.equal((await upload("VOICEOVER", "voice.wav", await readFile(voiceFile))).status, 201);
    });

    const executablePath = [
      process.env.CINEFORGE_TEST_BROWSER,
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
    ].find((candidate): candidate is string => Boolean(candidate && existsSync(candidate)));
    let browserProjectCreated = false;
    await t.test("browser project creation, navigation, and responsive layout", { skip: !executablePath && "Set CINEFORGE_TEST_BROWSER to a Chromium browser executable." }, async () => {
      const browser = await chromium.launch({ executablePath, headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(`${base}/studio/editor?project=${pauseProject}&view=cuts`);
        await page.getByLabel("Remove pause 1", { exact: true }).waitFor();
        await page.getByLabel("Remove pause 1", { exact: true }).uncheck();
        assert.equal(await page.getByLabel("Project", { exact: true }).isDisabled(), true);
        assert.equal(await page.getByRole("button", { name: "Render narration preview", exact: true }).isDisabled(), true);
        await page.getByRole("button", { name: "Save cut choices", exact: true }).click();
        await page.getByText("Cut choices saved. Render a preview to hear the result.", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Render narration preview", exact: true }).click();
        await page.getByLabel("Edited narration", { exact: true }).waitFor({ timeout: 30_000 });
        await page.waitForFunction(() => (document.querySelector('audio[aria-label="Edited narration"]') as HTMLAudioElement)?.readyState >= 2);
        const editedAudio = page.getByLabel("Edited narration", { exact: true });
        assert.ok(await editedAudio.evaluate(element => Math.abs((element as HTMLAudioElement).duration - 3.52) < .01));
        await editedAudio.evaluate(async element => { const player = element as HTMLAudioElement; player.muted = true; await player.play(); });
        await page.waitForFunction(() => (document.querySelector('audio[aria-label="Edited narration"]') as HTMLAudioElement).currentTime > .1);
        await editedAudio.evaluate(element => { const player = element as HTMLAudioElement; player.pause(); player.currentTime = 1.1; });
        await page.reload();
        await page.getByLabel("Edited narration", { exact: true }).waitFor();
        assert.equal(await page.getByLabel("Remove pause 1", { exact: true }).isChecked(), false);
        const wavHref = await page.getByRole("link", { name: "Download edited WAV", exact: true }).getAttribute("href");
        assert.equal((await page.request.get(`${base}${wavHref}`)).status(), 200);
        await page.screenshot({ path: path.join(baseDirectory, "narration-cuts-desktop.png"), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "Narration review must fit mobile width");
        await page.screenshot({ path: path.join(baseDirectory, "narration-cuts-mobile.png"), fullPage: true });
        await page.setViewportSize({ width: 1440, height: 1100 });
        await page.goto(base);
        await page.getByRole("heading", { name: "Welcome to your studio." }).waitFor();
        await page.screenshot({ path: path.join(baseDirectory, "dashboard-desktop.png"), fullPage: true });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "Desktop page overflows horizontally");
        await page.locator('main a[href="/projects/new"]').first().click();
        await page.getByLabel("Project name").fill("Browser-created story");
        await page.getByLabel("Frame rate").selectOption("60");
        await page.getByRole("button", { name: "Create project", exact: true }).click();
        await page.getByRole("heading", { name: "Browser-created story", exact: true }).waitFor();
        assert.ok(await page.getByText("Your project is saved.").isVisible());
        assert.ok(await page.locator("main").innerText().then(text => text.includes("60 FPS")));
        browserProjectCreated = true;
        await page.getByLabel("Import voiceover", { exact: true }).setInputFiles(voiceFile);
        await page.getByRole("button", { name: "Preview voice.wav", exact: true }).waitFor();
        await page.getByRole("heading", { name: "Import results", exact: true }).waitFor();
        await page.waitForFunction(() => {
          const audio = document.querySelector("audio");
          return audio && audio.readyState >= 2 && audio.duration > 1.5;
        });
        await page.getByLabel("Recording language", { exact: true }).selectOption("en");
        await page.getByRole("button", { name: "Transcribe voiceover", exact: true }).click();
        await page.locator(".timed-words button").first().waitFor({ timeout: 90_000 });
        assert.match(await page.locator(".timed-words").innerText(), /country/i);
        await page.waitForFunction(() => {
          const audio = document.querySelector('audio[aria-label="Transcript voiceover playback"]') as HTMLAudioElement | null;
          return audio && audio.readyState >= 2;
        });
        await page.locator(".timed-words button").first().click();
        await page.waitForFunction(() => (document.querySelector('audio[aria-label="Transcript voiceover playback"]') as HTMLAudioElement).currentTime > 0.1);
        await page.locator('audio[aria-label="Transcript voiceover playback"]').evaluate(element => (element as HTMLAudioElement).pause());
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(baseDirectory, "transcription-desktop.png"), fullPage: true });
        const projectPage = page.url();
        await page.getByRole("link", { name: "Open Caption Studio", exact: true }).click();
        await page.getByRole("heading", { name: "Caption Studio", exact: true }).waitFor();
        await page.getByRole("button", { name: "Generate captions", exact: true }).click();
        await page.getByRole("button", { name: "Edit cue 1", exact: true }).waitFor();
        await page.getByRole("button", { name: "Edit cue 1", exact: true }).click();
        const originalCaption = await page.getByLabel("Caption text", { exact: true }).inputValue();
        const correctedCaption = originalCaption.replace(/^\S+/u, "Listen");
        await page.getByLabel("Caption text", { exact: true }).fill(correctedCaption);
        await page.getByLabel("Font family", { exact: true }).fill("Arial");
        await page.getByLabel("Font size", { exact: true }).fill("64");
        await page.getByLabel("Animation", { exact: true }).selectOption("pop");
        await page.getByLabel("Word highlighting", { exact: true }).selectOption("both");
        await page.getByLabel("Vertical %", { exact: true }).fill("80");
        await page.locator(".caption-word-details summary").click();
        await page.getByLabel("Emphasize word 1", { exact: true }).check();
        assert.equal(await page.getByLabel("Project", { exact: true }).isDisabled(), true, "Unsaved edits must not be lost through project switching");
        await page.getByRole("button", { name: "Save changes", exact: true }).click();
        await page.getByText("Caption changes saved.", { exact: true }).waitFor();
        const srtLink = await page.getByRole("link", { name: "Download SRT", exact: true }).getAttribute("href");
        const srt = await page.request.get(`${base}${srtLink}`);
        assert.equal(srt.status(), 200);
        assert.ok((await srt.text()).includes("Listen"));
        const assLink = await page.getByRole("link", { name: "Download ASS", exact: true }).getAttribute("href");
        const ass = await page.request.get(`${base}${assLink}`);
        assert.ok((await ass.text()).includes("Style: Default,Arial,64,"));
        await page.reload();
        await page.getByRole("button", { name: "Edit cue 1", exact: true }).waitFor();
        assert.equal(await page.getByLabel("Caption text", { exact: true }).inputValue(), correctedCaption);
        assert.equal(await page.getByLabel("Font size", { exact: true }).inputValue(), "64");
        const countBefore = await page.locator(".caption-cue-row").count();
        await page.getByRole("button", { name: "Split words", exact: true }).click();
        assert.equal(await page.locator(".caption-cue-row").count(), countBefore + 1);
        await page.getByRole("button", { name: "Merge next", exact: true }).click();
        assert.equal(await page.locator(".caption-cue-row").count(), countBefore);
        await page.getByRole("button", { name: "Save changes", exact: true }).click();
        await page.getByText("Caption changes saved.", { exact: true }).waitFor();
        const captionProject = new URL(projectPage).pathname.split("/").pop()!;
        const captionState = await (await page.request.get(`${base}/api/projects/${captionProject}/captions`)).json() as CaptionView;
        const firstWord = captionState.track!.document.cues[0].words[0];
        await page.getByRole("button", { name: "Edit cue 1", exact: true }).click();
        await page.waitForFunction(() => (document.querySelector('audio[aria-label="Caption narration"]') as HTMLAudioElement)?.readyState >= 2);
        await page.getByLabel("Caption narration", { exact: true }).evaluate((element, point) => { const player = element as HTMLAudioElement; player.pause(); player.currentTime = point; }, (firstWord.startUs + firstWord.endUs) / 2_000_000);
        await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="caption-overlay"] [data-speaking="true"]')));
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(baseDirectory, "caption-studio-desktop.png"), fullPage: true });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await page.setViewportSize({ width: 390, height: 844 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "Caption editor must fit mobile width");
        await page.screenshot({ path: path.join(baseDirectory, "caption-studio-mobile.png"), fullPage: true });
        await page.setViewportSize({ width: 1440, height: 1100 });
        await page.goto(`${base}/studio/editor?project=${captionProject}&view=cuts`);
        await page.getByRole("button", { name: "Analyze silence", exact: true }).click();
        await page.waitForFunction(() => !(Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Save cut choices") as HTMLButtonElement)?.disabled);
        await page.getByRole("button", { name: "Select all cuts", exact: true }).click();
        await page.getByRole("button", { name: "Save cut choices", exact: true }).click();
        await page.getByText("Cut choices saved. Render a preview to hear the result.", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Render narration preview", exact: true }).click();
        await page.getByLabel("Edited caption narration", { exact: true }).waitFor({ timeout: 30_000 });
        const narrationState = await (await page.request.get(`${base}/api/projects/${captionProject}/narration`)).json() as NarrationView;
        const remapped = remapCaptions(captionState.track!.document, narrationState.edit!.document);
        const mappedWord = remapped.cues[0].words[0];
        await page.waitForFunction(() => (document.querySelector('audio[aria-label="Edited caption narration"]') as HTMLAudioElement)?.readyState >= 2);
        await page.getByLabel("Edited caption narration", { exact: true }).evaluate((element, point) => { const player = element as HTMLAudioElement; player.currentTime = point; }, (mappedWord.startUs + mappedWord.endUs) / 2_000_000);
        await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="caption-overlay"] [data-speaking="true"]')));
        const editedSrt = await page.getByRole("link", { name: "Download edited SRT", exact: true }).getAttribute("href");
        assert.equal(await (await page.request.get(`${base}${editedSrt}`)).text(), exportSrt(remapped));
        await page.screenshot({ path: path.join(baseDirectory, "narration-captions-desktop.png"), fullPage: true });
        await page.goto(projectPage);
        await page.getByRole("heading", { name: "Browser-created story", exact: true }).waitFor();
        await page.getByLabel("Import background music", { exact: true }).setInputFiles(musicFile);
        await page.getByRole("button", { name: "Preview music.mp3", exact: true }).waitFor();
        await page.getByRole("heading", { name: "Import results", exact: true }).waitFor();
        await page.getByLabel("Import video clips", { exact: true }).setInputFiles([videoFile, movFile]);
        await page.getByRole("button", { name: "Preview clip.mov", exact: true }).waitFor();
        await page.getByRole("heading", { name: "Import results", exact: true }).waitFor();
        assert.equal(await page.locator(".asset-row").count(), 4);
        await page.getByRole("button", { name: "Preview clip.mp4", exact: true }).click();
        await page.waitForFunction(() => {
          const video = document.querySelector("video");
          return video && video.readyState >= 2 && video.duration >= 1.9;
        });
        await page.locator("video").evaluate(async element => { const video = element as HTMLVideoElement; video.muted = true; await video.play(); });
        await page.waitForFunction(() => document.querySelector("video")!.currentTime > 0.1);
        await page.locator("video").evaluate(async element => {
          const video = element as HTMLVideoElement;
          video.pause();
          await new Promise<void>(resolve => { video.addEventListener("seeked", () => resolve(), { once: true }); video.currentTime = 1; });
        });
        assert.ok(await page.locator("video").evaluate(element => Math.abs((element as HTMLVideoElement).currentTime - 1) < 0.1));
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(baseDirectory, "media-desktop.png"), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "Media workspace overflows on mobile");
        await page.screenshot({ path: path.join(baseDirectory, "media-mobile.png"), fullPage: true });
        await page.getByLabel("Import video clips", { exact: true }).setInputFiles({ name: "broken.mp4", mimeType: "video/mp4", buffer: Buffer.from("not a video") });
        await page.getByRole("alert").waitFor();
        assert.equal(await page.locator(".asset-row").count(), 4);
        await page.getByRole("button", { name: "Remove music.mp3 from project", exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll(".asset-row").length === 3);
        assert.equal(await page.getByLabel("Import background music", { exact: true }).isEnabled(), true);
        await page.reload();
        await page.getByRole("button", { name: "Preview voice.wav", exact: true }).waitFor();
        assert.equal(await page.locator(".asset-row").count(), 3);
        await page.locator('nav a[href="/projects"]').click();
        await page.getByLabel("Search projects").fill("Browser-created");
        await page.getByRole("button", { name: "Search", exact: true }).click();
        await page.getByRole("heading", { name: "Search results" }).waitFor();
        assert.equal(await page.locator(".project-card").count(), 1);
        await page.locator(".project-card").click();
        await page.getByRole("heading", { name: "Browser-created story", exact: true }).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(base);
        await page.getByRole("heading", { name: "Welcome to your studio." }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "Mobile page overflows horizontally");
        await page.screenshot({ path: path.join(baseDirectory, "dashboard-mobile.png"), fullPage: true });
        await page.locator('nav a[href="/settings"]').click();
        await page.getByRole("heading", { name: "Studio settings" }).waitFor();
        await page.getByRole("link", { name: "Refresh checks" }).click();
        await page.getByRole("heading", { name: "System readiness" }).waitFor();
        assert.deepEqual(errors, [], `Browser errors: ${errors.join("; ")}`);
      } finally {
        await browser.close();
      }
    });

    await t.test("keeps project data across server restarts", async () => {
      await stop();
      await start();
      const projects = await (await fetch(`${base}/api/projects`)).json();
      assert.equal(projects.length, (browserProjectCreated ? 2 : 1) + (pauseProject ? 1 : 0));
      const saved = projects.find((project: { id: string }) => project.id === id);
      assert.equal(saved?.fps, 24);
      const assets = await (await fetch(`${base}/api/projects/${id}/assets`)).json() as MediaAsset[];
      assert.equal(assets.length, 4);
      assert.ok(assets.some(asset => asset.id === savedVideo?.id));
      const source = await fetch(`${base}/api/projects/${id}/assets/${savedVideo!.id}/media`);
      assert.deepEqual(Buffer.from(await source.arrayBuffer()), await readFile(videoFile));
    });
  } finally {
    await stopWorker();
    await stop();
    const relativeDirectory = path.relative(baseDirectory, path.resolve(directory));
    assert.ok(relativeDirectory && !relativeDirectory.startsWith("..") && !path.isAbsolute(relativeDirectory));
    await rm(directory, { recursive: true, force: true });
  }
});
