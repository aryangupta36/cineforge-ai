import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { publicAsset } from "./media-types";
import { probeMedia, uploadDescription } from "./media-probe";
import { MediaError, requireFreeSpace, storagePath, uploadLimit, verifiedStoragePath } from "./media-storage";

const uploadState = globalThis as unknown as { cineforgeUploads?: number };

export async function receiveUpload(request: Request, projectId: string) {
  const url = new URL(request.url);
  const description = uploadDescription(url.searchParams.get("kind"), url.searchParams.get("name"));
  if (!await db.project.findUnique({ where: { id: projectId } })) throw new MediaError("Project not found.", 404);
  const slotKey = description.kind === "VIDEO" ? null : description.kind;
  if (slotKey && await db.asset.findFirst({ where: { projectId, slotKey, removedAt: null } })) {
    throw new MediaError(`This project already has ${description.kind === "VOICEOVER" ? "a voiceover" : "music"}. Remove it from the project before importing a replacement.`, 409);
  }
  const limit = uploadLimit();
  const lengthHeader = request.headers.get("content-length");
  const expectedLength = lengthHeader === null ? null : Number(lengthHeader);
  if (expectedLength !== null && (!Number.isSafeInteger(expectedLength) || expectedLength <= 0)) throw new MediaError("Choose a non-empty media file.", 400);
  if (expectedLength !== null && expectedLength > limit) throw new MediaError(`This file exceeds the ${Math.floor(limit / 1024 ** 2)} MB upload limit.`, 413);
  if (!request.body) throw new MediaError("No media file was received.", 400);
  if ((uploadState.cineforgeUploads || 0) >= 2) throw new MediaError("Two files are already uploading. Wait for them to finish and retry.", 429);
  uploadState.cineforgeUploads = (uploadState.cineforgeUploads || 0) + 1;
  let temporary: string | undefined;
  let destination: string | undefined;
  let saved = false;
  try {
    const id = randomUUID();
    const relativePath = `${projectId}/originals/${id}${description.extension}`;
    destination = storagePath(relativePath);
    await mkdir(path.dirname(destination), { recursive: true });
    // Resolve the directory before writing, including junction/symlink containment.
    await verifiedStoragePath(`${projectId}/originals`);
    await requireFreeSpace(expectedLength || 0);
    temporary = `${destination}.uploading`;
    let size = 0;
    let lastSpaceCheck = 0;
    await pipeline(
      Readable.fromWeb(request.body as import("node:stream/web").ReadableStream),
      async function* (source) {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > limit) throw new MediaError("The uploaded file exceeded the configured size limit.", 413);
          if (size - lastSpaceCheck >= 64 * 1024 ** 2) {
            await requireFreeSpace(chunk.length);
            lastSpaceCheck = size;
          }
          yield chunk;
        }
      },
      createWriteStream(temporary, { flags: "wx" }),
      { signal: AbortSignal.any([request.signal, AbortSignal.timeout(30 * 60_000)]) },
    );
    if (!size || (expectedLength !== null && size !== expectedLength)) throw new MediaError("The file transfer was incomplete. Please retry.", 400);
    const metadata = await probeMedia(temporary, description.extension, description.kind);
    if (request.signal.aborted) throw new DOMException("Upload cancelled", "AbortError");
    await rename(temporary, destination);
    const asset = await db.$transaction(async tx => {
      const created = await tx.asset.create({ data: {
        id, projectId, kind: description.kind, slotKey, originalName: description.originalName,
        relativePath, mimeType: description.mimeType, sizeBytes: BigInt(size), ...metadata,
      } });
      await tx.project.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
      return created;
    });
    saved = true;
    return publicAsset(asset);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new MediaError("Another upload filled this audio slot. Refresh the project before retrying.", 409);
    }
    throw error;
  } finally {
    uploadState.cineforgeUploads = Math.max(0, (uploadState.cineforgeUploads || 1) - 1);
    if (!saved) {
      for (const file of [temporary, destination]) {
        if (file) await rm(file, { force: true }).catch(error => console.error("Unable to clean up an incomplete upload", error));
      }
    }
  }
}
