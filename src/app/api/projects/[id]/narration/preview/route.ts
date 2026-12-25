import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { db } from "@/lib/db";
import { byteRange } from "@/lib/media-range";
import { verifiedStoragePath } from "@/lib/media-storage";
import { NarrationError } from "@/lib/narration-model";
import { narrationFailure } from "@/lib/narration-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
async function serve(request: Request, { params }: Context, head: boolean) {
  try {
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    const edit = await db.narrationEdit.findUnique({ where: { projectId: id }, include: { asset: { select: { removedAt: true } } } });
    if (!edit || edit.asset.removedAt) throw new NarrationError("No narration preview is available for this voiceover.", 404);
    if (Number(query.get("revision")) !== edit.revision) throw new NarrationError("Saved cuts changed. Render or reload the current preview.", 409);
    const job = await db.job.findFirst({ where: { id: query.get("job") || "", projectId: id, assetId: edit.assetId, type: "PREVIEW_NARRATION", status: "COMPLETED" } });
    if (!job?.outputJson) throw new NarrationError("Preview not found.", 404);
    const result = JSON.parse(job.outputJson) as { revision: number; relativePath: string };
    if (result.revision !== edit.revision) throw new NarrationError("This preview belongs to older cut choices.", 409);
    let file: string;
    try { file = await verifiedStoragePath(result.relativePath); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new NarrationError("The preview file is missing. Render it again.", 404); throw error; }
    const info = await stat(file);
    if (!info.isFile()) throw new NarrationError("Preview not found.", 404);
    const headers = new Headers({ "Content-Type": "audio/wav", "Content-Length": String(info.size), "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    if (query.get("download") === "1") headers.set("Content-Disposition", 'attachment; filename="cineforge-edited-narration.wav"');
    let range: { start: number; end: number } | undefined;
    if (!head && request.headers.has("range")) {
      try { range = byteRange(request.headers.get("range")!, info.size); }
      catch { headers.set("Content-Range", `bytes */${info.size}`); headers.set("Content-Length", "0"); return new Response(null, { status: 416, headers }); }
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`); headers.set("Content-Length", String(range.end - range.start + 1));
    }
    if (head) return new Response(null, { headers });
    return new Response(Readable.toWeb(createReadStream(file, { ...range, signal: request.signal })) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers });
  } catch (error) { return narrationFailure(error); }
}
export const GET = (request: Request, context: Context) => serve(request, context, false);
export const HEAD = (request: Request, context: Context) => serve(request, context, true);
