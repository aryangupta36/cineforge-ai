import path from "node:path";
import { realpath, statfs } from "node:fs/promises";

export class MediaError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export function mediaRoot() {
  // User media is runtime data, never an application build dependency.
  return path.resolve(/* turbopackIgnore: true */ process.env.MEDIA_ROOT || path.join(process.cwd(), "storage", "projects"));
}

export function uploadLimit() {
  const limit = Number(process.env.MAX_UPLOAD_BYTES || 4 * 1024 ** 3);
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 64 * 1024 ** 3) {
    throw new MediaError("MAX_UPLOAD_BYTES must be a positive integer up to 64 GiB. Restart after correcting .env.", 503);
  }
  return limit;
}

export function storagePath(relative: string) {
  const root = mediaRoot();
  const target = path.resolve(root, relative);
  const check = path.relative(root, target);
  if (!check || check.startsWith("..") || path.isAbsolute(check)) {
    throw new MediaError("Invalid media storage path.", 400);
  }
  return target;
}

export async function verifiedStoragePath(relative: string) {
  const target = await realpath(/* turbopackIgnore: true */ storagePath(relative));
  const root = await realpath(/* turbopackIgnore: true */ mediaRoot());
  const check = path.relative(root, target);
  if (!check || check.startsWith("..") || path.isAbsolute(check)) {
    throw new MediaError("The media path is outside local storage.", 403);
  }
  return target;
}

export async function requireFreeSpace(bytes: number) {
  const info = await statfs(mediaRoot(), { bigint: true });
  const free = info.bavail * info.bsize;
  const reserve = 256n * 1024n * 1024n;
  if (free < BigInt(bytes) + reserve) {
    throw new MediaError("Not enough free disk space. Keep at least 256 MB available after this upload.", 507);
  }
}

export function mediaFailure(error: unknown) {
  if (error instanceof MediaError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof Error && error.name === "AbortError") {
    return Response.json({ error: "Upload cancelled or timed out." }, { status: 408 });
  }
  console.error("Media operation failed", error);
  return Response.json({ error: "The local media operation failed. Check disk permissions and server output." }, { status: 500 });
}
