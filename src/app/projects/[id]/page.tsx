import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, AudioLines } from "lucide-react";
import { db } from "@/lib/db";
import { PageHeading } from "@/components/page-heading";
import { SourceMaterial } from "@/components/source-material";
import { publicAsset } from "@/lib/media-types";
import { uploadLimit } from "@/lib/media-storage";
import { TranscriptionPanel } from "@/components/transcription-panel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Project workspace" };

export default async function Project({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = await db.project.findUnique({ where: { id }, include: { assets: { where: { removedAt: null }, orderBy: { createdAt: "asc" } } } });
  if (!project) notFound();
  const voiceoverId = project.assets.find(asset => asset.kind === "VOICEOVER")?.id ?? null;
  return <>
    <Link href="/projects" className="text-link back-link"><ArrowLeft size={15} />All projects</Link>
    <PageHeading eyebrow="PROJECT WORKSPACE · YOUR RECORDING" title={project.name} description={`1920 × 1080 · 16:9 · ${project.fps} FPS`} />
    <div className="notice"><AudioLines size={20} /><div><strong>Your project is saved.</strong><p>Import your voiceover and footage, then open Video Editor and click Generate Edit. Review the timeline, adjust captions and music, and export your finished video in 1080p.</p></div></div>
    <div className="video-workspace-links"><Link className="button primary" href={`/studio/editor?project=${project.id}`}>Open Video Editor</Link>{voiceoverId && <Link className="button secondary" href={`/studio/editor?project=${project.id}&view=cuts`}>Review silence and narration cuts</Link>}</div>
    <SourceMaterial key={project.id} projectId={project.id} initialAssets={project.assets.map(publicAsset)} maxBytes={uploadLimit()} />
    <TranscriptionPanel key={`${project.id}-${voiceoverId}`} projectId={project.id} voiceoverId={voiceoverId} />
    <div className="project-details panel"><h2>Project details</h2><dl>
      <div><dt>Project ID</dt><dd className="mono">{project.id}</dd></div>
      <div><dt>Resolution</dt><dd>{project.width} × {project.height}</dd></div>
      <div><dt>Frame rate</dt><dd>{project.fps} FPS</dd></div>
      <div><dt>Imported sources</dt><dd>{project.assets.length}</dd></div>
      <div><dt>Status</dt><dd>Draft · {voiceoverId ? "voiceover imported" : "awaiting voiceover"}</dd></div>
    </dl></div>
  </>;
}
