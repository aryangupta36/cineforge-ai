import type { Metadata } from "next";
import { Sidebar } from "@/components/sidebar";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "CineForge AI — Your personal editing suite", template: "%s · CineForge AI" },
  description: "A local workspace for turning your voiceovers and footage into YouTube videos.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body><a className="skip-link" href="#main">Skip to content</a><Sidebar /><div className="app-shell"><header className="topbar"><span>PERSONAL WORKSPACE <span className="topbar-separator">/</span> <span className="topbar-studio">The studio</span></span><span className="local-indicator"><span className="status-dot" />LOCAL ONLY</span></header><main id="main">{children}</main><footer className="footer"><span>Made for your voice. Built for your vision.</span><span>CineForge AI <span className="footer-dot">·</span> Personal edition</span></footer></div></body></html>;
}
