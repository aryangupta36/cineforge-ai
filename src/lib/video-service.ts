import { createHash } from "node:crypto";
import { db } from "./db";
import { publicAsset } from "./media-types";
import { workerStatus, whisperModel } from "./whisper-config";
import { jobView } from "./transcription-service";
import { mediaFailure } from "./media-storage";
import { remapCaptions } from "./narration-model";
import type { CaptionDocument } from "./caption-model";
import { TRANSCRIPTION_LANGUAGES } from "./transcription-types";
import { generateOptions, parseVideoDocument, usedShots, VIDEO_JOB_TYPES, VideoError, type RenderSnapshot, type VideoDocument, type VideoView, type RenderArtifact, type RenderSource } from "./video-model";

export function renderFingerprint(document: VideoDocument, captions: CaptionDocument | null, captionRevision: number | null) {
  return createHash("sha256").update(JSON.stringify({ document, captions, captionRevision })).digest("hex");
}
export function renderCaptions(document: VideoDocument, track: { revision: number; payloadJson: string } | null) {
  if (!document.burnCaptions) return { captions: null, captionRevision: null };
  if (!track) throw new VideoError("Generate captions in Caption Studio, or switch off burned-in captions.", 422);
  const original = JSON.parse(track.payloadJson) as CaptionDocument;
  if (original.sourceAssetId !== document.sourceAssetId) throw new VideoError("Generate captions for the current voiceover.", 409);
  return { captions: remapCaptions(original, document.narration), captionRevision: track.revision };
}

export async function videoView(projectId: string): Promise<VideoView> {
  const project = await db.project.findUnique({ where: { id: projectId }, include: { assets: { where: { removedAt: null }, orderBy: { createdAt: "asc" } }, videoTimeline: true, captionTrack: true, narrationEdit: true } });
  if (!project) throw new VideoError("Project not found.", 404);
  const document = project.videoTimeline ? JSON.parse(project.videoTimeline.payloadJson) as VideoDocument : null;
  const voice = project.assets.find(asset => asset.kind === "VOICEOVER");
  const narrationRevision = project.narrationEdit?.assetId === voice?.id ? project.narrationEdit?.revision ?? null : null;
  let fingerprint: string | null = null;
  const stale = Boolean(document && (document.sourceAssetId !== voice?.id || (document.narrationRevision !== null && document.narrationRevision !== narrationRevision) || [...document.clips.map(clip => clip.assetId), ...(document.music.assetId ? [document.music.assetId] : [])].some(id => !project.assets.some(asset => asset.id === id))));
  if (document && !stale) { try { const caption = renderCaptions(document, project.captionTrack); fingerprint = renderFingerprint(document, caption.captions, caption.captionRevision); } catch { /* A missing/current-source caption needs user attention. */ } }
  const jobs = await db.job.findMany({ where: { projectId, type: { in: VIDEO_JOB_TYPES } }, orderBy: { createdAt: "desc" }, take: 30 });
  return { projectId, assets: project.assets.map(publicAsset), revision: project.videoTimeline?.revision ?? 0, timeline: project.videoTimeline && document ? { revision: project.videoTimeline.revision, document } : null,
    captionRevision: project.captionTrack?.revision ?? null, narrationRevision, stale, worker: await workerStatus(), jobs: jobs.map(job => {
      const artifact = job.status === "COMPLETED" && job.outputJson ? JSON.parse(job.outputJson) as RenderArtifact : null;
      if (!artifact) return { ...jobView(job), type: job.type, artifact: null, current: false };
      const { relativePath: _path, ...safe } = artifact;
      return { ...jobView(job), type: job.type, artifact: safe, current: !stale && artifact.timelineRevision === project.videoTimeline?.revision && artifact.fingerprint === fingerprint };
    }) };
}

function optionsObject(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new VideoError("Send video options as an object.");
  const options = input as Record<string, unknown>;
  if (typeof options.revision !== "number" || !Number.isSafeInteger(options.revision) || options.revision < 0) throw new VideoError("Send the current saved timeline revision.");
  return options;
}
export async function saveVideo(projectId: string, input: unknown) {
  const options = optionsObject(input);
  await db.$transaction(async tx => {
    if (!await tx.$executeRaw`UPDATE "Project" SET "updatedAt" = "updatedAt" WHERE "id" = ${projectId}`) throw new VideoError("Project not found.", 404);
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, include: { videoTimeline: true, assets: { where: { removedAt: null } } } });
    if (!project.videoTimeline) throw new VideoError("Generate an edit first.", 404);
    if (project.videoTimeline.revision !== options.revision) throw new VideoError("Timeline changed in another tab. Reload the saved edit.", 409);
    const saved = JSON.parse(project.videoTimeline.payloadJson) as VideoDocument;
    if (!project.assets.some(asset => asset.id === saved.sourceAssetId && asset.kind === "VOICEOVER")) throw new VideoError("The voiceover changed. Generate a new edit.", 409);
    const document = parseVideoDocument(options.document, saved, project.assets.map(publicAsset));
    await tx.videoTimeline.update({ where: { projectId }, data: { payloadJson: JSON.stringify(document), revision: { increment: 1 } } });
    await tx.project.update({ where: { id: projectId }, data: { fps: document.fps, updatedAt: new Date() } });
  }, { timeout: 10_000, maxWait: 10_000 });
  return videoView(projectId);
}

