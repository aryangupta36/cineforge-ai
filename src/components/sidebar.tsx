"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AudioLines, Captions, Clapperboard, FolderOpen, LayoutDashboard, Plus, Settings2, Video } from "lucide-react";

const navigation = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/projects/new", label: "New Project", icon: Plus },
  { href: "/studio/captions", label: "Caption Studio", icon: Captions },
  { href: "/studio/editor", label: "Video Editor", icon: Video },
  { href: "/projects", label: "My Projects", icon: FolderOpen },
  { href: "/settings", label: "Settings", icon: Settings2 },
];

export function Sidebar() {
  const pathname = usePathname();
  return <aside className="sidebar">
    <Link href="/" className="brand" aria-label="CineForge AI home">
      <span className="brand-icon"><Clapperboard size={23} /></span>
      <span>CineForge<span className="brand-ai">AI</span><small>YOUR PERSONAL EDITING SUITE</small></span>
    </Link>
    <div className="nav-label">WORKSPACE</div>
    <nav aria-label="Main navigation">
      {navigation.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : href === "/projects" ? pathname === href || /^\/projects\/(?!new)[^/]+$/.test(pathname) : pathname === href;
        return <Link key={href} href={href} className={`nav-link ${active ? "active" : ""}`} aria-current={active ? "page" : undefined}>
          <Icon size={18} /><span>{label}</span>{label === "New Project" && <span className="nav-plus">+</span>}
        </Link>;
      })}
    </nav>
    <div className="sidebar-bottom">
      <div className="local-card"><span className="status-dot" /><strong>Local workspace</strong><p>Your media stays on your machine.</p></div>
      <div className="profile"><span className="avatar"><AudioLines size={19} /></span><div>Personal studio<small>Make something worth watching.</small></div></div>
      <div className="version">CINEFORGE AI <span>v1.0 · Local video studio</span></div>
    </div>
  </aside>;
}
