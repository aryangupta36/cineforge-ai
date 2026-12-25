import { db } from "@/lib/db";
import { mediaFailure } from "@/lib/media-storage";
import { jobView } from "@/lib/transcription-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; jobId: string }> }) {
  try {
    const { id, jobId } = await params;
    const job = await db.job.findFirst({ where: { id: jobId, projectId: id } });
    return job ? Response.json(jobView(job)) : Response.json({ error: "Job not found." }, { status: 404 });
  } catch (error) { return mediaFailure(error); }
}
