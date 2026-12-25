import { Prisma, type Job } from "@prisma/client";
import { db } from "./db";
import { MediaError } from "./media-storage";
import { modelIsReady, whisperModel, workerStatus } from "./whisper-config";
import { TRANSCRIPTION_LANGUAGES, type TranscriptData, type TranscriptPreview, type TranscriptionView } from "./transcription-types";

export function jobView(job: Job) {
  return { id: job.id, status: job.status, progress: job.progress, stage: job.stage, error: job.error,
    language: job.language, model: job.model, attempts: job.attempts, cancelRequested: job.cancelRequested };
}

export async function enqueueTranscription(projectId: string, input: unknown) {
  const language = input && typeof input === "object" ? (input as Record<string, unknown>).language ?? "auto" : "auto";
  if (typeof language !== "string" || !TRANSCRIPTION_LANGUAGES.some(([value]) => value === language)) throw new MediaError("Choose a supported transcription language.", 400);
  const model = whisperModel();
  if (!modelIsReady(model)) throw new MediaError(`The local ${model} model is not prepared. Run npm run whisper:setup first.`, 503);
  try {
    const job = await db.$transaction(async tx => {
      // Begin with a write so concurrent removal/enqueue requests cannot upgrade
      // a stale SQLite read snapshot into a writer.
      const found = await tx.$executeRaw`UPDATE "Project" SET "updatedAt" = "updatedAt" WHERE "id" = ${projectId}`;
      if (!found) throw new MediaError("Project not found.", 404);
      const voice = await tx.asset.findFirst({ where: { projectId, kind: "VOICEOVER", removedAt: null } });
      if (!voice) throw new MediaError("Import a voiceover before starting transcription.", 400);
      if (await tx.job.findFirst({ where: { activeKey: `${projectId}:TRANSCRIBE` } })) throw new MediaError("This project already has an active transcription job.", 409);
      return tx.job.create({ data: { projectId, assetId: voice.id, model, language, activeKey: `${projectId}:TRANSCRIBE` } });
    }, { maxWait: 10_000, timeout: 10_000 });
    return jobView(job);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new MediaError("This project already has an active transcription job.", 409);
    throw error;
  }
}

export async function transcriptionView(projectId: string, knownTranscriptId?: string | null): Promise<TranscriptionView> {
  if (!await db.project.findUnique({ where: { id: projectId }, select: { id: true } })) throw new MediaError("Project not found.", 404);
  const voice = await db.asset.findFirst({ where: { projectId, kind: "VOICEOVER", removedAt: null }, select: { id: true } });
  const worker = await workerStatus();
  if (!voice) return { voiceoverId: null, job: null, transcriptId: null, transcript: null, worker };
  const [job, saved] = await Promise.all([
    db.job.findFirst({ where: { projectId, assetId: voice.id, type: "TRANSCRIBE" }, orderBy: { createdAt: "desc" } }),
    db.transcript.findFirst({ where: { projectId, assetId: voice.id }, orderBy: { createdAt: "desc" }, select: { id: true, model: true, language: true, languageProbability: true, wordCount: true } }),
  ]);
  let transcript: TranscriptPreview | null = null;
  if (saved && saved.id !== knownTranscriptId) {
    const payload = await db.transcript.findUniqueOrThrow({ where: { id: saved.id }, select: { payloadJson: true } });
    const data = JSON.parse(payload.payloadJson) as TranscriptData;
    const words = data.segments.flatMap(segment => segment.words);
    transcript = { ...saved, text: data.text.slice(0, 20_000), words: words.slice(0, 1000), truncated: words.length > 1000 || data.text.length > 20_000 };
  }
  return { voiceoverId: voice.id, job: job ? jobView(job) : null, transcriptId: saved?.id ?? null, transcript, worker };
}

export async function cancelTranscription(projectId: string, jobId: string) {
  const job = await db.job.findFirst({ where: { id: jobId, projectId } });
  if (!job) throw new MediaError("Job not found.", 404);
  await db.job.updateMany({ where: { id: jobId, projectId, status: "QUEUED" }, data: { status: "CANCELLED", cancelRequested: true, activeKey: null, finishedAt: new Date(), stage: "Cancelled" } });
  await db.job.updateMany({ where: { id: jobId, projectId, status: "RUNNING" }, data: { cancelRequested: true, stage: "Stopping task" } });
  return jobView(await db.job.findUniqueOrThrow({ where: { id: jobId } }));
}
