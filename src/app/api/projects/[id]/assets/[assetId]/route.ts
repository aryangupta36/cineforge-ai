import { db } from "@/lib/db";
import { checkOrigin } from "@/lib/http";
import { mediaFailure } from "@/lib/media-storage";

export const runtime = "nodejs";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string; assetId: string }> }) {
  const rejected = checkOrigin(request);
  if (rejected) return rejected;
  const { id, assetId } = await params;
  try {
    const asset = await db.asset.findFirst({ where: { id: assetId, projectId: id, removedAt: null } });
    if (!asset) return Response.json({ error: "Media not found." }, { status: 404 });
    await db.$transaction([
      db.asset.update({ where: { id: assetId }, data: { removedAt: new Date(), slotKey: null } }),
      db.job.updateMany({ where: { assetId, status: "QUEUED" }, data: { status: "CANCELLED", cancelRequested: true, activeKey: null, finishedAt: new Date(), stage: "Source removed" } }),
      db.job.updateMany({ where: { assetId, status: "RUNNING" }, data: { cancelRequested: true, stage: "Source removed; stopping" } }),
      db.project.update({ where: { id }, data: { updatedAt: new Date() } }),
    ]);
    return Response.json({ removed: true, message: "Removed from the project. The imported original is retained on disk." });
  } catch (error) { return mediaFailure(error); }
}
