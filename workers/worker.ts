import "dotenv/config";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import type { Job } from "@prisma/client";
import { db } from "../src/lib/db";
import { requireFreeSpace, storagePath, verifiedStoragePath } from "../src/lib/media-storage";
import { modelDirectory, modelIsReady, whisperPython, whisperThreads, WORKER_LEASE_MS } from "../src/lib/whisper-config";
import { validateTranscript } from "../src/lib/transcription-types";
import { runPython } from "./run-python";
import { processMedia } from "./process-media";
import { processVideoJob, type VideoWorkResult } from "./video-generation";
import { VIDEO_JOB_TYPES } from "../src/lib/video-model";

const ownerId = randomUUID();
let stopping = false;
let current: { job: Job; controller: AbortController; progress: number; stage: string } | null = null;
const stop = () => { stopping = true; current?.controller.abort(); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

async function acquireLease() {
  await db.$executeRaw`INSERT OR IGNORE INTO "WorkerState" ("id") VALUES ('media')`;
  const now = new Date();
  const claimed = await db.workerState.updateMany({ where: { id: "media", OR: [{ ownerId: null }, { leaseUntil: { lt: now } }] }, data: {
    ownerId, heartbeatAt: now, leaseUntil: new Date(now.getTime() + WORKER_LEASE_MS), currentJobId: null,
  } });
  if (claimed.count !== 1) throw new Error("Another CineForge worker is already active. Keep one worker per database.");
  // A dead parent's Python process exits through its parent-process watchdog.
  const interrupted = await db.job.findMany({ where: { status: "RUNNING" } });
  for (const job of interrupted) {
    const cancelled = job.cancelRequested;
    const exhausted = job.attempts >= 3;
    await db.job.updateMany({ where: { id: job.id, status: "RUNNING" }, data: {
      status: cancelled ? "CANCELLED" : exhausted ? "FAILED" : "QUEUED",
      activeKey: cancelled || exhausted ? null : job.activeKey, ownerId: null, progress: 0,
      stage: cancelled ? "Cancelled" : exhausted ? "Recovery attempts exhausted" : "Recovered after worker interruption",
      error: exhausted ? "The worker was interrupted three times. Check the worker logs and retry manually." : null,
      finishedAt: cancelled || exhausted ? new Date() : null,
    } });
  }
}

async function heartbeat() {
  const now = new Date();
  const refreshed = await db.workerState.updateMany({ where: { id: "media", ownerId, leaseUntil: { gt: now } }, data: {
    heartbeatAt: now, leaseUntil: new Date(now.getTime() + WORKER_LEASE_MS), currentJobId: current?.job.id ?? null,
  } });
  if (!refreshed.count) { stop(); throw new Error("Worker lease lost; inference has been stopped."); }
  const running = current;
  if (!running) return;
  const job = await db.job.findUnique({ where: { id: running.job.id }, select: { cancelRequested: true, status: true, asset: { select: { removedAt: true } } } });
  if (current !== running) return;
  if (!job || job.status !== "RUNNING" || job.cancelRequested || job.asset.removedAt) {
    running.controller.abort();
    return;
  }
  await db.job.updateMany({ where: { id: running.job.id, ownerId, status: "RUNNING", cancelRequested: false }, data: { progress: running.progress, stage: running.stage } });
}

async function claimJob() {
  return db.$transaction(async tx => {
    const fenced = await tx.workerState.updateMany({ where: { id: "media", ownerId, leaseUntil: { gt: new Date() } }, data: { heartbeatAt: new Date() } });
    if (!fenced.count) throw new Error("Worker lease is no longer valid.");
    const job = await tx.job.findFirst({ where: { type: { in: ["TRANSCRIBE", "ANALYZE_SILENCE", "PREVIEW_NARRATION", ...VIDEO_JOB_TYPES] }, status: "QUEUED", cancelRequested: false }, orderBy: { createdAt: "asc" } });
    if (!job) return null;
    return tx.job.update({ where: { id: job.id }, data: { status: "RUNNING", ownerId, attempts: { increment: 1 }, progress: 0, stage: job.type === "TRANSCRIBE" ? "Starting local Whisper" : "Starting media processor", startedAt: new Date(), error: null } });
  }, { maxWait: 10_000, timeout: 10_000 });
}

async function processJob(job: Job) {
  const controller = new AbortController();
  current = { job, controller, progress: 0, stage: job.type === "TRANSCRIBE" ? "Starting local Whisper" : "Starting media processor" };
  const relative = `${job.projectId}/transcripts/${job.id}-${ownerId}.json`;
  const output = storagePath(relative);
  const mediaRelative = `${job.projectId}/media-jobs/${job.id}-${ownerId}`;
  let committed = false;
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 6 * 60 * 60_000);
  try {
    const asset = await db.asset.findUniqueOrThrow({ where: { id: job.assetId } });
    if (asset.removedAt) throw new DOMException("Source removed", "AbortError");
    if (job.type !== "TRANSCRIBE") {
      const onEvent = (event: Record<string, unknown>) => {
        if (!current || current.job.id !== job.id) return;
        if (event.type === "stage" && typeof event.stage === "string") current.stage = event.stage.slice(0, 150);
        if (event.type === "progress" && typeof event.processedUs === "number" && Number.isFinite(event.processedUs)) current.progress = Math.max(current.progress, Math.min(99, event.processedUs / Number(asset.durationUs) * 100));
        if (event.type === "progress" && typeof event.percent === "number" && Number.isFinite(event.percent)) current.progress = Math.max(current.progress, Math.min(99, event.percent));
      };
      let video: VideoWorkResult | null = null;
      const outputJson = VIDEO_JOB_TYPES.includes(job.type) ? JSON.stringify((video = await processVideoJob(job, asset, ownerId, mediaRelative, controller.signal, onEvent)).artifact) : await processMedia(job, asset, mediaRelative, controller.signal, onEvent);
      await db.$transaction(async tx => {
        const fenced = await tx.workerState.updateMany({ where: { id: "media", ownerId, leaseUntil: { gt: new Date() } }, data: { heartbeatAt: new Date() } });
        if (!fenced.count) throw new Error("Worker lease expired before media commit.");
        if (!await tx.asset.findFirst({ where: { id: asset.id, removedAt: null } })) throw new DOMException("Source removed", "AbortError");
        if (video) {
          const ids = video.snapshot.sources.map(source => source.id);
          if (await tx.asset.count({ where: { id: { in: ids }, projectId: job.projectId, removedAt: null } }) !== ids.length) throw new DOMException("A render source was removed", "AbortError");
          if (video.generatedRevision !== undefined) {
            const saved = await tx.videoTimeline.findUnique({ where: { projectId: job.projectId } });
            if ((saved?.revision ?? 0) !== video.generatedRevision) throw new Error("The timeline changed during generation. Reload and generate again.");
            const document = video.snapshot.document;
            if (document.narrationRevision !== null && (await tx.narrationEdit.findUnique({ where: { projectId: job.projectId } }))?.revision !== document.narrationRevision) throw new Error("Silence choices changed during generation. Generate again using saved cuts.");
            const data = { payloadJson: JSON.stringify(document) };
            if (saved) await tx.videoTimeline.update({ where: { id: saved.id }, data: { ...data, revision: { increment: 1 } } });
            else await tx.videoTimeline.create({ data: { projectId: job.projectId, ...data } });
          }
        }
        const completed = await tx.job.updateMany({ where: { id: job.id, ownerId, status: "RUNNING", cancelRequested: false }, data: {
          status: "COMPLETED", activeKey: null, ownerId: null, progress: 100, stage: VIDEO_JOB_TYPES.includes(job.type) ? job.type === "EXPORT_VIDEO" ? "1080p MP4 export ready" : "Video preview ready" : job.type === "ANALYZE_SILENCE" ? "Silence analysis complete" : "Narration preview ready", outputJson, finishedAt: new Date(),
        } });
        if (!completed.count) throw new DOMException("Task cancelled", "AbortError");
        await tx.project.update({ where: { id: job.projectId }, data: { updatedAt: new Date() } });
      }, { timeout: 10_000, maxWait: 10_000 });
      committed = true;
      console.log(`Completed ${job.type} ${job.id}.`);
      return;
    }
    if (!modelIsReady(job.model)) throw new Error(`The ${job.model} model is not installed. Run npm run whisper:setup -- --model ${job.model}.`);
    const input = await verifiedStoragePath(asset.relativePath);
    await requireFreeSpace(32 * 1024 ** 2);
    await mkdir(path.dirname(output), { recursive: true });
    await verifiedStoragePath(`${job.projectId}/transcripts`);
    await runPython(["--input", input, "--output", output, "--model", job.model, "--model-dir", modelDirectory(job.model),
      "--language", job.language, "--duration-us", asset.durationUs.toString(), "--threads", String(whisperThreads())], controller.signal, event => {
      if (!current || current.job.id !== job.id) return;
      if (event.type === "stage" && typeof event.stage === "string") current.stage = event.stage.slice(0, 150);
      if (event.type === "progress" && typeof event.processedUs === "number" && Number.isFinite(event.processedUs)) {
        current.progress = Math.max(current.progress, Math.min(99, event.processedUs / Number(asset.durationUs) * 100));
        current.stage = "Transcribing narration";
      }
    });
    if (controller.signal.aborted) throw new DOMException("Interrupted", "AbortError");
    const fileInfo = await stat(output);
    if (fileInfo.size > 32 * 1024 ** 2) throw new Error("Transcript exceeds the 32 MB result limit. Split the recording into shorter projects.");
    const payloadJson = await readFile(output, "utf8");
    const transcript = validateTranscript(JSON.parse(payloadJson), Number(asset.durationUs));
    if (transcript.model !== job.model) throw new Error("Transcript model does not match the requested model.");
    const wordCount = transcript.segments.reduce((count, segment) => count + segment.words.length, 0);
    await db.$transaction(async tx => {
      const fenced = await tx.workerState.updateMany({ where: { id: "media", ownerId, leaseUntil: { gt: new Date() } }, data: { heartbeatAt: new Date() } });
      if (!fenced.count) throw new Error("Worker lease expired before transcript commit.");
      const source = await tx.asset.findFirst({ where: { id: job.assetId, removedAt: null } });
      if (!source) throw new DOMException("Source removed", "AbortError");
      const completed = await tx.job.updateMany({ where: { id: job.id, ownerId, status: "RUNNING", cancelRequested: false }, data: {
        status: "COMPLETED", activeKey: null, progress: 100, stage: wordCount ? "Transcription complete" : "No speech detected", finishedAt: new Date(), ownerId: null,
      } });
      if (!completed.count) throw new DOMException("Job cancelled", "AbortError");
      await tx.transcript.create({ data: { projectId: job.projectId, assetId: job.assetId, jobId: job.id, model: job.model,
        language: transcript.language, languageProbability: transcript.languageProbability, wordCount, payloadJson } });
      await tx.project.update({ where: { id: job.projectId }, data: { updatedAt: new Date() } });
    }, { maxWait: 10_000, timeout: 10_000 });
    committed = true;
    console.log(`Completed transcription ${job.id}: ${wordCount} words (${transcript.language}).`);
  } catch (error) {
    const latest = await db.job.findUnique({ where: { id: job.id }, include: { asset: { select: { removedAt: true } } } });
    const cancelled = latest?.cancelRequested || Boolean(latest?.asset.removedAt);
    const retry = stopping && !cancelled && !timedOut && job.attempts < 3;
    await db.job.updateMany({ where: { id: job.id, ownerId, status: "RUNNING" }, data: {
      status: cancelled ? "CANCELLED" : retry ? "QUEUED" : "FAILED", ownerId: null,
      activeKey: retry ? job.activeKey : null, progress: retry ? 0 : current?.progress ?? 0,
      stage: cancelled ? "Cancelled" : retry ? "Worker stopped; queued for retry" : job.type === "TRANSCRIBE" ? "Transcription failed" : "Media task failed",
      error: cancelled || retry ? null : timedOut ? "The six-hour processing limit was reached." : (error instanceof Error ? error.message : "Unknown processing failure").slice(0, 2000),
      finishedAt: retry ? null : new Date(),
    } });
    console.error(`${job.type} ${job.id}: ${cancelled ? "cancelled" : retry ? "queued for recovery" : "failed"}.`, cancelled || retry ? "" : error);
  } finally {
    clearTimeout(timeout);
    current = null;
    if (job.type !== "TRANSCRIBE") {
      try {
        const directory = await verifiedStoragePath(mediaRelative);
        if (!committed || job.type === "ANALYZE_SILENCE") await rm(directory, { recursive: true, force: true });
        else for (const name of ["plan.json", "result.json"]) await rm(storagePath(`${mediaRelative}/${name}`), { force: true });
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Cannot clean media attempt", error); }
    }
    if (!committed) {
      await rm(output, { force: true });
      await rm(output.replace(/\.json$/, ".partial.json"), { force: true });
    }
  }
}

async function main() {
  await promisify(execFile)(whisperPython(), ["-c", "import faster_whisper"], { timeout: 30_000, windowsHide: true, maxBuffer: 64 * 1024 });
  await db.$queryRawUnsafe("PRAGMA journal_mode = WAL");
  await db.$queryRawUnsafe("PRAGMA busy_timeout = 10000");
  await acquireLease();
  console.log(`CineForge worker ready. CPU int8, ${whisperThreads()} threads, one job at a time.`);
  let pulseBusy = false;
  const timer = setInterval(() => {
    if (pulseBusy) return;
    pulseBusy = true;
    heartbeat().catch(error => { console.error(error); stop(); }).finally(() => { pulseBusy = false; });
  }, 1000);
  try {
    while (!stopping) {
      const job = await claimJob();
      if (job) await processJob(job);
      else await delay(500);
    }
  } finally {
    clearInterval(timer);
    while (pulseBusy) await delay(25);
    await db.workerState.updateMany({ where: { id: "media", ownerId }, data: { ownerId: null, leaseUntil: null, currentJobId: null } });
  }
}

main().catch(error => { console.error("CineForge worker stopped:", error); process.exitCode = 1; }).finally(() => db.$disconnect());
