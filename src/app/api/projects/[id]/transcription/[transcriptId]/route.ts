import { db } from "@/lib/db";
import { mediaFailure } from "@/lib/media-storage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; transcriptId: string }> }) {
  try {
    const { id, transcriptId } = await params;
    const transcript = await db.transcript.findFirst({ where: { id: transcriptId, projectId: id, asset: { removedAt: null, kind: "VOICEOVER" } }, select: { payloadJson: true } });
    if (!transcript) return Response.json({ error: "Transcript not found." }, { status: 404 });
    return new Response(transcript.payloadJson, { headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": 'attachment; filename="cineforge-transcript.json"', "Cache-Control": "private, no-store" } });
  } catch (error) { return mediaFailure(error); }
}
