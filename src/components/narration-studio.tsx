"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AudioLines, Scissors } from "lucide-react";
import { CaptionPreview } from "./caption-preview";
import { DEFAULT_SILENCE_OPTIONS, remapCaptions, sourceTimeAt, type NarrationView, type SilenceOptions } from "@/lib/narration-model";
import type { CaptionView } from "@/lib/caption-model";

const seconds = (us: number) => (us / 1_000_000).toFixed(2);
async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "The local operation failed.");
  return value as T;
}

export function NarrationStudio({ projects, projectId }: { projects: { id: string; name: string }[]; projectId: string | null }) {
  const router = useRouter();
  const [view, setView] = useState<NarrationView | null>(null);
  const [captions, setCaptions] = useState<CaptionView | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [options, setOptions] = useState<SilenceOptions>({ ...DEFAULT_SILENCE_OPTIONS });
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [outputUs, setOutputUs] = useState(0);
  const original = useRef<HTMLAudioElement>(null), edited = useRef<HTMLAudioElement>(null);
  const adoptedAnalysis = useRef<string | null>(null);
  const analysis = view?.analysis;
  const saved = view?.edit;
  const dirty = Boolean(analysis && (!saved || saved.document.analysisJobId !== analysis.jobId || JSON.stringify([...selected].sort()) !== JSON.stringify([...saved.document.selectedIds].sort())));
  const activeJobs = view?.jobs.filter(job => job.status === "QUEUED" || job.status === "RUNNING") || [];
  const active = activeJobs.length > 0;
  const pendingCuts = analysis?.result.candidates.filter(candidate => selected.includes(candidate.id)) || [];
  const removedUs = pendingCuts.reduce((total, cut) => total + cut.endUs - cut.startUs, 0);
  const api = `/api/projects/${projectId}/narration`;

  useEffect(() => {
    if (!projectId) return;
    let live = true;
    Promise.all([json<NarrationView>(api), json<CaptionView>(`/api/projects/${projectId}/captions`)]).then(([narration, caption]) => {
      if (live) { setView(narration); setCaptions(caption); }
    }).catch(reason => { if (live) setError(reason.message); });
    return () => { live = false; };
  }, [api, projectId]);
  useEffect(() => {
    if (!analysis || adoptedAnalysis.current === analysis.jobId) return;
    adoptedAnalysis.current = analysis.jobId;
    setSelected(saved?.document.analysisJobId === analysis.jobId ? saved.document.selectedIds : []);
    setOptions(analysis.result.options);
  }, [analysis, saved]);
  useEffect(() => {
    if (!active || !projectId) return;
    let live = true, loading = false;
    const timer = setInterval(() => {
      if (loading) return;
      loading = true;
      json<NarrationView>(api).then(value => { if (live) setView(value); }).catch(reason => { if (live) setError(reason.message); }).finally(() => { loading = false; });
    }, 1000);
    return () => { live = false; clearInterval(timer); };
  }, [active, api, projectId]);
  useEffect(() => {
    if (!dirty) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);

  async function write(method: string, body: unknown, message: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      original.current?.pause(); edited.current?.pause();
      setView(await json<NarrationView>(api, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
      setNotice(message); setOutputUs(0);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The task failed."); }
    finally { setBusy(false); }
  }
  async function reload() {
    setBusy(true); setError("");
    try {
      const [value, caption] = await Promise.all([json<NarrationView>(api), json<CaptionView>(`/api/projects/${projectId}/captions`)]);
      adoptedAnalysis.current = null; setView(value); setCaptions(caption); setNotice("Saved narration decisions loaded.");
    } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); }
  }
  async function cancel(jobId: string) {
    setBusy(true); setError("");
    try { await json(`/api/projects/${projectId}/jobs/${jobId}/cancel`, { method: "POST" }); setView(await json<NarrationView>(api)); }
    catch (reason) { setError((reason as Error).message); } finally { setBusy(false); }
  }
  if (!projectId) return <section className="caption-start panel"><Scissors size={40} /><h2>Give your narration a clear rhythm.</h2><p>Create a project and import your own voiceover to begin.</p><Link className="button primary" href="/projects/new">Create project</Link></section>;
  const preview = !dirty && saved && view?.preview;
  const previewUrl = preview ? `${api}/preview?job=${preview.jobId}&revision=${preview.revision}` : "";
  let mapped = null;
  if (preview && captions?.track) {
    try { mapped = remapCaptions(captions.track.document, saved!.document); } catch { /* A replaced voiceover requires new captions. */ }
  }
  const download = (format: "srt" | "ass") => `/api/projects/${projectId}/captions/export?format=${format}&revision=${captions?.track?.revision}&timeline=edited&editRevision=${saved?.revision}`;
  return <div className="narration-studio">
    <div className="caption-toolbar panel"><div><label htmlFor="narration-project">Project</label><select id="narration-project" value={projectId} disabled={dirty || busy || active} onChange={event => router.push(`/studio/editor?project=${event.target.value}&view=cuts`)}>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></div><div className="caption-toolbar-actions"><span className={`save-state ${dirty ? "unsaved" : ""}`}>{dirty ? "Unsaved cut choices" : saved ? `Saved revision ${saved.revision}` : "Analyze your narration"}</span><button className="button" disabled={!analysis || !dirty || busy || active} onClick={() => write("PUT", { revision: view!.revision, analysisJobId: analysis!.jobId, selectedIds: selected }, "Cut choices saved. Render a preview to hear the result.")}>Save cut choices</button><button className="button" disabled={busy} onClick={reload}>Reload saved</button></div></div>
    <div className="caption-project-link">{dirty ? <span className="field-help">Save or reload your choices before switching projects or downloading.</span> : <Link className="text-link" href={`/projects/${projectId}`}>Open project sources →</Link>}</div>
    {error && <p role="alert" className="error-message narration-message">{error}</p>}{notice && <p role="status" className="narration-message">{notice}</p>}
    {!view ? <p className="field-help">Loading narration workspace…</p> : !view.voiceoverId ? <section className="caption-start panel"><AudioLines size={38} /><h2>Import your voiceover first.</h2><p>Silence analysis uses the original recording. Transcription is optional and protects known spoken words when available.</p><Link className="button primary" href={`/projects/${projectId}`}>Import voiceover</Link></section> : <>
      <div className="caption-workspace"><div className="caption-main-column">
        <section className="panel narration-panel"><div className="section-heading"><div><h2><Scissors size={18} />Narration cut review</h2><p>Listen first. Keep every pause that serves the story.</p></div><span className="muted-badge">SOURCE AUDIO</span></div>
          <audio ref={original} controls preload="metadata" aria-label="Original narration" src={`/api/projects/${projectId}/assets/${view.voiceoverId}/media`} onPlay={() => edited.current?.pause()} onError={() => setError("Original recording could not be played. Check your project sources.")} />
          <div className="narration-stats"><div><small>Original</small><strong>{seconds(view.durationUs)}s</strong></div><div><small>Selected removal</small><strong>{seconds(removedUs)}s</strong></div><div><small>Proposed length</small><strong>{seconds(view.durationUs - removedUs)}s</strong></div></div>
          <div className="narration-strip" aria-label="Source cut map">{analysis?.result.candidates.map(candidate => <button key={candidate.id} type="button" title={`${selected.includes(candidate.id) ? "Remove" : "Keep"} ${seconds(candidate.startUs)}–${seconds(candidate.endUs)}s`} aria-label={`Listen to ${candidate.id}`} style={{ left: `${candidate.startUs / view.durationUs * 100}%`, width: `${Math.max(.3, (candidate.endUs - candidate.startUs) / view.durationUs * 100)}%` }} className={selected.includes(candidate.id) ? "cut-selected" : ""} onClick={() => { if (original.current) { original.current.currentTime = Math.max(0, candidate.startUs / 1_000_000 - .5); void original.current.play().catch(() => setError("Press play to listen to this pause.")); } }} />)}</div><p className="field-help">Gold regions are selected cuts on the original recording. Click a region to listen around it. This is a cut map, not a waveform.</p>
        </section>
        <section className="panel narration-panel"><div className="section-heading"><div><h2>Suggested pauses</h2><p>{analysis ? `${analysis.result.detectedCount} quiet sections · ${analysis.result.candidates.length} padded suggestions` : "Run silence analysis to find long quiet sections."}</p></div></div>
          {analysis && <><div className="caption-cue-actions"><button className="button" disabled={busy || active} onClick={() => setSelected(analysis.result.candidates.map(candidate => candidate.id))}>Select all cuts</button><button className="button" disabled={busy || active} onClick={() => setSelected([])}>Keep all pauses</button></div><p className="caption-timing-note">{analysis.result.transcriptId ? "Known Whisper word spans have 80 ms protection on each side. " : "No transcript was available during analysis. "}Quiet speech or breaths can be detected as silence. Review each suggestion. Detection does not judge meaning.</p>
          <div className="narration-cut-list">{analysis.result.candidates.length ? analysis.result.candidates.map((candidate, index) => <div className="narration-cut-row" key={candidate.id}><label><input type="checkbox" aria-label={`Remove pause ${index + 1}`} checked={selected.includes(candidate.id)} disabled={busy || active} onChange={event => setSelected(current => event.target.checked ? [...current, candidate.id] : current.filter(id => id !== candidate.id))} /><span><strong>Pause {index + 1}</strong><small>{seconds(candidate.startUs)} – {seconds(candidate.endUs)}s · removes {seconds(candidate.endUs - candidate.startUs)}s</small></span></label><button className="button" onClick={() => { if (original.current) { original.current.currentTime = Math.max(0, candidate.startUs / 1_000_000 - .5); void original.current.play().catch(() => setError("Press play to listen to this pause.")); } }}>Listen</button></div>) : <p className="field-help">No removable pauses at these settings. Your recording may already be tight, or word protection and padding leave no safe suggestions.</p>}</div></>}
        </section>
      </div><div className="caption-side-column">
        <section className="panel narration-panel"><div className="section-heading"><div><h2>Silence detection</h2><p>Adjust to your recording’s noise floor.</p></div></div><div className="narration-settings">{([['thresholdDb', 'Quiet threshold (dB)', -60, -15], ['minimumMs', 'Minimum pause (ms)', 300, 10000], ['paddingMs', 'Keep each edge (ms)', 50, 1000]] as const).map(([key, label, min, max]) => <label key={key}>{label}<input type="number" min={min} max={max} step="1" value={options[key]} disabled={busy || active} onChange={event => setOptions(current => ({ ...current, [key]: Number(event.target.value) }))} /></label>)}</div><button className="button primary" disabled={dirty || busy || active} onClick={() => write("POST", { action: "analyze", options }, "Analysis queued. Choices are kept until you save a new revision.")}>Analyze silence</button><p className="field-help">Lower dB detects only quieter sections. Padding preserves room before and after each cut. A new analysis never overwrites saved cut choices.</p>
          <p className="worker-indicator"><span className={`status-dot ${view.worker.online ? "" : "offline-dot"}`} />{view.worker.online ? "Local worker online" : "Worker offline · run npm run worker"}</p>
          {view.jobs.map(job => <div className={`job-progress job-${job.status.toLowerCase()}`} key={job.id}><div><strong>{job.stage}</strong><span>{job.status}</span></div>{["QUEUED", "RUNNING"].includes(job.status) && <><progress value={job.progress} max={100} /><button className="text-button" disabled={busy || job.cancelRequested} onClick={() => cancel(job.id)}>{job.cancelRequested ? "Stopping…" : "Cancel task"}</button></>}{job.error && <p>{job.error}</p>}</div>)}
        </section>
        <section className="panel narration-panel"><div className="section-heading"><div><h2>Edited narration</h2><p>Rendered from your saved cut choices.</p></div></div><button className="button primary" disabled={!saved || dirty || busy || active} onClick={() => write("POST", { action: "preview", revision: saved!.revision }, "Preview queued. It will appear after audio verification.")}>Render narration preview</button>{preview ? <><p className="field-help">Verified PCM 24-bit WAV · {seconds(preview.durationUs)}s</p><a className="button" href={`${previewUrl}&download=1`}>Download edited WAV</a>{captions?.track && <div className="caption-cue-actions"><a className="button" href={download("srt")}>Download edited SRT</a><a className="button" href={download("ass")}>Download edited ASS</a></div>}</> : <p className="field-help">Save, then render to hear the exact cuts. Changing saved choices requires a new preview.</p>}<p className="field-help">The original stays on disk. Preview decodes to PCM at the original sample rate and channel count. Joins use hard cuts with retained padding.</p></section>
      </div></div>
      {preview && <div className="narration-output" onPlayCapture={() => original.current?.pause()}>{mapped ? <CaptionPreview document={mapped} projectId={projectId} audioRef={edited} audioSrc={previewUrl} edited /> : <section className="panel narration-panel"><h2>Edited narration playback</h2><audio ref={edited} controls preload="metadata" aria-label="Edited narration" src={previewUrl} onTimeUpdate={event => setOutputUs(Math.round(event.currentTarget.currentTime * 1_000_000))} onError={() => setError("The saved preview could not be played. Render it again.")} /><p className="field-help">Output {seconds(outputUs)}s · original {seconds(sourceTimeAt(saved!.document.segments, outputUs))}s. Create captions in Caption Studio to preview words on this edited timeline.</p></section>}</div>}
      <p className="field-help narration-footer">Save your silence decisions here, then return to Video Editor and Generate Edit using saved cuts to arrange footage, mix music and export MP4.</p>
    </>}
  </div>;
}
