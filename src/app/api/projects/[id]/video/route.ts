import { checkOrigin } from "@/lib/http";
import { enqueueVideo, saveVideo, videoFailure, videoJson, videoView } from "@/lib/video-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, { params }: Context) {
  try { return Response.json(await videoView((await params).id)); } catch (error) { return videoFailure(error); }
}
export async function POST(request: Request, { params }: Context) {
  const rejected = checkOrigin(request); if (rejected) return rejected;
  try { return Response.json(await enqueueVideo((await params).id, await videoJson(request)), { status: 202 }); } catch (error) { return videoFailure(error); }
}
export async function PUT(request: Request, { params }: Context) {
  const rejected = checkOrigin(request); if (rejected) return rejected;
  try { return Response.json(await saveVideo((await params).id, await videoJson(request))); } catch (error) { return videoFailure(error); }
}
