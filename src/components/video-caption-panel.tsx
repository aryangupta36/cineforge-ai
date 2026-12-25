"use client";

import { useEffect, useRef, useState } from "react";
import { textChanged, type CaptionDocument, type CaptionView } from "@/lib/caption-model";

export function VideoCaptionPanel({ projectId, view, selectedId, onSelect, onDirty, onSaved, blocked }: { projectId: string; view: CaptionView; selectedId: string; onSelect: (id: string, sourceUs: number) => void; onDirty: (dirty: boolean) => void; onSaved: (view: CaptionView) => Promise<void>; blocked: boolean }) {
  const [draft, setDraft] = useState<CaptionDocument | null>(view.track ? structuredClone(view.track.document) : null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const dirty = Boolean(draft && JSON.stringify(draft) !== JSON.stringify(view.track?.document));
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  useEffect(() => { if (!dirtyRef.current) setDraft(view.track ? structuredClone(view.track.document) : null); }, [view]);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const cue = draft?.cues.find(cue => cue.id === selectedId) || draft?.cues[0];
  function change(update: Partial<NonNullable<typeof cue>>) { if (draft && cue) setDraft({ ...draft, cues: draft.cues.map(item => item.id === cue.id ? { ...item, ...update } : item) }); }
  async function save() {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/projects/${projectId}/captions`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: view.revision, document: draft }) });
      const value = await response.json(); if (!response.ok) throw new Error(value.error || "Captions could not be saved.");
      const saved = value as CaptionView; dirtyRef.current = false; setDraft(structuredClone(saved.track!.document)); await onSaved(saved);
    } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); }
  }
  if (!draft || !cue) return null;
  return <section className="panel video-caption-panel"><div className="section-heading"><div><h2>Caption editing</h2><p>Changes update the saved Caption Studio track.</p></div><span className="muted-badge">{dirty ? "UNSAVED" : `REVISION ${view.revision}`}</span></div><label>Caption cue<select aria-label="Caption cue" value={cue.id} disabled={busy || blocked} onChange={event => { const chosen = draft.cues.find(cue => cue.id === event.target.value)!; onSelect(chosen.id, chosen.startUs); }}>{draft.cues.map((cue, index) => <option key={cue.id} value={cue.id}>{index + 1}. {cue.text.slice(0, 70)}</option>)}</select></label><label>Timeline caption text<textarea aria-label="Timeline caption text" value={cue.text} rows={2} disabled={busy || blocked} onChange={event => change(textChanged(cue, event.target.value))} /></label><div className="video-options-grid"><label>Caption source start (seconds)<input type="number" min="0" step="0.01" value={cue.startUs / 1_000_000} disabled={busy || blocked} onChange={event => change({ startUs: Math.round(Number(event.target.value) * 1_000_000) })} /></label><label>Caption source end (seconds)<input type="number" min="0" step="0.01" value={cue.endUs / 1_000_000} disabled={busy || blocked} onChange={event => change({ endUs: Math.round(Number(event.target.value) * 1_000_000) })} /></label></div><p className="field-help">Times refer to the original recording; silence cuts are applied automatically in the rendered video. Timed words must remain inside the cue. Caption Studio provides fonts, colours, emphasis and detailed word timing.</p><div className="caption-cue-actions"><button className="button primary" disabled={!dirty || busy || blocked} onClick={save}>Save timeline captions</button><button className="button" disabled={!dirty || busy || blocked} onClick={() => { setDraft(structuredClone(view.track!.document)); setError(""); }}>Discard caption changes</button><button className="button" disabled={!cue.words.length || busy || blocked} onClick={() => change({ words: [] })}>Use cue timing only</button></div>{error && <p className="error-message" role="alert">{error}</p>}</section>;
}
