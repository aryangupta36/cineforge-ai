import { db } from "@/lib/db";
import { checkOrigin } from "@/lib/http";
import { parseProject, ValidationError } from "@/lib/projects";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await db.project.findMany({ orderBy: { updatedAt: "desc" } }));
  } catch (error) {
    console.error("Unable to list projects", error);
    return Response.json({ error: "Cannot read the project database." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const rejected = checkOrigin(request);
  if (rejected) return rejected;
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return Response.json({ error: "Send JSON with Content-Type: application/json." }, { status: 415 });
  }
  try {
    const input = parseProject(await request.json());
    const project = await db.project.create({ data: input });
    return Response.json(project, { status: 201 });
  } catch (error) {
    if (error instanceof ValidationError || error instanceof SyntaxError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    console.error("Unable to create project", error);
    return Response.json({ error: "Cannot save the project. Check the local database." }, { status: 500 });
  }
}
