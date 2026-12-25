import { db } from "@/lib/db";
import { checkOrigin } from "@/lib/http";
import { publicAsset } from "@/lib/media-types";
import { mediaFailure } from "@/lib/media-storage";
import { receiveUpload } from "@/lib/media-upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  const { id } = await params;
  try {
    if (!await db.project.findUnique({ where: { id } })) return Response.json({ error: "Project not found." }, { status: 404 });
    const assets = await db.asset.findMany({ where: { projectId: id, removedAt: null }, orderBy: { createdAt: "asc" } });
    return Response.json(assets.map(publicAsset));
  } catch (error) { return mediaFailure(error); }
}

export async function POST(request: Request, { params }: Context) {
  const rejected = checkOrigin(request);
  if (rejected) return rejected;
  const { id } = await params;
  try { return Response.json(await receiveUpload(request, id), { status: 201 }); }
  catch (error) { return mediaFailure(error); }
}
