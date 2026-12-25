"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import { AudioLines, Check, Download, Film, LoaderCircle, Music2, Play, Upload, X } from "lucide-react";
import { formatBytes, formatDuration, type AssetKind, type MediaAsset } from "@/lib/media-types";

type Transfer = { id: string; name: string; progress: number; status: "queued" | "uploading" | "validating" | "done" | "failed" | "cancelled"; error?: string };
const categories = [
  { kind: "VOICEOVER" as const, label: "Voiceover", description: "Your recorded narration · MP3 / WAV", icon: AudioLines, accept: ".mp3,.wav" },
  { kind: "VIDEO" as const, label: "Video clips", description: "Your original footage · MP4 / MOV", icon: Film, accept: ".mp4,.mov" },
  { kind: "MUSIC" as const, label: "Background music", description: "An optional soundtrack · MP3 / WAV", icon: Music2, accept: ".mp3,.wav" },
];

export function SourceMaterial({ projectId, initialAssets, maxBytes }: { projectId: string; initialAssets: MediaAsset[]; maxBytes: number }) {
  const [assets, setAssets] = useState(initialAssets);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState(false);
  const [notice, setNotice] = useState("");
  const request = useRef<XMLHttpRequest | null>(null);
  const cancelled = useRef(false);
  const locked = useRef(false);
  const router = useRouter();
  const selected = assets.find(asset => asset.id === selectedId) || assets.find(asset => asset.kind === "VIDEO") || assets[0];
  const mediaUrl = (asset: MediaAsset) => `/api/projects/${projectId}/assets/${asset.id}/media`;

  function updateTransfer(id: string, patch: Partial<Transfer>) {
    setTransfers(current => current.map(item => item.id === id ? { ...item, ...patch } : item));
  }

  function transfer(file: File, kind: AssetKind, id: string) {
    return new Promise<MediaAsset>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      request.current = xhr;
      xhr.open("POST", `/api/projects/${projectId}/assets?${new URLSearchParams({ kind, name: file.name })}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.timeout = 30 * 60_000;
      xhr.upload.onprogress = event => {
        if (event.lengthComputable) updateTransfer(id, { progress: Math.round(event.loaded / event.total * 100) });
      };
      xhr.upload.onload = () => updateTransfer(id, { status: "validating", progress: 100 });
      xhr.onload = () => {
        try {
          const body = JSON.parse(xhr.responseText);
          if (xhr.status < 200 || xhr.status >= 300) reject(new Error(body.error || "Upload failed. Please retry."));
          else resolve(body as MediaAsset);
        } catch { reject(new Error("The server returned an unreadable response. Please retry.")); }
      };
      xhr.onerror = () => reject(new Error("The local server could not be reached. Check it is running and retry."));
      xhr.ontimeout = () => reject(new Error("The upload timed out. Try again with a smaller file."));
      xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
      xhr.send(file);
    });
  }

  async function importFiles(event: ChangeEvent<HTMLInputElement>, kind: AssetKind) {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = "";
    if (!files.length || locked.current) return;
    locked.current = true;
    cancelled.current = false;
    setBusy(true);
    setNotice("");
    const queue: Transfer[] = files.map(file => ({ id: crypto.randomUUID(), name: file.name, progress: 0, status: "queued" }));
    setTransfers(queue);
    try {
      for (let index = 0; index < files.length; index++) {
        const item = queue[index];
        const file = files[index];
        if (cancelled.current) { updateTransfer(item.id, { status: "cancelled" }); continue; }
        if (!file.size || file.size > maxBytes) {
          updateTransfer(item.id, { status: "failed", error: file.size ? `File exceeds the ${formatBytes(maxBytes)} limit.` : "The file is empty." });
          continue;
        }
        updateTransfer(item.id, { status: "uploading" });
        try {
          const asset = await transfer(file, kind, item.id);
          setAssets(current => [...current, asset]);
          setSelectedId(asset.id);
          setPlaybackError(false);
          updateTransfer(item.id, { status: "done", progress: 100 });
        } catch (error) {
          const aborted = error instanceof DOMException && error.name === "AbortError";
          updateTransfer(item.id, { status: aborted ? "cancelled" : "failed", error: aborted ? undefined : error instanceof Error ? error.message : "Upload failed." });
        }
      }
    } finally {
      request.current = null;
      // Reconcile cancellation races with the authoritative server state.
      try {
        const response = await fetch(`/api/projects/${projectId}/assets`);
        if (response.ok) setAssets(await response.json());
      } catch { /* Keep successfully confirmed local state. */ }
      locked.current = false;
      setBusy(false);
      router.refresh();
    }
  }

  function cancel() { cancelled.current = true; request.current?.abort(); }

  async function remove(asset: MediaAsset) {
    if (locked.current) return;
    locked.current = true;
    setRemoving(asset.id);
    setNotice("");
    try {
      const response = await fetch(`/api/projects/${projectId}/assets/${asset.id}`, { method: "DELETE" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not remove this item.");
      setAssets(current => current.filter(item => item.id !== asset.id));
      setNotice(body.message);
      setPlaybackError(false);
      router.refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not reach the local server."); }
    finally { setRemoving(null); locked.current = false; }
  }

  return <>
    <section className="panel project-media">
      <div className="section-heading"><div><h2>Your source material</h2><p>Start with your voiceover, then bring in the footage.</p></div><span className="muted-badge">{assets.length} IMPORTED</span></div>
      <div className="media-grid">{categories.map(({ kind, label, description, icon: Icon, accept }) => {
        const count = assets.filter(asset => asset.kind === kind).length;
        const filled = kind !== "VIDEO" && count > 0;
        const disabled = busy || Boolean(removing) || filled;
        return <div className={`media-slot ${count ? "has-media" : ""}`} key={kind}><Icon size={29} strokeWidth={1.3} /><h3>{label}{count > 0 && <span className="count-chip">{count}</span>}</h3><p>{description}</p><label className={`button ${filled ? "secondary" : "primary"} file-button ${disabled ? "disabled" : ""}`}><input type="file" aria-label={`Import ${label.toLowerCase()}`} accept={accept} multiple={kind === "VIDEO"} disabled={disabled} onChange={event => void importFiles(event, kind)} />{filled ? <><Check size={14} />Imported</> : <><Upload size={14} />{kind === "VIDEO" ? "Choose clips" : "Choose file"}</>}</label><small>{filled ? "Remove the existing item to replace it." : kind === "VIDEO" ? "Select multiple clips at once." : kind === "MUSIC" ? "Optional · one music track per project" : "One master voiceover per project"}</small></div>;
      })}</div>
      <p className="field-help">Up to {formatBytes(maxBytes)} per file. Files are copied to local storage and checked with FFprobe. Your original files remain untouched.</p>
      {transfers.length > 0 && <div className="upload-queue"><div className="section-heading"><h3>{busy ? "Importing your media" : "Import results"}</h3>{busy && <button type="button" className="text-button" onClick={cancel}><X size={14} />Cancel remaining</button>}</div>{transfers.map(item => <div className="upload-item" key={item.id}><div className="upload-item-top"><span>{item.name}</span><small>{item.status === "uploading" ? `${item.progress}% transferred` : item.status === "validating" ? "Checking media…" : item.status === "done" ? "Imported" : item.status === "queued" ? "Waiting" : item.status === "cancelled" ? "Cancelled" : "Failed"}</small>{["uploading", "validating"].includes(item.status) && <LoaderCircle size={13} className="spin" />}{item.status === "done" && <Check size={13} />}</div>{item.status === "uploading" && <progress max={100} value={item.progress} aria-label={`Upload progress for ${item.name}`} />}{item.error && <p role="alert" className="error-message">{item.error}</p>}</div>)}</div>}
      {notice && <p role="status" className="media-notice">{notice}</p>}
    </section>
    <div className="source-workspace">
      <section className="panel source-preview"><div className="section-heading"><h2>Source preview</h2><span className="muted-badge">ORIGINAL MEDIA</span></div>
        {selected ? <><div className={`player-stage ${selected.kind !== "VIDEO" ? "audio-stage" : ""}`}>{selected.kind === "VIDEO" ? <video key={selected.id} src={mediaUrl(selected)} controls playsInline preload="metadata" onError={() => setPlaybackError(true)} aria-label={`Preview ${selected.originalName}`} /> : <><AudioLines size={45} strokeWidth={1} /><span>{selected.kind === "VOICEOVER" ? "YOUR VOICEOVER" : "YOUR SOUNDTRACK"}</span><audio key={selected.id} src={mediaUrl(selected)} controls preload="metadata" onError={() => setPlaybackError(true)} aria-label={`Preview ${selected.originalName}`} /></>}</div><div className="preview-details"><h3>{selected.originalName}</h3><p>{formatDuration(selected.durationSeconds)} <span>·</span> {formatBytes(selected.sizeBytes)}{selected.width && <> <span>·</span> {selected.width} × {selected.height}</>}{selected.fps && <> <span>·</span> {Number(selected.fps.toFixed(2))} FPS</>}</p><p className="codec-details">{[selected.videoCodec, selected.audioCodec, selected.sampleRate ? `${selected.sampleRate} Hz` : null, selected.channels ? `${selected.channels} ch` : null].filter(Boolean).join(" · ")}</p><a className="text-link" href={`${mediaUrl(selected)}?download=1`}><Download size={13} />Download original</a></div>{playbackError && <p role="alert" className="playback-error">This browser cannot play this file, or the local file is unavailable. Try downloading the original. Some source codecs cannot play directly in the browser. Generate Edit in Video Editor creates a compatible H.264 preview using FFmpeg.</p>}</> : <div className="preview-empty"><Play size={35} strokeWidth={1} /><h3>Your sources take the stage here.</h3><p>Import media to preview it and seek through the original recording.</p></div>}
        <p className="field-help">This player previews one original source at a time. The combined editing timeline and final render arrive in later milestones.</p>
      </section>
      <section className="panel source-library"><div className="section-heading"><h2>Clip library</h2><span className="count-chip">{assets.length}</span></div>{!assets.length ? <p className="field-help">Your imported clips, voiceover, and music will appear here.</p> : <div className="asset-list">{assets.map(asset => {
        const Icon = asset.kind === "VIDEO" ? Film : asset.kind === "VOICEOVER" ? AudioLines : Music2;
        return <div className={`asset-row ${selected?.id === asset.id ? "selected" : ""}`} key={asset.id}><button type="button" className="asset-select" aria-label={`Preview ${asset.originalName}`} aria-pressed={selected?.id === asset.id} onClick={() => { setSelectedId(asset.id); setPlaybackError(false); }}><Icon size={18} /><span><strong>{asset.originalName}</strong><small>{asset.kind === "VIDEO" ? "Video clip" : asset.kind === "VOICEOVER" ? "Voiceover" : "Music"} · {formatDuration(asset.durationSeconds)} · {formatBytes(asset.sizeBytes)}</small></span></button><button type="button" className="remove-asset" title="Remove from project; keep imported original on disk" aria-label={`Remove ${asset.originalName} from project`} disabled={busy || Boolean(removing)} onClick={() => void remove(asset)}>{removing === asset.id ? <LoaderCircle size={14} className="spin" /> : <X size={14} />}</button></div>;
      })}</div>}<p className="field-help">Removing an item clears it from this project and keeps the imported original on disk.</p></section>
    </div>
  </>;
}
