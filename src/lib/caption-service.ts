import { db } from "./db";
import { CaptionError, CAPTION_BODY_LIMIT, groupCaptions, parseCaptionDocument, type CaptionDocument, type CaptionView } from "./caption-model";
import { mediaFailure } from "./media-storage";
import type { TranscriptData } from "./transcription-types";

function serialized(document: CaptionDocument) {
  const json = JSON.stringify(document);
  if (Buffer.byteLength(json, "utf8") > CAPTION_BODY_LIMIT) throw new CaptionError("Caption document exceeds 8 MB. Split a very long recording into smaller projects.", 413);
  return json;
}

export async function captionView(projectId: string): Promise<CaptionView> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) throw new CaptionError("Project not found.", 404);
  const voice = await db.asset.findFirst({ where: { projectId, kind: "VOICEOVER", removedAt: null }, select: { id: true, durationUs: true } });
  const [latest, track] = await Promise.all([
    voice ? db.transcript.findFirst({ where: { projectId, assetId: voice.id }, orderBy: { createdAt: "desc" }, select: { id: true, wordCount: true } }) : null,
    db.captionTrack.findUnique({ where: { projectId }, include: { transcript: { select: { assetId: true } } } }),
  ]);
  const usable = track && track.transcript.assetId === voice?.id;
  return { projectId, voiceoverId: voice?.id ?? null, durationUs: Number(voice?.durationUs ?? 0), latestTranscriptId: latest?.id ?? null, latestWordCount: latest?.wordCount ?? 0,
    revision: track?.revision ?? 0, outdated: Boolean(usable && latest && track.transcriptId !== latest.id),
    track: usable ? { id: track.id, revision: track.revision, transcriptId: track.transcriptId, document: JSON.parse(track.payloadJson) as CaptionDocument } : null };
}

function revisionValue(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new CaptionError("Send caption options as an object.");
  const options = input as Record<string, unknown>;
  if (typeof options.revision !== "number" || !Number.isSafeInteger(options.revision) || options.revision < 0) throw new CaptionError("A valid saved revision is required.");
  return options;
}

export async function generateCaptions(projectId: string, input: unknown) {
  const options = revisionValue(input);
  await db.$transaction(async tx => {
    const found = await tx.$executeRaw`UPDATE "Project" SET "updatedAt" = "updatedAt" WHERE "id" = ${projectId}`;
    if (!found) throw new CaptionError("Project not found.", 404);
    const track = await tx.captionTrack.findUnique({ where: { projectId } });
    if ((track?.revision ?? 0) !== options.revision) throw new CaptionError("Captions changed in another tab. Reload the saved version before continuing.", 409);
    const voice = await tx.asset.findFirst({ where: { projectId, kind: "VOICEOVER", removedAt: null } });
    if (!voice) throw new CaptionError("Import and transcribe a voiceover before generating captions.", 400);
    const transcript = await tx.transcript.findFirst({ where: { projectId, assetId: voice.id }, orderBy: { createdAt: "desc" } });
    if (!transcript) throw new CaptionError("Transcribe the voiceover before generating captions.", 400);
    if (track?.transcriptId === transcript.id) return; // Idempotent; never erase saved edits.
    const source = JSON.parse(transcript.payloadJson) as TranscriptData;
    const previous = track ? JSON.parse(track.payloadJson) as CaptionDocument : null;
    const document = groupCaptions(source, voice.id, transcript.id, previous?.style);
    const payloadJson = serialized(document);
    if (track) await tx.captionTrack.update({ where: { id: track.id }, data: { transcriptId: transcript.id, payloadJson, revision: { increment: 1 } } });
    else await tx.captionTrack.create({ data: { projectId, transcriptId: transcript.id, payloadJson } });
    await tx.project.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
  }, { maxWait: 10_000, timeout: 10_000 });
  return captionView(projectId);
}

export async function saveCaptions(projectId: string, input: unknown) {
  const options = revisionValue(input);
  await db.$transaction(async tx => {
    const found = await tx.$executeRaw`UPDATE "Project" SET "updatedAt" = "updatedAt" WHERE "id" = ${projectId}`;
    if (!found) throw new CaptionError("Project not found.", 404);
    const track = await tx.captionTrack.findUnique({ where: { projectId }, include: { transcript: { select: { asset: { select: { id: true, durationUs: true, removedAt: true } } } } } });
    if (!track || track.transcript.asset.removedAt) throw new CaptionError("Generate captions for the current voiceover first.", 404);
    if (track.revision !== options.revision) throw new CaptionError("Captions changed in another tab. Reload the saved version before continuing.", 409);
    const document = parseCaptionDocument(options.document, { sourceAssetId: track.transcript.asset.id, transcriptId: track.transcriptId, durationUs: Number(track.transcript.asset.durationUs) });
    await tx.captionTrack.update({ where: { id: track.id }, data: { payloadJson: serialized(document), revision: { increment: 1 } } });
    await tx.project.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
  }, { maxWait: 10_000, timeout: 10_000 });
  return captionView(projectId);
}

export async function captionJson(request: Request) {
  if (!request.headers.get("content-type")?.includes("application/json")) throw new CaptionError("Send caption data as application/json.", 415);
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > CAPTION_BODY_LIMIT) throw new CaptionError("Caption request exceeds 8 MB.", 413);
  if (!request.body) throw new CaptionError("Caption data is missing.");
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > CAPTION_BODY_LIMIT) { await reader.cancel(); throw new CaptionError("Caption request exceeds 8 MB.", 413); }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally { reader.releaseLock(); }
}

export function captionFailure(error: unknown) {
  if (error instanceof CaptionError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof SyntaxError) return Response.json({ error: "Invalid caption JSON." }, { status: 400 });
  return mediaFailure(error);
}
