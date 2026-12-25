import type { CaptionDocument } from "./caption-model";
import type { MediaAsset } from "./media-types";
import type { NarrationDocument } from "./narration-model";
import type { JobView, WorkerView } from "./transcription-types";

export class VideoError extends Error { constructor(message: string, public status = 400) { super(message); } }
export const VIDEO_JOB_TYPES = ["GENERATE_EDIT", "PREVIEW_VIDEO", "EXPORT_VIDEO"];
export const VIDEO_FPS = [24, 25, 30, 50, 60];
export const MOTIONS = ["none", "zoom-in", "zoom-out", "pan-left", "pan-right"] as const;
export type Motion = typeof MOTIONS[number];
export type Shot = { id: string; assetId: string; inUs: number; outUs: number; frames: number; motion: Motion; transition: "cut" | "fadeblack" };
export type MusicSettings = { assetId: string | null; volumeDb: number; ducking: boolean; fadeInMs: number; fadeOutMs: number };
export type VideoDocument = {
  version: 1; sourceAssetId: string; fps: number; narrationRevision: number | null; narration: NarrationDocument;
  clips: Shot[]; music: MusicSettings; burnCaptions: boolean; transitionMs: number; grade: "natural" | "cinematic" | "warm";
};
export type GenerateOptions = { removeSilence: boolean; useSavedCuts: boolean; detectScenes: boolean; animate: boolean; shotSeconds: number; shortage: "repeat" | "freeze" | "error"; transition: "cut" | "fadeblack"; language: string };
export type RenderSource = { id: string; kind: string; relativePath: string; durationUs: number; sampleRate: number | null; channels: number | null };
export type RenderSnapshot = { version: 1; document: VideoDocument; timelineRevision: number; captionRevision: number | null; captions: CaptionDocument | null; sources: RenderSource[]; fingerprint: string };
export type RenderArtifact = { relativePath: string; width: number; height: number; fps: number; durationUs: number; sizeBytes: number; timelineRevision: number; captionRevision: number | null; fingerprint: string; kind: "preview" | "export" };
export type VideoJobView = JobView & { type: string; artifact: Omit<RenderArtifact, "relativePath"> | null; current: boolean };
export type VideoView = { projectId: string; assets: MediaAsset[]; revision: number; timeline: { revision: number; document: VideoDocument } | null; captionRevision: number | null; narrationRevision: number | null; stale: boolean; jobs: VideoJobView[]; worker: WorkerView };

export const DEFAULT_GENERATE_OPTIONS: GenerateOptions = { removeSilence: true, useSavedCuts: true, detectScenes: true, animate: true, shotSeconds: 4, shortage: "repeat", transition: "fadeblack", language: "auto" };
export function identityNarration(sourceAssetId: string, durationUs: number): NarrationDocument {
  return { version: 1, sourceAssetId, durationUs, analysisJobId: "original", selectedIds: [], cuts: [], segments: [{ startUs: 0, endUs: durationUs, outputStartUs: 0 }], outputDurationUs: durationUs };
}
export const targetFrames = (document: VideoDocument) => Math.ceil(document.narration.outputDurationUs * document.fps / 1_000_000);
export const coverageFrames = (document: VideoDocument) => document.clips.reduce((total, clip) => total + clip.frames, 0);
export const frameSeconds = (frames: number, fps: number) => (frames / fps).toFixed(6);

const object = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new VideoError("Send video settings as an object.");
  return value as Record<string, unknown>;
};
const integer = (value: unknown, min: number, max: number, label: string) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new VideoError(`${label} must be an integer between ${min} and ${max}.`);
  return value;
};
const bool = (value: unknown, label: string) => { if (typeof value !== "boolean") throw new VideoError(`${label} must be enabled or disabled.`); return value; };
const choice = <T extends string>(value: unknown, choices: readonly T[], label: string): T => { if (typeof value !== "string" || !choices.includes(value as T)) throw new VideoError(`Choose a supported ${label}.`); return value as T; };
export function generateOptions(value: unknown): GenerateOptions {
  const input = object(value);
  return { removeSilence: bool(input.removeSilence, "Silence editing"), useSavedCuts: bool(input.useSavedCuts, "Saved cuts"), detectScenes: bool(input.detectScenes, "Scene detection"), animate: bool(input.animate, "Motion"), shotSeconds: integer(input.shotSeconds, 1, 30, "Shot length"), shortage: choice(input.shortage, ["repeat", "freeze", "error"], "footage policy"), transition: choice(input.transition, ["cut", "fadeblack"], "transition"), language: typeof input.language === "string" ? input.language : "auto" };
}

