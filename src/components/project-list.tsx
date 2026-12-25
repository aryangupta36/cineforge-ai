import Link from "next/link";
import type { Project } from "@prisma/client";
import { ArrowUpRight, Clapperboard, Film, Plus } from "lucide-react";

export function ProjectList({ projects, filtered = false }: { projects: Project[]; filtered?: boolean }) {
  if (!projects.length) return <div className="empty-projects">
    <div className="empty-icon"><Clapperboard size={27} /></div>
    <h3>{filtered ? "No matching projects" : "Every great video starts here."}</h3>
    <p>{filtered ? "Try a different project name." : "Create a project for your voiceover and footage. Your story, your way."}</p>
    <Link href={filtered ? "/projects" : "/projects/new"} className="button secondary">{filtered ? "Clear search" : <><Plus size={16} />Create your first project</>}</Link>
  </div>;

  return <div className="project-grid">{projects.map(project => <Link key={project.id} href={`/projects/${project.id}`} className="project-card">
    <div className="project-art"><Film size={38} strokeWidth={1} /><span className="draft-badge">DRAFT</span><span className="project-format">16:9</span></div>
    <div className="project-info"><h3>{project.name}<ArrowUpRight size={17} /></h3><p>1080p <span>·</span> {project.fps} FPS <span>·</span> {new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(project.updatedAt)}</p></div>
  </Link>)}</div>;
}
