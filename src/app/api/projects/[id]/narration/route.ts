import { checkOrigin } from "@/lib/http";
import { enqueueNarration, narrationFailure, narrationJson, narrationView, saveNarration } from "@/lib/narration-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, { params }: Context) {
  try { return Response.json(await narrationView((await params).id)); } catch (error) { return narrationFailure(error); }
}
export async function POST(request: Request, { params }: Context) {
  const rejected = checkOrigin(request); if (rejected) return rejected;
  try { return Response.json(await enqueueNarration((await params).id, await narrationJson(request)), { status: 202 }); } catch (error) { return narrationFailure(error); }
}
export async function PUT(request: Request, { params }: Context) {
  const rejected = checkOrigin(request); if (rejected) return rejected;
  try { return Response.json(await saveNarration((await params).id, await narrationJson(request))); } catch (error) { return narrationFailure(error); }
}
