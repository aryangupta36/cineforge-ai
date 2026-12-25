import { checkOrigin } from "@/lib/http";
import { mediaFailure } from "@/lib/media-storage";
import { cancelTranscription } from "@/lib/transcription-service";
export const runtime = "nodejs";
export async function POST(request: Request, { params }: { params: Promise<{ id: string; jobId: string }> }) {
  const rejected = checkOrigin(request);
  if (rejected) return rejected;
  try { const { id, jobId } = await params; return Response.json(await cancelTranscription(id, jobId)); }
  catch (error) { return mediaFailure(error); }
}
