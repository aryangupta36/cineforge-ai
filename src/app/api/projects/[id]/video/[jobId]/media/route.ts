import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { db } from "@/lib/db";
import { byteRange } from "@/lib/media-range";
import { verifiedStoragePath } from "@/lib/media-storage";
import { VIDEO_JOB_TYPES, VideoError, type RenderArtifact } from "@/lib/video-model";
import { videoFailure } from "@/lib/video-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; jobId: string }> };
async function serve(request: Request, { params }: Context, head: boolean) {
  try {
    const { id, jobId } = await params;
    const job = await db.job.findFirst({ where: { id: jobId, projectId: id, type: { in: VIDEO_JOB_TYPES }, status: "COMPLETED" } });
    if (!job?.outputJson) throw new VideoError("Rendered video not found.", 404);
    const artifact = JSON.parse(job.outputJson) as RenderArtifact;
    let file: string;
    try { file = await verifiedStoragePath(artifact.relativePath); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new VideoError("The rendered file is missing. Render again.", 404); throw error; }
    const info = await stat(file);
    if (!info.isFile()) throw new VideoError("Rendered video not found.", 404);
    const headers = new Headers({ "Content-Type": "video/mp4", "Content-Length": String(info.size), "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    if (new URL(request.url).searchParams.get("download") === "1") headers.set("Content-Disposition", `attachment; filename="cineforge-${artifact.kind}-${artifact.timelineRevision}.mp4"`);
    let range: { start: number; end: number } | undefined;
    if (!head && request.headers.has("range")) {
      try { range = byteRange(request.headers.get("range")!, info.size); }
      catch { headers.set("Content-Range", `bytes */${info.size}`); headers.set("Content-Length", "0"); return new Response(null, { status: 416, headers }); }
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`); headers.set("Content-Length", String(range.end - range.start + 1));
    }
    if (head) return new Response(null, { headers });
    return new Response(Readable.toWeb(createReadStream(file, { ...range, signal: request.signal })) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers });
  } catch (error) { return videoFailure(error); }
}
export const GET = (request: Request, context: Context) => serve(request, context, false);
export const HEAD = (request: Request, context: Context) => serve(request, context, true);
