import type { Asset } from "@prisma/client";

export const ASSET_KINDS = ["VOICEOVER", "VIDEO", "MUSIC"] as const;
export type AssetKind = typeof ASSET_KINDS[number];

export type MediaAsset = {
  id: string;
  projectId: string;
  kind: AssetKind;
  originalName: string;
  mimeType: string;
  sizeBytes: string;
  durationSeconds: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  sampleRate: number | null;
  channels: number | null;
  createdAt: string;
};

export function publicAsset(asset: Asset): MediaAsset {
  return {
    id: asset.id, projectId: asset.projectId, kind: asset.kind as AssetKind,
    originalName: asset.originalName, mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes.toString(), durationSeconds: Number(asset.durationUs) / 1_000_000,
    width: asset.width, height: asset.height, fps: asset.fps,
    videoCodec: asset.videoCodec, audioCodec: asset.audioCodec,
    sampleRate: asset.sampleRate, channels: asset.channels,
    createdAt: asset.createdAt.toISOString(),
  };
}

export function formatDuration(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  return `${hours ? `${hours}:` : ""}${hours ? String(minutes).padStart(2, "0") : minutes}:${String(whole % 60).padStart(2, "0")}`;
}

export function formatBytes(bytes: string | number) {
  const value = Number(bytes);
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(value / 1024))} KB`;
}
