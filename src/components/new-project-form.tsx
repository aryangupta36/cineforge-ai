"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { FRAME_RATES } from "@/lib/projects";

export function NewProjectForm() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/projects", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.get("name"), fps: Number(form.get("fps")) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Project could not be created.");
      router.push(`/projects/${result.id}`);
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Cannot reach the local server.");
      setPending(false);
    }
  }
  return <form onSubmit={submit} className="project-form panel">
    <div className="section-number">01 <span>THE BASICS</span></div>
    <h2>Give your next story a name.</h2>
    <p>Create your workspace, then import your voiceover, footage, and optional music.</p>
    <label htmlFor="name">Project name</label>
    <input autoFocus id="name" name="name" placeholder="e.g. A weekend in the mountains" maxLength={100} required disabled={pending} />
    <div className="form-row"><div><label htmlFor="fps">Frame rate</label><select id="fps" name="fps" defaultValue="30" disabled={pending}>{FRAME_RATES.map(fps => <option value={fps} key={fps}>{fps} FPS</option>)}</select></div><div><label htmlFor="format">Video format</label><input id="format" value="1920 × 1080 · 16:9" readOnly /></div></div>
    <p className="field-help">Choose the frame rate that matches your footage. Projects are saved to your local SQLite database.</p>
    {error && <p role="alert" className="error-message">{error}</p>}
    <button className="button primary" disabled={pending} type="submit">{pending ? <><LoaderCircle size={17} className="spin" />Creating…</> : <>Create project<ArrowRight size={17} /></>}</button>
  </form>;
}
