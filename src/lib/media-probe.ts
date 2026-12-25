import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import type { AssetKind } from "./media-types";
import { ASSET_KINDS } from "./media-types";
import { MediaError } from "./media-storage";

const execute = promisify(execFile);

export function uploadDescription(kind: string | null, name: string | null) {
  if (!(ASSET_KINDS as readonly (string | null)[]).includes(kind)) throw new MediaError("Choose voiceover, video, or music.", 400);
  if (!name || name.length > 255 || name === "." || name === ".." || /[\\/\u0000-\u001f\u007f]/.test(name)) {
    throw new MediaError("Choose a file with a valid filename (up to 255 characters, without directory paths).", 400);
  }
  const extension = path.extname(name).toLowerCase();
  const video = kind === "VIDEO";
  if (!(video ? [".mp4", ".mov"] : [".mp3", ".wav"]).includes(extension)) {
    throw new MediaError(video ? "Video clips must be MP4 or MOV files." : "Voiceover and music must be MP3 or WAV files.", 415);
  }
  const mimeType = ({ ".mp4": "video/mp4", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav" })[extension]!;
  return { kind: kind as AssetKind, originalName: name, extension, mimeType };
}

type ProbeStream = {
  codec_type?: string; codec_name?: string; duration?: string;
  width?: number; height?: number; avg_frame_rate?: string;
  sample_rate?: string; channels?: number; disposition?: { attached_pic?: number };
};

export async function probeMedia(file: string, extension: string, kind: AssetKind) {
  let stdout: string;
  try {
    ({ stdout } = await execute(process.env.FFPROBE_PATH || "ffprobe", [
      "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov,mp3,wav",
      "-probesize", "10000000", "-analyzeduration", "10000000",
      "-show_entries", "format=format_name,duration:stream=codec_type,codec_name,duration,width,height,avg_frame_rate,sample_rate,channels:stream_disposition=attached_pic",
      "-of", "json", file,
    ], { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 }));
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean };
    if (failure.code === "ENOENT") throw new MediaError("FFprobe is not available. Set FFPROBE_PATH or add it to PATH, then restart.", 503);
    if (failure.killed) throw new MediaError("Media validation timed out. Try a smaller file or check that the recording is complete.", 422);
    throw new MediaError("FFprobe could not read this file. It may be corrupt, incomplete, or an unsupported media container.", 422);
  }
  const probe = JSON.parse(stdout) as { format?: { format_name?: string; duration?: string }; streams?: ProbeStream[] };
  const streams = probe.streams || [];
  const video = streams.find(stream => stream.codec_type === "video" && !stream.disposition?.attached_pic);
  const audio = streams.find(stream => stream.codec_type === "audio");
  const formats = (probe.format?.format_name || "").split(",");
  const expected = extension === ".mp3" ? "mp3" : extension === ".wav" ? "wav" : "mov";
  if (!formats.includes(expected)) throw new MediaError("The file contents do not match its extension.", 422);
  if (kind === "VIDEO" ? !video : !audio || Boolean(video)) {
    throw new MediaError(kind === "VIDEO" ? "The clip does not contain a video stream." : "Choose an audio recording containing an audio stream and no video.", 422);
  }
  const duration = Number(probe.format?.duration || video?.duration || audio?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 12 * 3600) {
    throw new MediaError("Media must have a readable duration between zero and 12 hours.", 422);
  }
  const [numerator, denominator] = (video?.avg_frame_rate || "0/1").split("/").map(Number);
  const fps = denominator ? numerator / denominator : 0;
  if (kind === "VIDEO" && (!video?.width || !video.height || !Number.isFinite(fps) || fps <= 0)) {
    throw new MediaError("The video dimensions or frame rate could not be read.", 422);
  }
  return {
    durationUs: BigInt(Math.round(duration * 1_000_000)),
    width: video?.width ?? null, height: video?.height ?? null,
    fps: fps > 0 && Number.isFinite(fps) ? fps : null,
    videoCodec: video?.codec_name ?? null, audioCodec: audio?.codec_name ?? null,
    sampleRate: audio?.sample_rate ? Number(audio.sample_rate) : null,
    channels: audio?.channels ?? null,
  };
}