export async function enqueueVideo(projectId: string, input: unknown) {
  const options = optionsObject(input);
  if (!["generate", "preview", "export", "retry"].includes(String(options.action))) throw new VideoError("Choose generate, preview, export or retry.");
  await db.$transaction(async tx => {
    if (!await tx.$executeRaw`UPDATE "Project" SET "updatedAt" = "updatedAt" WHERE "id" = ${projectId}`) throw new VideoError("Project not found.", 404);
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, include: { assets: { where: { removedAt: null }, orderBy: { createdAt: "asc" } }, videoTimeline: true, captionTrack: true, narrationEdit: true } });
    if ((project.videoTimeline?.revision ?? 0) !== options.revision) throw new VideoError("Timeline changed. Reload before continuing.", 409);
    const voice = project.assets.find(asset => asset.kind === "VOICEOVER");
    if (!voice) throw new VideoError("Import a voiceover first.");
    if (await tx.job.findFirst({ where: { projectId, type: { in: VIDEO_JOB_TYPES }, status: { in: ["QUEUED", "RUNNING"] } } })) throw new VideoError("A video task is already queued or running for this project.", 409);
    let type = options.action === "generate" ? "GENERATE_EDIT" : options.action === "preview" ? "PREVIEW_VIDEO" : "EXPORT_VIDEO";
    let snapshot: unknown;
    if (options.action === "generate") {
      if (!project.assets.some(asset => asset.kind === "VIDEO")) throw new VideoError("Import at least one video clip before generating an edit.");
      const settings = generateOptions(options.options);
      if (!TRANSCRIPTION_LANGUAGES.some(([language]) => language === settings.language)) throw new VideoError("Choose a supported recording language.");
      snapshot = { expectedRevision: options.revision, options: settings, fps: project.fps, expectedNarrationRevision: project.narrationEdit?.revision ?? 0 };
    } else {
      if (options.action === "retry") {
        const failed = typeof options.jobId === "string" ? await tx.job.findFirst({ where: { id: options.jobId, projectId, type: { in: VIDEO_JOB_TYPES }, status: { in: ["FAILED", "CANCELLED"] } } }) : null;
        if (!failed) throw new VideoError("Choose a failed or cancelled video job.", 404);
        if (failed.type === "GENERATE_EDIT") throw new VideoError("Use Generate Edit to rebuild the timeline with the displayed generation settings.");
        type = failed.type === "PREVIEW_VIDEO" ? "PREVIEW_VIDEO" : "EXPORT_VIDEO";
        // A retry uses the current saved edit. Generate Edit explicitly rebuilds
        // a failed generation pipeline, with its settings shown in the UI.
        if (!project.videoTimeline) throw new VideoError("Click Generate Edit to retry generation with your current settings.");
      }
      if (!project.videoTimeline) throw new VideoError("Generate an edit first.");
      const document = JSON.parse(project.videoTimeline.payloadJson) as VideoDocument;
      if (document.sourceAssetId !== voice.id || (document.narrationRevision !== null && project.narrationEdit?.revision !== document.narrationRevision)) throw new VideoError("Narration cuts changed. Regenerate the edit using your saved cuts.", 409);
      parseVideoDocument(document, document, project.assets.map(publicAsset));
      usedShots(document);
      const caption = renderCaptions(document, project.captionTrack);
      const ids = new Set([voice.id, ...usedShots(document).map(clip => clip.assetId), ...(document.music.assetId ? [document.music.assetId] : [])]);
      const sources: RenderSource[] = project.assets.filter(asset => ids.has(asset.id)).map(asset => ({ id: asset.id, kind: asset.kind, relativePath: asset.relativePath, durationUs: Number(asset.durationUs), sampleRate: asset.sampleRate, channels: asset.channels }));
      const render: RenderSnapshot = { version: 1, document, timelineRevision: project.videoTimeline.revision, ...caption, sources, fingerprint: renderFingerprint(document, caption.captions, caption.captionRevision) };
      snapshot = render;
    }
    await tx.job.create({ data: { projectId, assetId: voice.id, type, activeKey: `${projectId}:VIDEO`, model: options.action === "generate" ? whisperModel() : "ffmpeg", inputJson: JSON.stringify(snapshot), stage: options.action === "generate" ? "Waiting to generate your edit" : "Waiting to render video" } });
  }, { timeout: 10_000, maxWait: 10_000 });
  return videoView(projectId);
}

export async function videoJson(request: Request) {
  if (!request.headers.get("content-type")?.includes("application/json")) throw new VideoError("Send application/json.", 415);
  if (!request.body) throw new VideoError("Video options are missing.");
  const reader = request.body.getReader(), decoder = new TextDecoder(); let text = "", size = 0;
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > 1024 ** 2) { await reader.cancel(); throw new VideoError("Video settings exceed 1 MB.", 413); } text += decoder.decode(value, { stream: true }); }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally { reader.releaseLock(); }
}
export function videoFailure(error: unknown) {
  if (error instanceof VideoError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof SyntaxError) return Response.json({ error: "Invalid video JSON." }, { status: 400 });
  return mediaFailure(error);
}