export function parseVideoDocument(value: unknown, saved: VideoDocument, assets: MediaAsset[]): VideoDocument {
  const input = object(value);
  // Narration mapping is derived by the server, never accepted from an edit form.
  if (input.version !== 1 || input.sourceAssetId !== saved.sourceAssetId || JSON.stringify(input.narration) !== JSON.stringify(saved.narration) || input.narrationRevision !== saved.narrationRevision) throw new VideoError("Narration changed. Regenerate the timeline using saved silence cuts.");
  const fps = integer(input.fps, 24, 60, "Frame rate");
  if (!VIDEO_FPS.includes(fps)) throw new VideoError("Choose 24, 25, 30, 50 or 60 FPS.");
  if (!Array.isArray(input.clips) || input.clips.length > 500) throw new VideoError("Use at most 500 timeline clips.");
  const ids = new Set<string>();
  const clips = input.clips.map(value => {
    const clip = object(value), asset = assets.find(asset => asset.id === clip.assetId && asset.kind === "VIDEO");
    if (!asset) throw new VideoError("A timeline clip is missing from this project.", 409);
    if (typeof clip.id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(clip.id) || ids.has(clip.id)) throw new VideoError("Every timeline clip needs a unique ID.");
    ids.add(clip.id);
    const inUs = integer(clip.inUs, 0, Math.round(asset.durationSeconds * 1_000_000) - 1, "Clip in point");
    const outUs = integer(clip.outUs, inUs + 1, Math.round(asset.durationSeconds * 1_000_000), "Clip out point");
    return { id: clip.id, assetId: asset.id, inUs, outUs, frames: integer(clip.frames, 1, fps * 12 * 3600, "Clip frames"), motion: choice(clip.motion, MOTIONS, "motion"), transition: choice(clip.transition, ["cut", "fadeblack"], "transition") };
  });
  if (clips.reduce((sum, clip) => sum + clip.frames, 0) > fps * 12 * 3600) throw new VideoError("The footage timeline cannot exceed 12 hours.");
  const music = object(input.music);
  if (music.assetId !== null && !assets.some(asset => asset.id === music.assetId && asset.kind === "MUSIC")) throw new VideoError("Choose background music imported in this project.");
  return { version: 1, sourceAssetId: saved.sourceAssetId, fps, narrationRevision: saved.narrationRevision, narration: saved.narration, clips,
    music: { assetId: music.assetId as string | null, volumeDb: integer(music.volumeDb, -40, 0, "Music dB"), ducking: bool(music.ducking, "Ducking"), fadeInMs: integer(music.fadeInMs, 0, 10_000, "Music fade in"), fadeOutMs: integer(music.fadeOutMs, 0, 10_000, "Music fade out") },
    burnCaptions: bool(input.burnCaptions, "Captions"), transitionMs: integer(input.transitionMs, 100, 1000, "Transition duration"), grade: choice(input.grade, ["natural", "cinematic", "warm"], "colour grade") };
}

export function arrangeFootage(assets: MediaAsset[], narration: NarrationDocument, fps: number, options: GenerateOptions, sceneCuts: Record<string, number[]> = {}, pauseUs: number[] = []): Shot[] {
  const videos = assets.filter(asset => asset.kind === "VIDEO");
  if (!videos.length) throw new VideoError("Import at least one video clip.", 422);
  const ranges = videos.flatMap(asset => {
    const end = Math.round(asset.durationSeconds * 1_000_000);
    const boundaries = [...new Set([0, ...(sceneCuts[asset.id] || []).filter(point => Number.isSafeInteger(point) && point > 0 && point < end), end])].sort((a, b) => a - b);
    return boundaries.slice(0, -1).map((start, index) => ({ assetId: asset.id, start, end: boundaries[index + 1] })).filter(range => range.end - range.start >= 1_000_000 / fps);
  });
  if (!ranges.length) throw new VideoError("Footage is shorter than one output frame.", 422);
  const frames = Math.ceil(narration.outputDurationUs * fps / 1_000_000), result: Shot[] = [];
  const pauses = [...pauseUs, ...narration.segments.slice(1).map(segment => segment.outputStartUs)].map(us => Math.round(us * fps / 1_000_000)).sort((a, b) => a - b);
  let output = 0, index = 0, cursor = ranges[0].start;
  while (output < frames) {
    if (result.length >= 500) throw new VideoError("This edit needs more than 500 clips. Increase shot length or split the project.", 422);
    if (index >= ranges.length) {
      if (options.shortage === "error") throw new VideoError("Footage is shorter than narration. Choose repeat or freeze, or import more footage.", 422);
      if (options.shortage === "freeze") { const last = result.at(-1)!; last.frames += frames - output; break; }
      index = 0; cursor = ranges[0].start;
    }
    const range = ranges[index];
    const available = Math.max(0, Math.floor((range.end - cursor) * fps / 1_000_000));
    if (!available) { index++; cursor = ranges[index]?.start ?? 0; continue; }
    let take = Math.min(options.shotSeconds * fps, available, frames - output);
    const nearPause = pauses.filter(frame => frame >= output + Math.min(fps, take) && frame <= output + take && Math.abs(frame - output - take) <= fps).at(-1);
    if (nearPause) take = nearPause - output;
    const outUs = Math.min(range.end, cursor + Math.round(take * 1_000_000 / fps));
    result.push({ id: `shot-${result.length + 1}`, assetId: range.assetId, inUs: cursor, outUs, frames: take, motion: options.animate ? MOTIONS[1 + result.length % 4] : "none", transition: result.length ? options.transition : "cut" });
    output += take; cursor = outUs;
    if (range.end - cursor < 1_000_000 / fps) { index++; cursor = ranges[index]?.start ?? 0; }
  }
  return result;
}

export function usedShots(document: VideoDocument): Shot[] {
  let remaining = targetFrames(document);
  const shots: Shot[] = [];
  for (const clip of document.clips) { if (remaining <= 0) break; const frames = Math.min(clip.frames, remaining); shots.push({ ...clip, frames }); remaining -= frames; }
  if (remaining > 0) throw new VideoError(`Footage is ${(remaining / document.fps).toFixed(2)} seconds short. Add clips or extend a final freeze frame.`, 422);
  return shots;
}
