import { checkOrigin } from "@/lib/http";
import { captionFailure, captionJson, captionView, generateCaptions, saveCaptions } from "@/lib/caption-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, { params }: Context) {
  try { return Response.json(await captionView((await params).id)); }
  catch (error) { return captionFailure(error); }
}
export async function POST(request: Request, { params }: Context) {
  const rejected = checkOrigin(request); if (rejected) return rejected;
  try { return Response.json(await generateCaptions((await params).id, await captionJson(request))); }
  catch (error) { return captionFailure(error); }
}
export async function PUT(request: Request, { params }: Context) {
  const rejected = checkOrigin(request); if (rejected) return rejected;
  try { return Response.json(await saveCaptions((await params).id, await captionJson(request))); }
  catch (error) { return captionFailure(error); }
}
