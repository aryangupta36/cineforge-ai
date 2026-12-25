import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import type { Asset, Job, Prisma } from "@prisma/client";
import { db } from "../src/lib/db";
import { groupCaptions, type CaptionDocument } from "../src/lib/caption-model";
import { publicAsset } from "../src/lib/media-types";
import { buildNarrationEdit, DEFAULT_SILENCE_OPTIONS, suggestCuts, type NarrationDocument, type SilenceAnalysis, type Span } from "../src/lib/narration-model";
import { arrangeFootage, generateOptions, identityNarration, parseVideoDocument, type GenerateOptions, type RenderSnapshot, type VideoDocument, type RenderArtifact } from "../src/lib/video-model";
import { renderCaptions, renderFingerprint } from "../src/lib/video-service";
import { storagePath, verifiedStoragePath } from "../src/lib/media-storage";
import { modelDirectory, modelIsReady, whisperThreads } from "../src/lib/whisper-config";
import { validateTranscript, type TranscriptData } from "../src/lib/transcription-types";
import { runPython } from "./run-python";
import { mediaStep, prepareVideoDirectory, renderVideoSnapshot, type Progress } from "./video-render";

async function fenced(tx: Prisma.TransactionClient, job: Job, ownerId: string) {
  const now = new Date();
  if (!(await tx.workerState.updateMany({ where: { id: "media", ownerId, leaseUntil: { gt: now } }, data: { heartbeatAt: now } })).count) throw new Error("Worker lease expired during edit generation.");
  const live = await tx.job.findFirst({ where: { id: job.id, ownerId, status: "RUNNING", cancelRequested: false, asset: { removedAt: null } } });
  if (!live) throw new DOMException("Generation cancelled or source removed", "AbortError");
}

