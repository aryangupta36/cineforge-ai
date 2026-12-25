import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, rename, stat, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { exportAss } from "../src/lib/caption-export";
import { shotFilter, mixFilter } from "../src/lib/video-filters";
import { frameSeconds, targetFrames, usedShots, type RenderArtifact, type RenderSnapshot } from "../src/lib/video-model";
import { requireFreeSpace, storagePath, verifiedStoragePath } from "../src/lib/media-storage";
import { runMedia } from "./run-media";

export type Progress = (event: Record<string, unknown>) => void;
export async function prepareVideoDirectory(projectId: string, jobId: string, relative: string) {
  const parent = `${projectId}/media-jobs`;
  await mkdir(storagePath(parent), { recursive: true }); await verifiedStoragePath(parent);
  for (const name of await readdir(storagePath(parent))) if (name.startsWith(`${jobId}-`)) await rm(await verifiedStoragePath(`${parent}/${name}`), { recursive: true, force: true });
  await mkdir(storagePath(relative)); await verifiedStoragePath(relative);
}

export async function mediaStep(relative: string, plan: Record<string, unknown>, signal: AbortSignal, onEvent: Progress) {
  if (signal.aborted) throw new DOMException("Render cancelled", "AbortError");
  const request = `${relative}/step.json`, result = `${relative}/step-result.json`;
  await writeFile(storagePath(request), JSON.stringify({ ffmpeg: process.env.FFMPEG_PATH || "ffmpeg", ffprobe: process.env.FFPROBE_PATH || "ffprobe", result: storagePath(result), ...plan }), "utf8");
  await runMedia(storagePath(request), signal, onEvent);
  if (signal.aborted) throw new DOMException("Render cancelled", "AbortError");
  if ((await stat(storagePath(result))).size > 2 * 1024 ** 2) throw new Error("Media result exceeds 2 MB.");
  return JSON.parse(await readFile(storagePath(result), "utf8")) as Record<string, unknown>;
}

