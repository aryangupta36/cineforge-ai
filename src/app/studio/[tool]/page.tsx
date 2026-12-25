import { notFound } from "next/navigation";
import { PageHeading } from "@/components/page-heading";
import { CaptionStudio } from "@/components/caption-studio";
import { NarrationStudio } from "@/components/narration-studio";
import { VideoEditor } from "@/components/video-editor";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function Studio({ params, searchParams }: { params: Promise<{ tool: string }>; searchParams: Promise<{ project?: string; view?: string }> }) {
  const { tool } = await params;
  if (tool !== "captions" && tool !== "editor") notFound();
  const captions = tool === "captions";
  const projects = await db.project.findMany({ orderBy: { updatedAt: "desc" }, select: { id: true, name: true } });
  const requested = (await searchParams).project;
  if (requested && !projects.some(project => project.id === requested)) notFound();
  const projectId = requested || projects[0]?.id || null;
  if (captions) return <><PageHeading eyebrow="THE STUDIO · EVERY WORD IN FRAME" title="Caption Studio" description="Edit the words. Find your style. Keep it in sync." /><CaptionStudio projects={projects} projectId={projectId} /></>;
  if ((await searchParams).view === "cuts") return <><PageHeading eyebrow="THE STUDIO · FIND YOUR RHYTHM" title="Narration cuts" description="Review pauses and keep your captions in sync." /><div className="caption-project-link"><a className="text-link" href={`/studio/editor?project=${projectId || ""}`}>← Video timeline and export</a></div><NarrationStudio key={projectId} projects={projects} projectId={projectId} /></>;
  return <><PageHeading eyebrow="THE STUDIO · YOUR STORY IN MOTION" title="Video Editor" description="Generate an edit. Make it yours. Export in 1080p." /><VideoEditor key={projectId} projects={projects} projectId={projectId} /></>;
}