async function generateSnapshot(job: Job, voice: Asset, ownerId: string, relative: string, signal: AbortSignal, emit: Progress): Promise<{ snapshot: RenderSnapshot; expectedRevision: number }> {
  const input = JSON.parse(job.inputJson!) as { expectedRevision: number; options: GenerateOptions; fps: number; expectedNarrationRevision: number };
  const options = generateOptions(input.options);
  const sourcePath = await verifiedStoragePath(voice.relativePath);
  const durationUs = Number(voice.durationUs);
  let transcript = await db.transcript.findFirst({ where: { projectId: job.projectId, assetId: voice.id }, orderBy: { createdAt: "desc" } });
  if (!transcript) {
    if (!modelIsReady(job.model)) throw new Error(`Prepare the local ${job.model} model with npm run whisper:setup.`);
    emit({ type: "stage", stage: "Transcribing your voiceover with local Whisper" });
    await runPython(["--input", sourcePath, "--output", storagePath(`${relative}/recognition.json`), "--model", job.model, "--model-dir", modelDirectory(job.model), "--language", options.language, "--duration-us", String(durationUs), "--threads", String(whisperThreads())], signal, event => {
      if (event.type === "progress" && typeof event.processedUs === "number") emit({ type: "progress", percent: Math.min(20, event.processedUs / durationUs * 20) }); else emit(event);
    });
    if ((await stat(storagePath(`${relative}/recognition.json`))).size > 32 * 1024 ** 2) throw new Error("Recognition result exceeds 32 MB. Split this recording.");
    const payloadJson = await readFile(storagePath(`${relative}/recognition.json`), "utf8");
    const data = validateTranscript(JSON.parse(payloadJson), durationUs);
    transcript = await db.$transaction(async tx => {
      await fenced(tx, job, ownerId);
      return tx.transcript.create({ data: { id: randomUUID(), projectId: job.projectId, assetId: voice.id, jobId: job.id, model: data.model, language: data.language, languageProbability: data.languageProbability, wordCount: data.segments.reduce((count, segment) => count + segment.words.length, 0), payloadJson } });
    }, { timeout: 10_000, maxWait: 10_000 });
  }
  const recognition = JSON.parse(transcript.payloadJson) as TranscriptData;
  // Reuse source-bound manual captions; generation never replaces their edits.
  await db.$transaction(async tx => {
    await fenced(tx, job, ownerId);
    const track = await tx.captionTrack.findUnique({ where: { projectId: job.projectId } });
    if (track && (JSON.parse(track.payloadJson) as CaptionDocument).sourceAssetId === voice.id) return;
    const captions = groupCaptions(recognition, voice.id, transcript!.id);
    const data = { transcriptId: transcript!.id, payloadJson: JSON.stringify(captions) };
    if (track) await tx.captionTrack.update({ where: { id: track.id }, data: { ...data, revision: { increment: 1 } } });
    else await tx.captionTrack.create({ data: { projectId: job.projectId, ...data } });
  }, { timeout: 10_000, maxWait: 10_000 });
  emit({ type: "progress", percent: 21 });
  let narration = identityNarration(voice.id, durationUs), narrationRevision: number | null = null;
  const savedCuts = await db.narrationEdit.findUnique({ where: { projectId: job.projectId } });
  if (options.useSavedCuts && savedCuts?.assetId === voice.id) {
    narration = JSON.parse(savedCuts.payloadJson) as NarrationDocument; narrationRevision = savedCuts.revision;
  } else if (options.removeSilence) {
    const detected = await mediaStep(relative, { action: "analyze", input: sourcePath, durationUs, options: DEFAULT_SILENCE_OPTIONS }, signal, event => {
      if (event.type === "progress" && typeof event.processedUs === "number") emit({ type: "progress", percent: 21 + Math.min(5, event.processedUs / durationUs * 5) }); else emit(event);
    });
    if (!Array.isArray(detected.silences) || detected.silences.length > 10_000 || detected.silences.some((s: Span) => !Number.isSafeInteger(s.startUs) || !Number.isSafeInteger(s.endUs) || s.startUs < 0 || s.endUs < s.startUs || s.endUs > durationUs)) throw new Error("Invalid silence analysis result.");
    const analysis: SilenceAnalysis = { version: 1, sourceAssetId: voice.id, durationUs, transcriptId: transcript.id, options: DEFAULT_SILENCE_OPTIONS, detectedCount: detected.silences.length, candidates: suggestCuts(detected.silences as Span[], durationUs, DEFAULT_SILENCE_OPTIONS, recognition.segments.flatMap(segment => segment.words)) };
    const applied = await db.$transaction(async tx => {
      await fenced(tx, job, ownerId);
      const previous = await tx.narrationEdit.findUnique({ where: { projectId: job.projectId } });
      if ((previous?.revision ?? 0) !== input.expectedNarrationRevision) throw new Error("Silence decisions changed while generating. Generate again using your saved cuts.");
      const analysisJob = await tx.job.create({ data: { projectId: job.projectId, assetId: voice.id, type: "ANALYZE_SILENCE", status: "COMPLETED", model: "ffmpeg", progress: 100, stage: "Silence analysis from Generate Edit", inputJson: JSON.stringify(DEFAULT_SILENCE_OPTIONS), outputJson: JSON.stringify(analysis), finishedAt: new Date() } });
      const document = buildNarrationEdit(analysis, analysisJob.id, analysis.candidates.map(candidate => candidate.id));
      const data = { assetId: voice.id, analysisJobId: analysisJob.id, payloadJson: JSON.stringify(document) };
      const row = previous ? await tx.narrationEdit.update({ where: { id: previous.id }, data: { ...data, revision: { increment: 1 } } }) : await tx.narrationEdit.create({ data: { projectId: job.projectId, ...data } });
      return { document, revision: row.revision };
    }, { timeout: 10_000, maxWait: 10_000 });
    narration = applied.document; narrationRevision = applied.revision;
  }
  const project = await db.project.findUniqueOrThrow({ where: { id: job.projectId }, include: { assets: { where: { removedAt: null }, orderBy: { createdAt: "asc" } }, captionTrack: true } });
  const assets = project.assets.map(publicAsset), sceneCuts: Record<string, number[]> = {};
  const videos = project.assets.filter(asset => asset.kind === "VIDEO");
  if (options.detectScenes) {
    for (const [index, video] of videos.entries()) {
      const result = await mediaStep(relative, { action: "scenes", input: await verifiedStoragePath(video.relativePath) }, signal, event => {
        if (event.type === "stage") emit({ type: "stage", stage: `Finding scene changes: clip ${index + 1} of ${videos.length}` });
        if (event.type === "progress" && typeof event.processedUs === "number") emit({ type: "progress", percent: 26 + (index + Math.min(1, event.processedUs / Number(video.durationUs))) / Math.max(1, videos.length) * 9 });
      });
      sceneCuts[video.id] = (result.points as number[]).filter(point => Number.isSafeInteger(point) && point >= 0 && point <= Number(video.durationUs));
    }
  }
  emit({ type: "stage", stage: "Arranging footage along narration pauses" });
  const pauseUs: number[] = [];
  const words = recognition.segments.flatMap(segment => segment.words);
  for (let index = 1; index < words.length; index++) if (words[index].startUs - words[index - 1].endUs >= 350_000) {
    const source = Math.round((words[index].startUs + words[index - 1].endUs) / 2);
    const segment = narration.segments.find(segment => source >= segment.startUs && source <= segment.endUs);
    if (segment) pauseUs.push(segment.outputStartUs + source - segment.startUs);
  }
  const proposed: VideoDocument = { version: 1, sourceAssetId: voice.id, fps: input.fps, narrationRevision, narration, clips: arrangeFootage(assets, narration, input.fps, options, sceneCuts, pauseUs),
    music: { assetId: assets.find(asset => asset.kind === "MUSIC")?.id ?? null, volumeDb: -18, ducking: true, fadeInMs: 1200, fadeOutMs: 1800 }, burnCaptions: true, transitionMs: 400, grade: "cinematic" };
  const document = parseVideoDocument(proposed, proposed, assets), caption = renderCaptions(document, project.captionTrack);
  const ids = new Set([voice.id, ...document.clips.map(clip => clip.assetId), ...(document.music.assetId ? [document.music.assetId] : [])]);
  const sources = project.assets.filter(asset => ids.has(asset.id)).map(asset => ({ id: asset.id, kind: asset.kind, relativePath: asset.relativePath, durationUs: Number(asset.durationUs), sampleRate: asset.sampleRate, channels: asset.channels }));
  return { expectedRevision: input.expectedRevision, snapshot: { version: 1, document, timelineRevision: input.expectedRevision + 1, ...caption, sources, fingerprint: renderFingerprint(document, caption.captions, caption.captionRevision) } };
}

export type VideoWorkResult = { artifact: RenderArtifact; snapshot: RenderSnapshot; generatedRevision?: number };
export async function processVideoJob(job: Job, voice: Asset, ownerId: string, relative: string, signal: AbortSignal, emit: Progress): Promise<VideoWorkResult> {
  await prepareVideoDirectory(job.projectId, job.id, relative);
  let snapshot: RenderSnapshot, generatedRevision: number | undefined;
  if (job.type === "GENERATE_EDIT") {
    const generated = await generateSnapshot(job, voice, ownerId, relative, signal, emit);
    snapshot = generated.snapshot; generatedRevision = generated.expectedRevision;
  } else snapshot = JSON.parse(job.inputJson!) as RenderSnapshot;
  if (snapshot.document.sourceAssetId !== voice.id) throw new Error("Render source and narration do not match.");
  const artifact = await renderVideoSnapshot(snapshot, relative, job.type === "EXPORT_VIDEO" ? "export" : "preview", signal, event => {
    if (event.type === "progress" && typeof event.percent === "number" && job.type === "GENERATE_EDIT") emit({ ...event, percent: 36 + event.percent * .63 }); else emit(event);
  });
  return { artifact, snapshot, generatedRevision };
}
