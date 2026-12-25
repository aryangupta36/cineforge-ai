import Link from "next/link";
import { Plus, Search } from "lucide-react";
import { db } from "@/lib/db";
import { PageHeading } from "@/components/page-heading";
import { ProjectList } from "@/components/project-list";

export const dynamic = "force-dynamic";
export const metadata = { title: "My Projects" };

export default async function Projects({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const projects = await db.project.findMany({ where: query ? { name: { contains: query } } : undefined, orderBy: { updatedAt: "desc" } });
  return <><PageHeading eyebrow="YOUR CREATIVE LIBRARY" title="My projects" description="All your stories, in one place." action={<Link href="/projects/new" className="button primary"><Plus size={17} />New project</Link>} /><form className="search-form" action="/projects"><Search size={18} /><label htmlFor="search" className="sr-only">Search projects</label><input type="search" id="search" name="q" placeholder="Search your projects…" defaultValue={query} maxLength={100} /><button className="button secondary" type="submit">Search</button></form><div className="section-heading"><h2>{query ? "Search results" : "All projects"} <span className="count-chip">{projects.length}</span></h2></div><ProjectList projects={projects} filtered={Boolean(query)} /></>;
}
