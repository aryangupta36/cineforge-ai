import { captionFailure, captionView } from "@/lib/caption-service";
import { CaptionError } from "@/lib/caption-model";
import { exportAss, exportSrt } from "@/lib/caption-export";
import { db } from "@/lib/db";
import { remapCaptions, type NarrationDocument } from "@/lib/narration-model";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const view = await captionView((await params).id);
    if (!view.track) throw new CaptionError("No saved captions are available for the current voiceover.", 404);
    const query = new URL(request.url).searchParams;
    const format = query.get("format");
    if (format !== "srt" && format !== "ass") throw new CaptionError("Choose SRT or ASS export.");
    if (query.has("revision") && Number(query.get("revision")) !== view.track.revision) throw new CaptionError("Saved captions changed. Reload before downloading.", 409);
    let document = view.track.document;
    if (query.has("timeline") && !["original", "edited"].includes(query.get("timeline")!)) throw new CaptionError("Choose the original or edited timeline.");
    if (query.get("timeline") === "edited") {
      const edit = await db.narrationEdit.findUnique({ where: { projectId: view.projectId } });
      if (!edit) throw new CaptionError("Save narration cut choices first.", 404);
      if (!query.has("editRevision") || Number(query.get("editRevision")) !== edit.revision) throw new CaptionError("Cut choices changed. Reload before downloading subtitles.", 409);
      try { document = remapCaptions(document, JSON.parse(edit.payloadJson) as NarrationDocument); }
      catch { throw new CaptionError("Captions and cuts must use the same recording.", 409); }
    }
    return new Response(format === "srt" ? exportSrt(document) : exportAss(document), { headers: {
      "Content-Type": format === "srt" ? "application/x-subrip; charset=utf-8" : "text/x-ssa; charset=utf-8",
      "Content-Disposition": `attachment; filename="cineforge-captions.${format}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) { return captionFailure(error); }
}