export async function verifyVideo(file: string, snapshot: RenderSnapshot, width: number, height: number) {
  const { stdout } = await promisify(execFile)(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,duration,nb_frames,sample_rate", "-of", "json", file], { windowsHide: true, timeout: 30_000, maxBuffer: 1024 ** 2 });
  const info = JSON.parse(stdout) as { format: { duration: string }; streams: { codec_type: string; codec_name: string; width?: number; height?: number; pix_fmt?: string; avg_frame_rate?: string; duration?: string; nb_frames?: string; sample_rate?: string }[] };
  const video = info.streams.find(stream => stream.codec_type === "video"), audio = info.streams.find(stream => stream.codec_type === "audio");
  const fps = snapshot.document.fps, frames = targetFrames(snapshot.document), expected = frames / fps;
  const [n, d] = (video?.avg_frame_rate || "0/1").split("/").map(Number);
  if (!video || video.codec_name !== "h264" || video.width !== width || video.height !== height || video.pix_fmt !== "yuv420p" || Math.abs(n / d - fps) > .001 || Number(video.nb_frames) !== frames) throw new Error("Rendered video failed resolution, codec, FPS or frame-count verification.");
  if (!audio || audio.codec_name !== "aac" || audio.sample_rate !== "48000") throw new Error("Rendered video failed AAC audio verification.");
  if (Math.abs(Number(info.format.duration) - expected) > .12 || Math.abs(Number(video.duration) - Number(audio.duration)) > 1 / fps + .06) throw new Error("Rendered video failed duration or audio/video synchronization checks.");
  return { durationUs: Math.round(Number(info.format.duration) * 1_000_000), sizeBytes: (await stat(file)).size };
}

export async function renderVideoSnapshot(snapshot: RenderSnapshot, relative: string, kind: "preview" | "export", signal: AbortSignal, onEvent: Progress): Promise<RenderArtifact> {
  const document = snapshot.document, shots = usedShots(document), width = kind === "export" ? 1920 : 640, height = kind === "export" ? 1080 : 360;
  const seconds = document.narration.outputDurationUs / 1_000_000, fps = document.fps;
  // One current clip plus joined video, final video, and PCM narration. The
  // sequential compiler keeps decoder/filter memory independent of clip count.
  const voice = snapshot.sources.find(source => source.id === document.sourceAssetId);
  if (!voice) throw new Error("The render snapshot has no narration source.");
  const pcmBytes = Math.ceil(seconds * (voice.sampleRate || 48_000) * (voice.channels || 2) * 3);
  if (pcmBytes > 2 * 1024 ** 3) throw new Error("The narration intermediate exceeds 2 GiB. Split the recording into smaller projects.");
  await requireFreeSpace(pcmBytes + Math.ceil(seconds * (kind === "export" ? 5_000_000 : 600_000)) + 32 * 1024 ** 2);
  const cwd = await verifiedStoragePath(relative);
  const run = async (args: string[], stage: string, start: number, span: number, duration: number) => {
    await mediaStep(relative, { action: "command", args, cwd, stage }, signal, event => {
      if (event.type === "progress" && typeof event.processedUs === "number") onEvent({ type: "progress", percent: start + Math.min(1, event.processedUs / Math.max(1, duration * 1_000_000)) * span });
      else onEvent(event);
    });
  };
  const voiceInput = await verifiedStoragePath(voice.relativePath);
  await mediaStep(relative, { action: "preview", input: voiceInput, output: storagePath(`${relative}/narration.wav`), document: document.narration, sampleRate: voice.sampleRate || 48_000, channels: voice.channels || 2 }, signal, event => {
    if (event.type === "progress" && typeof event.processedUs === "number") onEvent({ type: "progress", percent: Math.min(5, event.processedUs / voice.durationUs * 5) }); else onEvent(event);
  });
  const names: string[] = [];
  let completedFrames = 0;
  for (const [index, shot] of shots.entries()) {
    const source = snapshot.sources.find(source => source.id === shot.assetId && source.kind === "VIDEO");
    if (!source) throw new Error("A footage source is missing from the render snapshot.");
    const input = await verifiedStoragePath(source.relativePath);
    const name = `shot-${String(index).padStart(4, "0")}.mp4`;
    const duration = Math.min((shot.outUs - shot.inUs) / 1_000_000, shot.frames / fps);
    await run(["-v", "warning", "-threads", "2", "-protocol_whitelist", "file", "-ss", (shot.inUs / 1_000_000).toFixed(6), "-t", duration.toFixed(6), "-i", input, "-map", "0:v:0", "-an", "-vf", shotFilter(shot, document, width, height, shots[index + 1]?.transition === "fadeblack"), "-frames:v", String(shot.frames), "-c:v", "libx264", "-preset", kind === "preview" ? "ultrafast" : "veryfast", "-crf", kind === "preview" ? "23" : "18", "-pix_fmt", "yuv420p", "-threads", "2", "-video_track_timescale", String(fps * 1000), name], `Rendering shot ${index + 1} of ${shots.length}`, 5 + completedFrames / targetFrames(document) * 60, shot.frames / targetFrames(document) * 60, shot.frames / fps);
    names.push(name); completedFrames += shot.frames;
  }
  await writeFile(storagePath(`${relative}/shots.txt`), names.map(name => `file '${name}'`).join("\n") + "\n", "utf8");
  await run(["-v", "warning", "-f", "concat", "-safe", "1", "-protocol_whitelist", "file", "-i", "shots.txt", "-map", "0:v:0", "-c", "copy", "joined.mp4"], "Assembling the video timeline", 65, 3, targetFrames(document) / fps);
  // Normalized clips have identical streams; concatenation needs no giant graph.
  for (const name of names) await rm(storagePath(`${relative}/${name}`), { force: true });
  if (snapshot.captions) await writeFile(storagePath(`${relative}/captions.ass`), exportAss(snapshot.captions), "utf8");
  const args = ["-v", "warning", "-threads", "2", "-i", "joined.mp4", "-threads", "2", "-i", "narration.wav"];
  if (document.music.assetId) {
    const music = snapshot.sources.find(source => source.id === document.music.assetId && source.kind === "MUSIC");
    if (!music) throw new Error("Background music is missing from this render.");
    args.push("-stream_loop", "-1", "-threads", "2", "-i", await verifiedStoragePath(music.relativePath));
  }
  args.push("-filter_complex", mixFilter(document), "-map", "0:v:0", "-map", "[audio]");
  if (snapshot.captions) args.push("-vf", "subtitles=filename=captions.ass", "-c:v", "libx264", "-preset", kind === "preview" ? "ultrafast" : "veryfast", "-crf", kind === "preview" ? "23" : "18", "-pix_fmt", "yuv420p", "-threads", "2");
  else args.push("-c:v", "copy");
  args.push("-c:a", "aac", "-b:a", "320k", "-ar", "48000", "-t", frameSeconds(targetFrames(document), fps), "-movflags", "+faststart", "-map_metadata", "-1", "video.partial.mp4");
  await run(args, document.music.assetId ? "Mixing narration and ducked music; adding captions" : "Adding narration and captions", 68, 29, targetFrames(document) / fps);
  onEvent({ type: "stage", stage: "Verifying MP4 streams and synchronization" });
  const verified = await verifyVideo(storagePath(`${relative}/video.partial.mp4`), snapshot, width, height);
  if (signal.aborted) throw new DOMException("Render cancelled", "AbortError");
  await rename(storagePath(`${relative}/video.partial.mp4`), storagePath(`${relative}/video.mp4`));
  // Only the verified MP4 and its caption snapshot need to survive this attempt.
  for (const name of ["joined.mp4", "narration.wav", "shots.txt", "step.json", "step-result.json"]) await rm(storagePath(`${relative}/${name}`), { force: true });
  return { ...verified, relativePath: `${relative}/video.mp4`, width, height, fps, timelineRevision: snapshot.timelineRevision, captionRevision: snapshot.captionRevision, fingerprint: snapshot.fingerprint, kind };
}
