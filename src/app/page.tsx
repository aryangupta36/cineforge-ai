import Link from "next/link";
import { ArrowDownToLine, ArrowRight, ArrowUpRight, AudioLines, Captions, Clapperboard, FolderOpen, HardDrive, Plus, Scissors } from "lucide-react";
import { db } from "@/lib/db";
import { PageHeading } from "@/components/page-heading";
import { ProjectList } from "@/components/project-list";

export const dynamic = "force-dynamic";

export default async function Dashboard() {
  const [count, projects, exports] = await Promise.all([db.project.count(), db.project.findMany({ orderBy: { updatedAt: "desc" }, take: 3 }), db.job.count({ where: { type: "EXPORT_VIDEO", status: "COMPLETED" } })]);
  return <>
    <PageHeading eyebrow="LET’S MAKE SOMETHING GREAT" title="Welcome to your studio." description="A little less editing. A lot more creating." action={<Link href="/projects/new" className="button primary"><Plus size={17} />New project</Link>} />
    <section className="hero panel">
      <div className="hero-content"><div className="hero-label"><span /> YOUR NEXT VIDEO STARTS HERE</div><h2>Your footage.<br />Your voice.<br /><span>Your next story.</span></h2><p>A personal editing space for the stories only you can tell.<br className="desktop-break" /> Bring your own footage. Keep your creative fingerprint.</p><Link href="/projects/new" className="button primary">Create a project<ArrowRight size={17} /></Link><div className="hero-note"><HardDrive size={13} />Local storage <span>·</span> Your media, in your hands</div></div>
      <div className="hero-visual" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="visual-label">THE CREATOR’S CUT <span>01 / ∞</span></div><div className="film-frame"><div className="film-sprockets">{Array.from({ length: 8 }, (_, i) => <i key={i} />)}</div><div className="film-scene"><div className="sun" /><div className="mountain mountain-back" /><div className="mountain mountain-front" /><div className="viewfinder viewfinder-tl" /><div className="viewfinder viewfinder-br" /><Clapperboard size={43} strokeWidth={1} /><span>MAKE IT YOURS.</span></div><div className="film-sprockets">{Array.from({ length: 8 }, (_, i) => <i key={i} />)}</div></div><div className="visual-wave"><AudioLines size={20} /><div>{Array.from({ length: 39 }, (_, i) => <i key={i} style={{ height: `${8 + ((i * 17 + 11) % 27)}px` }} />)}</div><span>YOUR VOICE. YOUR VISION.</span></div><div className="visual-caption">A NEW PERSPECTIVE IS ONE CUT AWAY.</div></div>
    </section>
    <section className="stats-grid" aria-label="Workspace overview">
      <div className="stat panel"><span className="stat-icon"><FolderOpen size={19} /></span><div><span>Total projects</span><strong>{count.toString().padStart(2, "0")}</strong></div><span className="stat-foot">In your workspace</span></div>
      <div className="stat panel"><span className="stat-icon"><Clapperboard size={19} /></span><div><span>Completed exports</span><strong>{exports.toString().padStart(2, "0")}</strong></div><span className="stat-foot">Verified 1080p MP4 renders</span></div>
      <div className="stat panel"><span className="stat-icon"><HardDrive size={19} /></span><div><span>Storage mode</span><strong className="stat-word">Local</strong></div><span className="stat-foot"><span className="status-dot" />SQLite on your machine</span></div>
    </section>
    <section className="projects-section"><div className="section-heading"><div><h2>Recent projects <span className="count-chip">{count}</span></h2><p>Pick up where your inspiration left off.</p></div><Link className="text-link" href="/projects">View all projects<ArrowUpRight size={15} /></Link></div><ProjectList projects={projects} /></section>
    <section className="workflow-section"><div className="section-heading"><div><h2>From raw footage to your final cut.</h2><p>Your recordings, a purposeful edit, and a finished video.</p></div><span className="muted-badge">YOUR LOCAL WORKFLOW</span></div><div className="workflow-grid">{[
      { icon: AudioLines, number: "01", title: "Bring your story", text: "Import your voiceover, footage, and music.", milestone: "AVAILABLE · MEDIA IMPORT" },
      { icon: Captions, number: "02", title: "Find the words", text: "Local transcription, styled captions, and SRT export.", milestone: "AVAILABLE · CAPTION STUDIO" },
      { icon: Scissors, number: "03", title: "Shape your edit", text: "Generate footage cuts, adjust the timeline, and mix your music.", milestone: "AVAILABLE · VIDEO EDITOR" },
      { icon: ArrowDownToLine, number: "04", title: "Make it a wrap", text: "Review your rendered preview and export in 1080p.", milestone: "AVAILABLE · MP4 EXPORT" },
    ].map(({ icon: Icon, number, title, text, milestone }) => <div className="workflow-card" key={number}><div className="workflow-top"><Icon size={21} /><span>{number}</span></div><h3>{title}</h3><p>{text}</p><small>{milestone}</small></div>)}</div></section>
  </>;
}
