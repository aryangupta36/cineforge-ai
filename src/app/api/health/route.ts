import { db } from "@/lib/db";
import { systemStatus } from "@/lib/system";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await db.$queryRaw`SELECT 1`;
    return Response.json({ database: "connected", ...await systemStatus() });
  } catch {
    return Response.json({ database: "unavailable" }, { status: 503 });
  }
}
