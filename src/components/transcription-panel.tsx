"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AudioLines, CheckCircle2, Download, LoaderCircle, Play, X } from "lucide-react";
import { activeJob, TRANSCRIPTION_LANGUAGES, type TranscriptPreview, type TranscriptionView, type WordTiming } from "@/lib/transcription-types";
import { formatDuration } from "@/lib/media-types";

export function TranscriptionPanel({ projectId, voiceoverId }: { projectId: string; voiceoverId: string | null }) {
  const [view, setView] = useState<TranscriptionView | null>(null);
  const [transcript, setTranscript] = useState<TranscriptPreview | null>(null);
  const [language, setLanguage] = useState("auto");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [playhead, setPlayhead] = useState(-1);
  const known = useRef<string | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const running = Boolean(view?.job && activeJob(view.job.status));
  const url = `/api/projects/${projectId}/transcription`;

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function poll() {
      let next = 4000;
      try {
        const response = await fetch(`${url}?${new URLSearchParams(known.current ? { knownTranscriptId: known.current } : {})}`, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not load transcription status.");
        if (!live) return;
        const data = body as TranscriptionView;
        setView(data);
        if (data.transcript) { setTranscript(data.transcript); known.current = data.transcript.id; }
        if (!data.transcriptId) { setTranscript(null); known.current = null; }
        if (data.job && activeJob(data.job.status)) next = 1000;
      } catch (failure) {
        if (live) setError(failure instanceof Error ? failure.message : "The local server is unavailable.");
      } finally { if (live) timer = setTimeout(poll, next); }
    }
    void poll();
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [url]);

  async function start() {
    if (pending) return;
    setPending(true); setError("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ language }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not queue transcription.");
      setView(current => current ? { ...current, job: body } : current);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not reach the local server."); }
    finally { setPending(false); }
  }

  async function cancel() {
    if (!view?.job || pending) return;
    setPending(true); setError("");
    try {
      const response = await fetch(`/api/projects/${projectId}/jobs/${view.job.id}/cancel`, { method: "POST" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not cancel transcription.");
      setView(current => current ? { ...current, job: body } : current);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not cancel transcription."); }
    finally { setPending(false); }
  }

  async function seek(word: WordTiming) {
    if (!audio.current) return;
    audio.current.currentTime = word.startUs / 1_000_000;
    try { await audio.current.play(); }
    catch { setError("This browser could not play the voiceover. Check source playback or download the recording."); }
  }

  return <section className="panel transcription-panel" aria-label="Voiceover transcription">
    <div className="section-heading"><div><h2><AudioLines size={18} />Voiceover transcription</h2><p>Local Whisper. Every word, tied to your recording.</p></div><span className="muted-badge">{view?.worker ? `${view.worker.model.toUpperCase()} · CPU` : "LOCAL WHISPER"}</span></div>
    {!voiceoverId ? <div className="transcription-empty"><AudioLines size={29} /><h3>Your voice comes first.</h3><p>Import a voiceover above to generate a transcript with word timestamps.</p></div> : <>
      <div className="transcription-controls"><div><label htmlFor={`language-${projectId}`}>Recording language</label><select id={`language-${projectId}`} value={language} disabled={running || pending} onChange={event => setLanguage(event.target.value)}>{TRANSCRIPTION_LANGUAGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div><button type="button" className="button primary" onClick={() => void start()} disabled={!view || !view.worker.modelReady || pending || running}>{pending || running ? <LoaderCircle size={16} className="spin" /> : transcript ? <CheckCircle2 size={16} /> : <Play size={16} />}{running ? "Transcription in progress" : transcript ? "Transcribe again" : "Transcribe voiceover"}</button>{running && <button type="button" className="button secondary" onClick={() => void cancel()} disabled={pending || view?.job?.cancelRequested}><X size={14} />{view?.job?.cancelRequested ? "Stopping…" : "Cancel job"}</button>}</div>
      {view && <p className="worker-indicator"><span className={`status-dot ${!view.worker.online ? "offline-dot" : ""}`} />{view.worker.online ? "Background worker connected" : "Worker offline · queued jobs will wait. Start it with npm run worker."}{!view.worker.modelReady && " Prepare the local model with npm run whisper:setup."}</p>}
      {view?.job && <div className={`job-progress job-${view.job.status.toLowerCase()}`} role="status"><div><strong>{view.job.stage}</strong><span>{view.job.status === "RUNNING" ? `${Math.floor(view.job.progress)}%` : view.job.status.toLowerCase()}</span></div>{activeJob(view.job.status) && <progress max={100} value={view.job.progress} aria-label="Transcription progress" />}{view.job.error && <p role="alert">{view.job.error}</p>}</div>}
      {transcript && <div className="transcript-result"><div className="transcript-heading"><div><h3>{transcript.wordCount ? "Your transcript" : "No speech detected"}</h3><p>{transcript.language.toUpperCase()} · {transcript.wordCount} words · {transcript.model} model</p></div><a className="button secondary" href={`${url}/${transcript.id}`}><Download size={14} />Download JSON</a></div><audio ref={audio} src={`/api/projects/${projectId}/assets/${voiceoverId}/media`} controls preload="metadata" aria-label="Transcript voiceover playback" onTimeUpdate={() => setPlayhead((audio.current?.currentTime ?? 0) * 1_000_000)} onError={() => setError("Voiceover playback is unavailable. Check the original recording in your source library.")} />{transcript.words.length ? <div className="timed-words" aria-label="Transcript words">{transcript.words.map((word, index) => <button type="button" key={`${index}-${word.startUs}`} className={playhead >= word.startUs && playhead < word.endUs ? "speaking" : ""} title={`${formatDuration(word.startUs / 1_000_000)} · ${Math.round(word.probability * 100)}% confidence`} aria-label={`Play word ${word.text.trim()} at ${(word.startUs / 1_000_000).toFixed(2)} seconds`} onClick={() => void seek(word)}>{word.text.trim()}</button>)}</div> : <p className="field-help">No spoken words were detected. Check the recording and selected language before trying again.</p>}{transcript.truncated && <p className="field-help">Showing the first 1,000 words. Download JSON for the complete transcript and original timestamps.</p>}<p className="field-help">Click a word to play from its timestamp. Recognition and timing can contain errors; review your recording. Open Caption Studio to edit captions, apply styles, and download SRT or ASS.</p></div>}
    </>}
    {transcript && transcript.wordCount > 0 && <Link className="button primary open-caption-studio" href={`/studio/captions?project=${projectId}`}><AudioLines size={15} />Open Caption Studio</Link>}
    {error && <p role="alert" className="error-message">{error}</p>}
  </section>;
}
