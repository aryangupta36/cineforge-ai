import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { DEFAULT_GENERATE_OPTIONS, coverageFrames, targetFrames, type VideoDocument, type VideoView } from "../src/lib/video-model";
import type { JobView } from "../src/lib/transcription-types";
import type { CaptionView } from "../src/lib/caption-model";

test("complete video generation, revision-safe editing, MP4 export, recovery and browser workflow", { timeout: 360_000 }, async t => {
  const root = path.resolve(".test-output"); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "video-studio-"));
  const env = { ...process.env, DATABASE_URL: `file:${path.join(directory, "test.db").replaceAll("\\", "/")}`, MEDIA_ROOT: path.join(directory, "media"), NEXT_TELEMETRY_DISABLED: "1", WHISPER_MODEL: "base", WHISPER_MODELS_DIR: path.resolve("storage/models"), WHISPER_PYTHON: path.resolve(".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"), WHISPER_THREADS: "4" };
  let server: ChildProcess | undefined, worker: ChildProcess | undefined, base = "", logs = "";
  const videoA = path.join(directory, "forest.mp4"), videoB = path.join(directory, "mountain.mp4"), voiceFile = path.join(directory, "narration.wav"), musicFile = path.join(directory, "score.wav");
  const execute = promisify(execFile), ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const execOptions = { windowsHide: true, timeout: 30_000, maxBuffer: 4 * 1024 ** 2 };
  function track(child: ChildProcess) { child.stdout?.on("data", data => { logs = (logs + data.toString()).slice(-12000); }); child.stderr?.on("data", data => { logs = (logs + data.toString()).slice(-12000); }); }
  async function stop(child: ChildProcess | undefined) { if (child && child.exitCode === null) { const closed = once(child, "close"); child.kill(); await closed; } }
  async function startServer() {
    const socket = net.createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
    const port = (socket.address() as net.AddressInfo).port; await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    base = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); track(server);
    for (let attempt = 0; attempt < 150; attempt++) { if (server.exitCode !== null) throw new Error(logs); try { if ((await fetch(`${base}/api/projects`)).ok) return; } catch {} await delay(150); }
    throw new Error(`Web server unavailable: ${logs}`);
  }
  async function startWorker() {
    worker = spawn(process.execPath, ["--import", "tsx", path.resolve("workers/worker.ts")], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); track(worker);
    for (let attempt = 0; attempt < 150; attempt++) { if (worker.exitCode !== null) throw new Error(logs); if ((await (await fetch(`${base}/api/worker`)).json()).online) return; await delay(200); }
    throw new Error(`Worker unavailable: ${logs}`);
  }
  const call = (route: string, method: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${base}${route}`, { method, headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify(body) });
  const view = async (id: string) => (await (await fetch(`${base}/api/projects/${id}/video`)).json()) as VideoView;
  async function waitJob(id: string, jobId: string, states = ["COMPLETED", "FAILED"], timeout = 120_000) {
    const deadline = Date.now() + timeout; let latest: JobView | undefined;
    while (Date.now() < deadline) { const response = await fetch(`${base}/api/projects/${id}/jobs/${jobId}`); assert.equal(response.status, 200); latest = await response.json() as JobView; if (states.includes(latest.status)) return latest; await delay(120); }
    throw new Error(`Job timed out: ${JSON.stringify(latest)}\n${logs}`);
  }
  async function render(id: string, action: "generate" | "preview" | "export", options = DEFAULT_GENERATE_OPTIONS) {
    const before = await view(id), response = await call(`/api/projects/${id}/video`, "POST", { action, revision: before.revision, options });
    assert.equal(response.status, 202, await response.clone().text());
    const queued = await response.json() as VideoView, job = queued.jobs[0];
    const finished = await waitJob(id, job.id); assert.equal(finished.status, "COMPLETED", `${finished.error}\n${logs}`);
    return { state: await view(id), jobId: job.id };
  }
  async function upload(id: string, kind: string, file: string) { const response = await fetch(`${base}/api/projects/${id}/assets?${new URLSearchParams({ kind, name: path.basename(file) })}`, { method: "POST", headers: { Origin: base, "Content-Type": "application/octet-stream" }, body: new Uint8Array(await readFile(file)) }); assert.equal(response.status, 201, await response.clone().text()); return response.json(); }
  let projectId = "";
  try {
    for (const args of [["--import", "tsx", "scripts/initialize-database.ts"], ["node_modules/prisma/build/index.js", "migrate", "deploy"]]) { const child = spawn(process.execPath, args, { env, windowsHide: true, stdio: "pipe" }); track(child); assert.equal((await once(child, "close"))[0], 0, logs); }
    assert.ok(existsSync(".test-output/fixtures/jfk.flac"), "Run npm run test:fixtures first.");
    await execute(ffmpeg, ["-v", "error", "-i", path.resolve(".test-output/fixtures/jfk.flac"), "-t", "5", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", voiceFile], execOptions);
    await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=2", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2", videoA], execOptions);
    await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=steelblue:s=320x180:r=24:d=2", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2", videoB], execOptions);
    await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=16000:duration=1", "-c:a", "pcm_s16le", musicFile], execOptions);
    await startServer();
    projectId = (await (await call("/api/projects", "POST", { name: "Complete video fixture", fps: 24 })).json()).id;
    const api = `/api/projects/${projectId}/video`;

    await t.test("validates generation inputs and persists/cancels queued work across restart", async () => {
      assert.equal((await call(api, "POST", { action: "generate", revision: 0, options: DEFAULT_GENERATE_OPTIONS })).status, 400);
      for (const [kind, file] of [["VOICEOVER", voiceFile], ["VIDEO", videoA], ["VIDEO", videoB], ["MUSIC", musicFile]]) await upload(projectId, kind, file);
      assert.equal((await call(api, "POST", { action: "generate", revision: 0, options: DEFAULT_GENERATE_OPTIONS }, { Origin: "https://remote.example" })).status, 403);
      assert.equal((await call(api, "POST", { action: "generate", revision: 0, options: { ...DEFAULT_GENERATE_OPTIONS, shotSeconds: 0 } })).status, 400);
      assert.equal((await call(api, "POST", { action: "preview", revision: 0 })).status, 400);
      const response = await call(api, "POST", { action: "generate", revision: 0, options: DEFAULT_GENERATE_OPTIONS }); assert.equal(response.status, 202);
      const queued = (await response.json() as VideoView).jobs[0];
      assert.equal((await call(api, "POST", { action: "generate", revision: 0, options: DEFAULT_GENERATE_OPTIONS })).status, 409);
      await stop(server); await startServer();
      assert.equal((await waitJob(projectId, queued.id, ["QUEUED"])).attempts, 0);
      await call(`/api/projects/${projectId}/jobs/${queued.id}/cancel`, "POST", {});
      assert.equal((await waitJob(projectId, queued.id, ["CANCELLED"])).attempts, 0);
    });

    await t.test("Generate Edit performs real transcription, silence analysis, footage arrangement and preview", async () => {
      await startWorker();
      const { state, jobId } = await render(projectId, "generate", { ...DEFAULT_GENERATE_OPTIONS, language: "en", shotSeconds: 2 });
      assert.ok(state.timeline && state.timeline.document.clips.length >= 3, "Short footage must repeat explicitly");
      assert.equal(state.revision, 1); assert.equal(state.stale, false);
      assert.equal(coverageFrames(state.timeline.document), targetFrames(state.timeline.document));
      assert.equal(state.jobs.find(job => job.id === jobId)?.artifact?.width, 640);
      assert.equal(state.jobs.find(job => job.id === jobId)?.current, true);
      const caption = await (await fetch(`${base}/api/projects/${projectId}/captions`)).json() as CaptionView;
      assert.ok(caption.track && caption.track.document.cues.length > 1);
      assert.match(caption.track.document.cues.map(cue => cue.text).join(" "), /fellow/i);
      assert.ok(state.timeline.document.narrationRevision);
      const before = structuredClone(caption.track.document); before.style.fontSize = 66;
      assert.equal((await call(`/api/projects/${projectId}/captions`, "PUT", { revision: caption.revision, document: before })).status, 200);
      assert.equal((await view(projectId)).jobs.find(job => job.id === jobId)?.current, false, "Caption edits must invalidate preview freshness");
    });

    await t.test("manual edits reject invalid sources and stale revisions and snapshot captions during render", async () => {
      let state = await view(projectId); const original = state.timeline!.document;
      const cancelledGeneration = state.jobs.find(job => job.type === "GENERATE_EDIT" && job.status === "CANCELLED")!;
      assert.equal((await call(api, "POST", { action: "retry", revision: state.revision, jobId: cancelledGeneration.id })).status, 400);
      for (const change of [
        (d: VideoDocument) => { d.clips[0].assetId = "foreign"; },
        (d: VideoDocument) => { d.clips[0].outUs = 999_000_000; },
        (d: VideoDocument) => { d.narration.durationUs = 1; },
      ]) { const invalid = structuredClone(original); change(invalid); assert.ok([400, 409].includes((await call(api, "PUT", { revision: state.revision, document: invalid })).status)); }
      const changed = structuredClone(original); changed.fps = 30; changed.clips = [...changed.clips].reverse().map((clip, index) => ({ ...clip, frames: Math.round(clip.frames / 24 * 30), motion: index ? "pan-left" : "zoom-out" }));
      changed.music.volumeDb = -20; changed.grade = "warm";
      changed.clips[changed.clips.length - 1].frames += targetFrames(changed) - coverageFrames(changed);
      const saved = await call(api, "PUT", { revision: state.revision, document: changed }); assert.equal(saved.status, 200);
      assert.equal((await call(api, "PUT", { revision: state.revision, document: changed })).status, 409);
      state = await saved.json() as VideoView;
      const short = structuredClone(changed); short.clips = short.clips.slice(0, 1);
      assert.equal((await call(api, "PUT", { revision: state.revision, document: short })).status, 200);
      state = await view(projectId);
      assert.equal((await call(api, "POST", { action: "preview", revision: state.revision })).status, 422);
      assert.equal((await call(api, "PUT", { revision: state.revision, document: changed })).status, 200);
      state = await view(projectId);
      const queued = await call(api, "POST", { action: "preview", revision: state.revision }); assert.equal(queued.status, 202);
      const job = (await queued.json() as VideoView).jobs[0];
      const caption = await (await fetch(`${base}/api/projects/${projectId}/captions`)).json() as CaptionView;
      caption.track!.document.style.fontSize = 68;
      await call(`/api/projects/${projectId}/captions`, "PUT", { revision: caption.revision, document: caption.track!.document });
      const finished = await waitJob(projectId, job.id); assert.equal(finished.status, "COMPLETED", finished.error || logs);
      assert.equal((await view(projectId)).jobs.find(item => item.id === job.id)?.artifact?.captionRevision, caption.revision, "Active render must retain its queued caption snapshot");
      assert.equal((await view(projectId)).jobs.find(item => item.id === job.id)?.current, false);
      const beforeRestart = (await view(projectId)).timeline;
      await stop(server); await startServer();
      assert.deepEqual((await view(projectId)).timeline, beforeRestart);
    });

    await t.test("exports verified 1080p MP4 with ranges, downloads, isolation and preserved originals", async () => {
      const { state, jobId } = await render(projectId, "export");
      const job = state.jobs.find(job => job.id === jobId)!; assert.equal(job.artifact?.width, 1920); assert.equal(job.artifact?.height, 1080); assert.equal(job.artifact?.fps, 30); assert.equal(job.current, true);
      const url = `${base}${api}/${jobId}/media`, response = await fetch(`${url}?download=1`);
      assert.equal(response.status, 200); assert.ok(response.headers.get("content-disposition")?.includes("export"));
      const bytes = Buffer.from(await response.arrayBuffer()); await writeFile(path.join(directory, "finished.mp4"), bytes);
      await execute(ffmpeg, ["-v", "error", "-i", path.join(directory, "finished.mp4"), "-f", "null", "-"], execOptions);
      const range = await fetch(url, { headers: { Range: "bytes=10-99" } }); assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(10, 100));
      assert.equal((await fetch(url, { method: "HEAD" })).headers.get("content-length"), String(bytes.length));
      assert.equal((await fetch(url, { headers: { Range: "bytes=999999999-" } })).status, 416);
      assert.equal((await fetch(`${base}/api/projects/foreign/video/${jobId}/media`)).status, 404);
      const voice = state.assets.find(asset => asset.kind === "VOICEOVER")!;
      assert.deepEqual(Buffer.from(await (await fetch(`${base}/api/projects/${projectId}/assets/${voice.id}/media`)).arrayBuffer()), await readFile(voiceFile));
    });

    await t.test("cancels an actual video render and recovers a forced worker interruption", async () => {
      let state = await view(projectId);
      let queued = await call(api, "POST", { action: "export", revision: state.revision }); assert.equal(queued.status, 202);
      let job = (await queued.json() as VideoView).jobs[0]; await waitJob(projectId, job.id, ["RUNNING"]);
      await call(`/api/projects/${projectId}/jobs/${job.id}/cancel`, "POST", {});
      assert.equal((await waitJob(projectId, job.id, ["CANCELLED"], 20_000)).status, "CANCELLED");
      assert.equal((await fetch(`${base}${api}/${job.id}/media`)).status, 404);
      await delay(200);
      assert.equal((await readdir(path.join(env.MEDIA_ROOT, projectId, "media-jobs"))).some(name => name.startsWith(`${job.id}-`)), false, "Cancelled render artifacts must be removed");
      state = await view(projectId); queued = await call(api, "POST", { action: "preview", revision: state.revision });
      job = (await queued.json() as VideoView).jobs[0]; await waitJob(projectId, job.id, ["RUNNING"]);
      await stop(worker); worker = undefined;
      const expiry = Date.now() + 20_000;
      while ((await (await fetch(`${base}/api/worker`)).json()).online && Date.now() < expiry) await delay(200);
      await startWorker();
      const recovered = await waitJob(projectId, job.id); assert.equal(recovered.status, "COMPLETED", recovered.error || logs); assert.equal(recovered.attempts, 2);
      const attempts = (await readdir(path.join(env.MEDIA_ROOT, projectId, "media-jobs"))).filter(name => name.startsWith(`${job.id}-`));
      assert.equal(attempts.length, 1, "Interrupted attempt must be replaced without orphan artifacts");
      assert.equal((await view(projectId)).jobs.find(item => item.id === job.id)?.current, true);
    });

    const executablePath = [process.env.CINEFORGE_TEST_BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((candidate): candidate is string => Boolean(candidate && existsSync(candidate)));
    await t.test("browser uploads, generates, edits tracks, previews, and exports a finished video", { skip: !executablePath && "Set CINEFORGE_TEST_BROWSER to Edge or Chrome." }, async () => {
      const browser = await chromium.launch({ executablePath, headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } }); const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
        await page.goto(`${base}/projects/new`); await page.getByLabel("Project name").fill("My finished browser video"); await page.getByLabel("Frame rate").selectOption("24"); await page.getByRole("button", { name: "Create project", exact: true }).click();
        await page.getByLabel("Import voiceover", { exact: true }).setInputFiles(voiceFile); await page.getByRole("button", { name: "Preview narration.wav", exact: true }).waitFor();
        await page.getByLabel("Import video clips", { exact: true }).setInputFiles([videoA, videoB]); await page.getByRole("button", { name: "Preview mountain.mp4", exact: true }).waitFor();
        await page.getByLabel("Import background music", { exact: true }).setInputFiles(musicFile); await page.getByRole("button", { name: "Preview score.wav", exact: true }).waitFor();
        await page.getByRole("link", { name: "Open Video Editor", exact: true }).click(); await page.getByRole("button", { name: "Generate Edit", exact: true }).click();
        await page.getByLabel("Rendered video preview", { exact: true }).waitFor({ timeout: 120_000 });
        await page.waitForFunction(() => (document.querySelector('video[aria-label="Rendered video preview"]') as HTMLVideoElement)?.readyState >= 2);
        await page.getByLabel("Rendered video preview", { exact: true }).evaluate(async element => { const video = element as HTMLVideoElement; video.muted = true; await video.play(); });
        await page.waitForFunction(() => (document.querySelector('video[aria-label="Rendered video preview"]') as HTMLVideoElement).currentTime > .1);
        await page.getByLabel("Rendered video preview", { exact: true }).evaluate(element => (element as HTMLVideoElement).pause());
        await page.getByRole("button", { name: "Select clip 1", exact: true }).click(); await page.getByRole("button", { name: "Move clip later", exact: true }).click();
        await page.getByLabel("Source in (seconds)", { exact: true }).fill("0.1");
        await page.getByLabel("Clip motion", { exact: true }).selectOption("pan-left"); await page.getByLabel("Music volume (dB)", { exact: true }).fill("-22");
        await page.getByLabel("Colour finish", { exact: true }).selectOption("warm"); await page.getByLabel("Export frame rate", { exact: true }).selectOption("30");
        assert.equal(await page.getByRole("button", { name: "Export 1080p MP4", exact: true }).isDisabled(), true);
        assert.equal(await page.getByLabel("Project", { exact: true }).isDisabled(), true);
        await page.getByRole("button", { name: "Fit footage to narration", exact: true }).click();
        await page.getByRole("button", { name: "Save timeline", exact: true }).click(); await page.getByText("Timeline saved. Render a preview to see your changes.", { exact: true }).waitFor();
        await page.reload(); await page.getByLabel("Music volume (dB)", { exact: true }).waitFor(); assert.equal(await page.getByLabel("Music volume (dB)", { exact: true }).inputValue(), "-22");
        assert.equal(await page.getByLabel("Export frame rate", { exact: true }).inputValue(), "30");
        const captionText = page.getByLabel("Timeline caption text", { exact: true });
        const initialText = await captionText.inputValue(); await captionText.fill(initialText.replace(/^\S+/u, "Listen"));
        assert.equal(await page.getByRole("button", { name: "Render video preview", exact: true }).isDisabled(), true);
        await page.getByRole("button", { name: "Save timeline captions", exact: true }).click();
        await page.getByText("Timeline captions saved. Render a new preview to review them.", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Render video preview", exact: true }).click(); await page.getByLabel("Rendered video preview", { exact: true }).waitFor({ timeout: 90_000 });
        await page.waitForFunction(() => (document.querySelector('video[aria-label="Rendered video preview"]') as HTMLVideoElement)?.readyState >= 2);
        await page.getByLabel("Video playhead", { exact: true }).fill("1");
        await page.waitForFunction(() => Math.abs((document.querySelector('video[aria-label="Rendered video preview"]') as HTMLVideoElement).currentTime - 1) < .1);
        await page.getByRole("button", { name: "Export 1080p MP4", exact: true }).click();
        const download = page.getByRole("link", { name: "Download 1080p MP4", exact: true }); await download.waitFor({ timeout: 120_000 });
        const href = await download.getAttribute("href"), response = await page.request.get(`${base}${href}`); assert.equal(response.status(), 200);
        assert.ok((await response.body()).length > 1000);
        await page.getByLabel("Rendered video preview", { exact: true }).scrollIntoViewIfNeeded();
        await page.getByLabel("Rendered video preview", { exact: true }).evaluate(async element => {
          const video = element as HTMLVideoElement; video.muted = true;
          await Promise.race([video.play(), new Promise((_, reject) => setTimeout(() => reject(new Error(`Export playback stalled: ${JSON.stringify({ state: video.readyState, network: video.networkState, error: video.error?.message, src: video.currentSrc })}`)), 15_000))]);
        });
        await page.waitForFunction(() => {
          const video = document.querySelector('video[aria-label="Rendered video preview"]') as HTMLVideoElement | null;
          return video && video.readyState >= 2 && video.videoWidth === 1920 && video.currentTime > .1;
        });
        await page.getByLabel("Rendered video preview", { exact: true }).evaluate(element => (element as HTMLVideoElement).pause());
        await page.getByLabel("Video playhead", { exact: true }).fill("1");
        await page.waitForFunction(() => {
          const video = document.querySelector('video[aria-label="Rendered video preview"]') as HTMLVideoElement | null;
          return video && video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - 1) < .1;
        });
        await page.evaluate(() => { document.activeElement instanceof HTMLElement && document.activeElement.blur(); window.scrollTo(0, 0); });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await page.screenshot({ path: path.join(root, "video-editor-desktop.png"), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "Video editor overflows mobile width");
        await page.screenshot({ path: path.join(root, "video-editor-mobile.png"), fullPage: true });
        assert.deepEqual(errors, [], errors.join("; "));
      } finally { await browser.close(); }
    });
  } finally {
    await stop(worker); await stop(server);
    const relative = path.relative(root, directory); assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative)); await rm(directory, { recursive: true, force: true });
  }
});
