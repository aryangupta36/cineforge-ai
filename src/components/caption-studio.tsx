"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Captions, Check, Download, LoaderCircle, Merge, Plus, Save, Scissors, Trash2 } from "lucide-react";
import { CaptionPreview } from "./caption-preview";
import { CAPTION_PRESETS, normalizedText, parseCaptionDocument, textChanged, wordsAligned, type CaptionCue, type CaptionDocument, type CaptionStyle, type CaptionView } from "@/lib/caption-model";
import { formatDuration } from "@/lib/media-types";

type ProjectOption = { id: string; name: string };

export function CaptionStudio({ projects, projectId }: { projects: ProjectOption[]; projectId: string | null }) {
  const router = useRouter();
  const [view, setView] = useState<CaptionView | null>(null);
  const [draft, setDraft] = useState<CaptionDocument | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [page, setPage] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const url = `/api/projects/${projectId}/captions`;
  const selectedIndex = draft?.cues.findIndex(cue => cue.id === selectedId) ?? -1;
  const selected = draft?.cues[selectedIndex];

  function adopt(data: CaptionView) {
    setView(data); setDraft(data.track ? structuredClone(data.track.document) : null);
    setSelectedId(current => data.track?.document.cues.some(cue => cue.id === current) ? current : data.track?.document.cues[0]?.id ?? "");
    setDirty(false); setPage(0);
  }

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    setView(null); setDraft(null); setDirty(false); setError(""); setMessage("");
    fetch(url, { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load captions.");
      if (!controller.signal.aborted) adopt(data);
    }).catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Cannot reach the local server."); });
    return () => controller.abort();
  }, [projectId, url]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function edit(update: (document: CaptionDocument) => CaptionDocument) {
    setDraft(current => current ? update(current) : null); setDirty(true); setError(""); setMessage("");
  }
  function style<K extends keyof CaptionStyle>(key: K, value: CaptionStyle[K]) { edit(doc => ({ ...doc, style: { ...doc.style, [key]: value } })); }
  function changeCue(update: (cue: CaptionCue) => CaptionCue) { edit(doc => ({ ...doc, cues: doc.cues.map(cue => cue.id === selectedId ? update(cue) : cue) })); }
  function selectCue(cue: CaptionCue) {
    setSelectedId(cue.id);
    if (audio.current) audio.current.currentTime = cue.startUs / 1_000_000;
  }

  async function action(method: "POST" | "PUT") {
    if (!view || pending) return;
    setPending(true); setError(""); setMessage("");
    try {
      if (method === "PUT" && draft) parseCaptionDocument(draft, { sourceAssetId: draft.sourceAssetId, transcriptId: draft.transcriptId, durationUs: view.durationUs });
      const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: view.revision, ...(method === "PUT" ? { document: draft } : {}) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save captions.");
      adopt(data); setMessage(method === "POST" ? "Captions generated and saved." : "Caption changes saved.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Cannot reach the local server."); }
    finally { setPending(false); }
  }

  async function reload() {
    if (pending) return;
    setPending(true); setError("");
    try {
      const response = await fetch(url); const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not reload saved captions.");
      adopt(data); setMessage("Loaded the saved version.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not reload captions."); }
    finally { setPending(false); }
  }

  function addCue() {
    if (!draft) return;
    const startUs = Math.max(0, Math.round((audio.current?.currentTime || 0) * 1_000_000));
    if (draft.cues.some(cue => startUs >= cue.startUs && startUs < cue.endUs)) { setError("Move the playhead into a gap, or split the selected caption first."); return; }
    const next = draft.cues.find(cue => cue.startUs > startUs);
    const endUs = Math.min(draft.durationUs, startUs + 2_000_000, next?.startUs ?? draft.durationUs);
    if (endUs - startUs < 1000) { setError("There is no room for a caption at the playhead."); return; }
    const cue: CaptionCue = { id: crypto.randomUUID(), startUs, endUs, text: "New caption", words: [] };
    edit(doc => ({ ...doc, cues: [...doc.cues, cue].sort((a, b) => a.startUs - b.startUs) }));
    setSelectedId(cue.id); setPage(Math.floor(draft.cues.filter(item => item.startUs < startUs).length / 25));
  }

  function splitCue() {
    if (!draft || !selected) return;
    if (!wordsAligned(selected) || selected.words.length < 2) { setError("Splitting needs at least two aligned timed words. Edit the word fields or add a separate text-only cue."); return; }
    const middle = Math.floor(selected.words.length / 2);
    const split = selected.words[middle].startUs;
    if (selected.words[middle - 1].endUs > split || split <= selected.startUs || split >= selected.endUs) { setError("Word timings overlap at this split. Adjust word timing first."); return; }
    const left = { ...selected, endUs: split, words: selected.words.slice(0, middle), text: selected.words.slice(0, middle).map(word => word.text).join(" ") };
    const right = { ...selected, id: crypto.randomUUID(), startUs: split, words: selected.words.slice(middle), text: selected.words.slice(middle).map(word => word.text).join(" ") };
    edit(doc => ({ ...doc, cues: doc.cues.flatMap(cue => cue.id === selectedId ? [left, right] : [cue]) }));
  }

  function mergeCue() {
    if (!draft || !selected) return;
    const next = draft.cues[selectedIndex + 1];
    if (!next) return;
    const text = `${normalizedText(selected.text)} ${normalizedText(next.text)}`;
    if (text.length > 200 || selected.words.length + next.words.length > 50) { setError("The merged caption would be too long. Keep these cues separate."); return; }
    edit(doc => ({ ...doc, cues: doc.cues.filter(cue => cue.id !== next.id).map(cue => cue.id === selectedId ? { ...cue, endUs: next.endUs, text, words: [...cue.words, ...next.words] } : cue) }));
  }

  return <div className="caption-studio">
    <div className="panel caption-toolbar"><div><label htmlFor="caption-project">Project</label><select id="caption-project" value={projectId ?? ""} disabled={dirty || pending} onChange={event => router.push(`/studio/captions?project=${event.target.value}`)}>{!projects.length && <option value="">No projects yet</option>}{projects.map(project => <option value={project.id} key={project.id}>{project.name}</option>)}</select></div><div className="caption-toolbar-actions">{view && <span className={`save-state ${dirty ? "unsaved" : ""}`}>{dirty ? "Unsaved changes" : view.track ? `Saved · revision ${view.revision}` : "No caption track yet"}</span>}{draft && <button className="button primary" type="button" onClick={() => void action("PUT")} disabled={!dirty || pending}>{pending ? <LoaderCircle size={15} className="spin" /> : <Save size={15} />}Save changes</button>}{view && <button className="button secondary" type="button" onClick={() => void reload()} disabled={pending}>{dirty ? "Discard changes" : "Reload saved"}</button>}</div></div>
    {error && <p role="alert" className="caption-alert">{error}</p>}{message && <p role="status" className="caption-feedback"><Check size={14} />{message}</p>}
    {projectId && <Link href={`/projects/${projectId}`} className="text-link caption-project-link"><ArrowLeft size={14} />Back to project and transcription</Link>}
    {view?.outdated && <div className="notice"><Captions size={20} /><div><strong>A newer transcript is available.</strong><p>Your caption edits are preserved. Replacing them uses the latest transcript and keeps your style settings.</p><button className="button secondary" type="button" disabled={dirty || pending} onClick={() => void action("POST")}>Replace captions from latest transcript</button></div></div>}
    {!draft ? <section className="panel caption-start"><Captions size={45} strokeWidth={1} /><h2>{!projectId ? "Start with a project." : !view ? "Loading your captions…" : !view.voiceoverId ? "Your voice comes first." : !view.latestTranscriptId ? "Transcribe, then shape the words." : !view.latestWordCount ? "This transcript has no spoken words." : "Turn your transcript into captions."}</h2><p>{!view?.latestTranscriptId ? "Open your project to import and transcribe a voiceover, then return here." : "Group recognized words into editable cues with their original timestamps."}</p>{view?.latestTranscriptId && <button className="button primary" type="button" disabled={pending || !view.latestWordCount} onClick={() => void action("POST")}>{pending ? <LoaderCircle size={16} className="spin" /> : <Captions size={16} />}Generate captions</button>}{!projects.length && <Link href="/projects/new" className="button primary"><Plus size={15} />New project</Link>}</section> : <>
      <div className="caption-workspace"><div className="caption-main-column"><CaptionPreview document={draft} projectId={projectId!} audioRef={audio} />
        <section className="panel caption-cue-panel"><div className="section-heading"><h2>Caption cues <span className="count-chip">{draft.cues.length}</span></h2><button className="button secondary" type="button" onClick={addCue} disabled={pending}><Plus size={14} />Add at playhead</button></div><div className="caption-cue-list">{draft.cues.slice(page * 25, (page + 1) * 25).map((cue, index) => <button type="button" key={cue.id} className={`caption-cue-row ${cue.id === selectedId ? "selected" : ""}`} aria-label={`Edit cue ${page * 25 + index + 1}`} aria-pressed={cue.id === selectedId} onClick={() => selectCue(cue)}><span>{String(page * 25 + index + 1).padStart(2, "0")}</span><div><small>{(cue.startUs / 1_000_000).toFixed(3)} → {(cue.endUs / 1_000_000).toFixed(3)} sec</small><p>{cue.text}</p></div></button>)}</div>{draft.cues.length > 25 && <div className="caption-pagination"><button type="button" className="text-button" disabled={page === 0} onClick={() => setPage(current => current - 1)}>Previous</button><span>{page + 1} / {Math.ceil(draft.cues.length / 25)}</span><button type="button" className="text-button" disabled={(page + 1) * 25 >= draft.cues.length} onClick={() => setPage(current => current + 1)}>Next</button></div>}</section>
      </div><aside className="caption-side-column"><section className="panel caption-style-panel"><h2>Make it your own.</h2><p className="field-help">All sizes use the 1080p canvas.</p><div className="caption-presets">{Object.entries(CAPTION_PRESETS).map(([id, preset]) => <button type="button" key={id} className="button secondary" onClick={() => edit(doc => ({ ...doc, style: { ...preset.style } }))}>{preset.label}</button>)}</div><label htmlFor="caption-font">Font family</label><input id="caption-font" list="caption-fonts" value={draft.style.fontFamily} maxLength={80} onChange={event => style("fontFamily", event.target.value)} /><datalist id="caption-fonts">{["Arial", "Segoe UI", "Impact", "Georgia", "Nirmala UI"].map(font => <option key={font} value={font} />)}</datalist><p className="field-help">Use a font installed on your Windows machine.</p><div className="caption-fields-grid"><div><label htmlFor="caption-size">Font size</label><input id="caption-size" type="number" min={24} max={120} value={draft.style.fontSize} onChange={event => style("fontSize", Number(event.target.value))} /></div><div><label htmlFor="caption-outline">Outline width</label><input id="caption-outline" type="number" min={0} max={8} value={draft.style.outlineWidth} onChange={event => style("outlineWidth", Number(event.target.value))} /></div><div><label htmlFor="caption-color">Text colour</label><input id="caption-color" type="color" value={draft.style.textColor} onChange={event => style("textColor", event.target.value)} /></div><div><label htmlFor="caption-highlight-color">Highlight colour</label><input id="caption-highlight-color" type="color" value={draft.style.highlightColor} onChange={event => style("highlightColor", event.target.value)} /></div><div><label htmlFor="caption-outline-color">Outline colour</label><input id="caption-outline-color" type="color" value={draft.style.outlineColor} onChange={event => style("outlineColor", event.target.value)} /></div><div className="caption-check-field"><label><input type="checkbox" checked={draft.style.bold} onChange={event => style("bold", event.target.checked)} />Bold text</label></div><div><label htmlFor="caption-x">Horizontal %</label><input id="caption-x" type="number" min={10} max={90} value={draft.style.x} onChange={event => style("x", Number(event.target.value))} /></div><div><label htmlFor="caption-y">Vertical %</label><input id="caption-y" type="number" min={5} max={95} value={draft.style.y} onChange={event => style("y", Number(event.target.value))} /></div></div><label htmlFor="caption-animation">Animation</label><select id="caption-animation" value={draft.style.animation} onChange={event => style("animation", event.target.value as CaptionStyle["animation"])}><option value="none">None</option><option value="fade">Gentle fade</option><option value="pop">Subtle pop</option></select><label htmlFor="caption-emphasis">Word highlighting</label><select id="caption-emphasis" value={draft.style.highlight} onChange={event => style("highlight", event.target.value as CaptionStyle["highlight"])}><option value="none">None</option><option value="spoken">Current spoken word</option><option value="important">Important words</option><option value="both">Spoken + important</option></select></section>
        <section className="panel caption-download-panel"><h2>Take your captions with you.</h2><p className="field-help">SRT for text and timing. ASS for fonts, position, colour, and animation.</p><div>{["srt", "ass"].map(format => dirty ? <span className="button secondary disabled" key={format} aria-disabled="true"><Download size={14} />Download {format.toUpperCase()}</span> : <a key={format} className="button secondary" href={`${url}/export?format=${format}&revision=${view!.revision}`}><Download size={14} />Download {format.toUpperCase()}</a>)}</div>{dirty && <p className="field-help">Save your changes before downloading.</p>}<p className="field-help">Use Video Editor to preview and export burned-in captions with your footage.</p></section>
      </aside></div>
      {selected && <section className="panel caption-edit-panel"><div className="section-heading"><div><h2>Edit caption {selectedIndex + 1}</h2><p>Source timing · {formatDuration(draft.durationUs / 1_000_000)} narration</p></div><div className="caption-cue-actions"><button className="button secondary" type="button" onClick={splitCue}><Scissors size={14} />Split words</button><button className="button secondary" type="button" disabled={selectedIndex === draft.cues.length - 1} onClick={mergeCue}><Merge size={14} />Merge next</button><button className="button secondary" type="button" onClick={() => { const nextId = draft.cues[selectedIndex + 1]?.id || draft.cues[selectedIndex - 1]?.id || ""; edit(doc => ({ ...doc, cues: doc.cues.filter(cue => cue.id !== selectedId) })); setSelectedId(nextId); setPage(0); }}><Trash2 size={14} />Delete cue</button></div></div><label htmlFor="caption-text">Caption text</label><textarea id="caption-text" value={selected.text} maxLength={200} rows={2} onChange={event => changeCue(cue => textChanged(cue, event.target.value))} /><div className="caption-time-fields"><div><label htmlFor="cue-start">Cue start (seconds)</label><input id="cue-start" type="number" step="0.001" min={0} value={(selected.startUs / 1_000_000).toFixed(3)} onChange={event => changeCue(cue => ({ ...cue, startUs: Math.round(Number(event.target.value) * 1_000_000) }))} /></div><div><label htmlFor="cue-end">Cue end (seconds)</label><input id="cue-end" type="number" step="0.001" min={0} value={(selected.endUs / 1_000_000).toFixed(3)} onChange={event => changeCue(cue => ({ ...cue, endUs: Math.round(Number(event.target.value) * 1_000_000) }))} /></div><button className="button secondary" type="button" onClick={() => changeCue(cue => ({ ...cue, words: [] }))}>Use cue timing only</button></div>{selected.words.length > 0 && !wordsAligned(selected) && <p className="caption-timing-note">Text changed its word count. Word highlighting is off for this cue; its cue timing still works. Edit the timed-word fields below to align individual words, or keep it as text-only.</p>}<details className="caption-word-details"><summary>Word timing and emphasis ({selected.words.length})</summary><p className="field-help">Changing cue boundaries does not invent new word alignment. Keep words within the cue, or use cue timing only.</p>{selected.words.map((word, index) => <div className="caption-word-row" key={index}><span>{index + 1}</span><label><span>Word</span><input aria-label={`Word ${index + 1} text`} value={word.text} maxLength={80} onChange={event => changeCue(cue => { const words = cue.words.map((item, itemIndex) => itemIndex === index ? { ...item, text: event.target.value } : item); return { ...cue, words, text: words.map(item => item.text).join(" ") }; })} /></label><label><span>Start sec</span><input aria-label={`Word ${index + 1} start`} type="number" step="0.001" value={(word.startUs / 1_000_000).toFixed(3)} onChange={event => changeCue(cue => ({ ...cue, words: cue.words.map((item, itemIndex) => itemIndex === index ? { ...item, startUs: Math.round(Number(event.target.value) * 1_000_000) } : item) }))} /></label><label><span>End sec</span><input aria-label={`Word ${index + 1} end`} type="number" step="0.001" value={(word.endUs / 1_000_000).toFixed(3)} onChange={event => changeCue(cue => ({ ...cue, words: cue.words.map((item, itemIndex) => itemIndex === index ? { ...item, endUs: Math.round(Number(event.target.value) * 1_000_000) } : item) }))} /></label><label className="caption-important"><input aria-label={`Emphasize word ${index + 1}`} type="checkbox" checked={word.important} onChange={event => changeCue(cue => ({ ...cue, words: cue.words.map((item, itemIndex) => itemIndex === index ? { ...item, important: event.target.checked } : item) }))} />Important</label></div>)}{selected.words.length === 0 && <p className="field-help">This is a text-only cue. It uses the cue start and end without per-word highlighting.</p>}</details></section>}
    </>}
    {dirty && <p className="field-help">Save or discard edits before switching projects. Downloads always use a saved revision.</p>}
  </div>;
}
