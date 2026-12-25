import { workerStatus } from "@/lib/whisper-config";
import { mediaFailure } from "@/lib/media-storage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  try { return Response.json(await workerStatus()); }
  catch (error) { return mediaFailure(error); }
}
