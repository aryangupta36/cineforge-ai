import { checkOrigin } from "@/lib/http";
import { MediaError, mediaFailure } from "@/lib/media-storage";
import { enqueueTranscription, transcriptionView } from "@/lib/transcription-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, { params }: Context) {
  try { return Response.json(await transcriptionView((await params).id, new URL(request.url).searchParams.get("knownTranscriptId"))); }
  catch (error) { return mediaFailure(error); }
}
export async function POST(request: Request, { params }: Context) {
  const rejected = checkOrigin(request);
  if (rejected) return rejected;
  try {
    if (!request.headers.get("content-type")?.includes("application/json")) throw new MediaError("Send transcription options as JSON.", 415);
    const input: unknown = await request.json();
    return Response.json(await enqueueTranscription((await params).id, input), { status: 202 });
  } catch (error) {
    if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON options." }, { status: 400 });
    return mediaFailure(error);
  }
}
