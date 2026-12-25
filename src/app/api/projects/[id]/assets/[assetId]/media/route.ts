import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { db } from "@/lib/db";
import { byteRange, downloadDisposition } from "@/lib/media-range";
import { MediaError, mediaFailure, verifiedStoragePath } from "@/lib/media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; assetId: string }> };

async function serve(request: Request, { params }: Context, head: boolean) {
  const { id, assetId } = await params;
  try {
    const asset = await db.asset.findFirst({ where: { id: assetId, projectId: id, removedAt: null } });
    if (!asset) throw new MediaError("Media not found.", 404);
    let file: string;
    try { file = await verifiedStoragePath(asset.relativePath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new MediaError("The imported file is missing from local storage.", 404);
      throw error;
    }
    const info = await stat(file);
    if (!info.isFile()) throw new MediaError("Media not found.", 404);
    const etag = `"${asset.id}-${info.size}"`;
    const headers = new Headers({
      "Content-Type": asset.mimeType, "Content-Length": String(info.size),
      "Accept-Ranges": "bytes", "Cache-Control": "private, no-cache",
      "ETag": etag, "X-Content-Type-Options": "nosniff",
    });
    if (new URL(request.url).searchParams.get("download") === "1") headers.set("Content-Disposition", downloadDisposition(asset.originalName));
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    let range: { start: number; end: number } | undefined;
    const rangeHeader = request.headers.get("range");
    const ifRange = request.headers.get("if-range");
    if (!head && rangeHeader && (!ifRange || ifRange === etag)) {
      try { range = byteRange(rangeHeader, info.size); }
      catch {
        headers.set("Content-Range", `bytes */${info.size}`);
        headers.set("Content-Length", "0");
        return new Response(null, { status: 416, headers });
      }
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`);
      headers.set("Content-Length", String(range.end - range.start + 1));
    }
    if (head) return new Response(null, { headers });
    const stream = createReadStream(file, { ...range, signal: request.signal });
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers });
  } catch (error) { return mediaFailure(error); }
}

export const GET = (request: Request, context: Context) => serve(request, context, false);
export const HEAD = (request: Request, context: Context) => serve(request, context, true);
