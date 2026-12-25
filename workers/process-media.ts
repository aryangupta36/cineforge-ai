import type { Asset, Job } from "@prisma/client";
import { mkdir, readFile, readdir, rm, stat, writeFile, rename } from "node:fs/promises";
import { db } from "../src/lib/db";
import { storagePath, verifiedStoragePath, requireFreeSpace } from "../src/lib/media-storage";
import { silenceOptions, suggestCuts, type NarrationDocument, type SilenceAnalysis, type Span } from "../src/lib/narration-model";
import type { TranscriptData } from "../src/lib/transcription-types";
import { runMedia } from "./run-media";

export async function processMedia(job: Job, asset: Asset, relative: string, signal: AbortSignal, progress: (event: Record<string, unknown>) => void) {
  const parent = `${job.projectId}/media-jobs`;
  await mkdir(storagePath(parent), { recursive: true });
  await verifiedStoragePath(parent);
  // Only remove interrupted attempts of this exact job, after worker lease claim.
  for (const name of await readdir(storagePath(parent))) if (name.startsWith(`${job.id}-`)) await rm(await verifiedStoragePath(`${parent}/${name}`), { recursive: true, force: true });
  await mkdir(storagePath(relative));
  await verifiedStoragePath(relative);
  const input = await verifiedStoragePath(asset.relativePath);
  const resultPath = storagePath(`${relative}/result.json`);
  const common = { input, durationUs: Number(asset.durationUs), result: resultPath, ffmpeg: process.env.FFMPEG_PATH || "ffmpeg", ffprobe: process.env.FFPROBE_PATH || "ffprobe" };
  let transcriptId: string | null = null, protectedWords: Span[] = [];
  const snapshot = JSON.parse(job.inputJson || "null");
  if (job.type === "ANALYZE_SILENCE") {
    const options = silenceOptions(snapshot);
    const transcript = await db.transcript.findFirst({ where: { projectId: job.projectId, assetId: job.assetId }, orderBy: { createdAt: "desc" } });
    if (transcript) { transcriptId = transcript.id; protectedWords = (JSON.parse(transcript.payloadJson) as TranscriptData).segments.flatMap(segment => segment.words); }
    await writeFile(storagePath(`${relative}/plan.json`), JSON.stringify({ ...common, action: "analyze", options }), "utf8");
  } else {
    const document = snapshot.document as NarrationDocument;
    if (document.sourceAssetId !== asset.id || document.durationUs !== Number(asset.durationUs)) throw new Error("Preview source and timeline do not match.");
    const rate = asset.sampleRate || 48_000, channels = asset.channels || 2;
    const bytes = Math.ceil(document.outputDurationUs / 1_000_000 * rate * channels * 3);
    if (bytes > 2 * 1024 ** 3) throw new Error("Lossless previews are limited to 2 GiB. Split this recording.");
    await requireFreeSpace(bytes + 1024 ** 2);
    await writeFile(storagePath(`${relative}/plan.json`), JSON.stringify({ ...common, action: "preview", document, sampleRate: rate, channels, output: storagePath(`${relative}/preview.partial.wav`) }), "utf8");
  }
  await runMedia(storagePath(`${relative}/plan.json`), signal, progress);
  if (signal.aborted) throw new DOMException("Media task cancelled", "AbortError");
  if ((await stat(resultPath)).size > 2 * 1024 ** 2) throw new Error("Media result exceeds the 2 MB limit.");
  const result = JSON.parse(await readFile(resultPath, "utf8"));
  if (job.type === "ANALYZE_SILENCE") {
    if (!Array.isArray(result.silences) || result.silences.length > 10_000 || result.silences.some((s: Span) => !Number.isSafeInteger(s.startUs) || !Number.isSafeInteger(s.endUs) || s.startUs < 0 || s.endUs < s.startUs || s.endUs > Number(asset.durationUs))) throw new Error("Invalid silence detection result.");
    const options = silenceOptions(snapshot);
    const analysis: SilenceAnalysis = { version: 1, sourceAssetId: asset.id, durationUs: Number(asset.durationUs), transcriptId, options, detectedCount: result.silences.length, candidates: suggestCuts(result.silences, Number(asset.durationUs), options, protectedWords) };
    return JSON.stringify(analysis);
  }
  if (!Number.isSafeInteger(result.durationUs) || result.durationUs <= 0) throw new Error("Invalid preview duration.");
  await rename(storagePath(`${relative}/preview.partial.wav`), storagePath(`${relative}/preview.wav`));
  return JSON.stringify({ revision: snapshot.revision, durationUs: result.durationUs, relativePath: `${relative}/preview.wav` });
}
