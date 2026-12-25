import { db } from "./db";
import { workerStatus } from "./whisper-config";
import { jobView } from "./transcription-service";
import { buildNarrationEdit, NarrationError, silenceOptions, type NarrationDocument, type NarrationView, type SilenceAnalysis } from "./narration-model";
import { mediaFailure } from "./media-storage";

const mediaTypes = ["ANALYZE_SILENCE", "PREVIEW_NARRATION"];
export async function narrationView(projectId: string): Promise<NarrationView> {
  if (!await db.project.findUnique({ where: { id: projectId }, select: { id: true } })) throw new NarrationError("Project not found.", 404);
  const voice = await db.asset.findFirst({ where: { projectId, kind: "VOICEOVER", removedAt: null } });
  const [edit, jobs, analysis, preview, worker] = await Promise.all([
    db.narrationEdit.findUnique({ where: { projectId } }),
    voice ? db.job.findMany({ where: { projectId, assetId: voice.id, type: { in: mediaTypes } }, orderBy: { createdAt: "desc" }, take: 8 }) : [],
    voice ? db.job.findFirst({ where: { projectId, assetId: voice.id, type: "ANALYZE_SILENCE", status: "COMPLETED" }, orderBy: { createdAt: "desc" } }) : null,
    voice ? db.job.findFirst({ where: { projectId, assetId: voice.id, type: "PREVIEW_NARRATION", status: "COMPLETED" }, orderBy: { createdAt: "desc" } }) : null,
    workerStatus(),
  ]);
  const usable = edit?.assetId === voice?.id && edit;
  const result = preview?.outputJson ? JSON.parse(preview.outputJson) as { revision: number; durationUs: number } : null;
  return { projectId, voiceoverId: voice?.id ?? null, durationUs: Number(voice?.durationUs ?? 0), revision: edit?.revision ?? 0, worker,
    analysis: analysis?.outputJson ? { jobId: analysis.id, result: JSON.parse(analysis.outputJson) as SilenceAnalysis } : null,
    edit: usable ? { revision: usable.revision, document: JSON.parse(usable.payloadJson) as NarrationDocument } : null,
    jobs: jobs.map(jobView), preview: usable && result?.revision === usable.revision && preview ? { jobId: preview.id, revision: result.revision, durationUs: result.durationUs } : null };
}

function object(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new NarrationError("Send narration settings as an object.");
  return input as Record<string, unknown>;
}
function revision(input: Record<string, unknown>) {
  if (typeof input.revision !== "number" || !Number.isSafeInteger(input.revision) || input.revision < 0) throw new NarrationError("A saved narration revision is required.");
  return input.revision;
}

export async function enqueueNarration(projectId: string, input: unknown) {
  const options = object(input);
  if (options.action !== "analyze" && options.action !== "preview") throw new NarrationError("Choose analyze or preview.");
  const type = options.action === "analyze" ? "ANALYZE_SILENCE" : "PREVIEW_NARRATION";
  const settings = type === "ANALYZE_SILENCE" ? silenceOptions(options.options) : null;
  await db.$transaction(async tx => {
    const found = await tx.$executeRaw`UPDATE "Project" SET "updatedAt" = "updatedAt" WHERE "id" = ${projectId}`;
    if (!found) throw new NarrationError("Project not found.", 404);
    const voice = await tx.asset.findFirst({ where: { projectId, kind: "VOICEOVER", removedAt: null } });
    if (!voice) throw new NarrationError("Import a voiceover first.");
    if (await tx.job.findFirst({ where: { projectId, type, status: { in: ["QUEUED", "RUNNING"] } } })) throw new NarrationError("This task is already queued or running.", 409);
    let snapshot: unknown = settings;
    if (type === "PREVIEW_NARRATION") {
      const edit = await tx.narrationEdit.findUnique({ where: { projectId } });
      if (!edit || edit.assetId !== voice.id) throw new NarrationError("Save your cut choices before rendering a preview.");
      if (edit.revision !== revision(options)) throw new NarrationError("Cut choices changed. Reload before rendering.", 409);
      snapshot = { revision: edit.revision, document: JSON.parse(edit.payloadJson) as NarrationDocument };
      const bytes = (snapshot as { document: NarrationDocument }).document.outputDurationUs / 1_000_000 * (voice.sampleRate || 48_000) * (voice.channels || 2) * 3;
      if (bytes > 2 * 1024 ** 3) throw new NarrationError("The lossless preview would exceed 2 GiB. Split this recording into smaller projects.", 422);
    }
    await tx.job.create({ data: { projectId, assetId: voice.id, type, model: "ffmpeg", language: "auto", activeKey: `${projectId}:${type}`, inputJson: JSON.stringify(snapshot), stage: type === "ANALYZE_SILENCE" ? "Waiting to analyze pauses" : "Waiting to render narration" } });
  }, { timeout: 10_000, maxWait: 10_000 });
  return narrationView(projectId);
}

export async function saveNarration(projectId: string, input: unknown) {
  const options = object(input), expected = revision(options);
  if (typeof options.analysisJobId !== "string") throw new NarrationError("Choose a completed silence analysis.");
  await db.$transaction(async tx => {
    const found = await tx.$executeRaw`UPDATE "Project" SET "updatedAt" = "updatedAt" WHERE "id" = ${projectId}`;
    if (!found) throw new NarrationError("Project not found.", 404);
    const voice = await tx.asset.findFirst({ where: { projectId, kind: "VOICEOVER", removedAt: null } });
    if (!voice) throw new NarrationError("Import a voiceover first.");
    const edit = await tx.narrationEdit.findUnique({ where: { projectId } });
    if ((edit?.revision ?? 0) !== expected) throw new NarrationError("Cut choices changed in another tab. Reload the saved version.", 409);
    const job = await tx.job.findFirst({ where: { id: options.analysisJobId as string, projectId, assetId: voice.id, type: "ANALYZE_SILENCE", status: "COMPLETED" } });
    if (!job?.outputJson) throw new NarrationError("That analysis is unavailable for this voiceover.", 404);
    const analysis = JSON.parse(job.outputJson) as SilenceAnalysis;
    const document = buildNarrationEdit(analysis, job.id, options.selectedIds);
    const data = { assetId: voice.id, analysisJobId: job.id, payloadJson: JSON.stringify(document) };
    if (edit) await tx.narrationEdit.update({ where: { id: edit.id }, data: { ...data, revision: { increment: 1 } } });
    else await tx.narrationEdit.create({ data: { projectId, ...data } });
    await tx.project.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
  }, { timeout: 10_000, maxWait: 10_000 });
  return narrationView(projectId);
}

export async function narrationJson(request: Request) {
  if (!request.headers.get("content-type")?.includes("application/json")) throw new NarrationError("Send application/json.", 415);
  if (!request.body) throw new NarrationError("Settings are missing.");
  const reader = request.body.getReader(); let text = "", size = 0; const decoder = new TextDecoder();
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > 64 * 1024) { await reader.cancel(); throw new NarrationError("Narration settings exceed 64 KB.", 413); } text += decoder.decode(value, { stream: true }); }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally { reader.releaseLock(); }
}
export function narrationFailure(error: unknown) {
  if (error instanceof NarrationError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof SyntaxError) return Response.json({ error: "Invalid narration JSON." }, { status: 400 });
  return mediaFailure(error);
}
