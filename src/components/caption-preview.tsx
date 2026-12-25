"use client";

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Captions, Play } from "lucide-react";
import { captionRuns, captionWidth, cueAt, wordsAligned, type CaptionDocument } from "@/lib/caption-model";

export function CaptionPreview({ document, projectId, audioRef, audioSrc, edited = false }: { document: CaptionDocument; projectId: string; audioRef: RefObject<HTMLAudioElement | null>; audioSrc?: string; edited?: boolean }) {
  const canvas = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.35);
  const [timeUs, setTimeUs] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!canvas.current) return;
    const observer = new ResizeObserver(entries => setScale(entries[0].contentRect.width / 1920));
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    let frame = 0;
    const sync = () => { setTimeUs(Math.round(audio.currentTime * 1_000_000)); if (!audio.paused) frame = requestAnimationFrame(sync); };
    const start = () => { cancelAnimationFrame(frame); sync(); };
    audio.addEventListener("play", start);
    audio.addEventListener("pause", start);
    audio.addEventListener("seeked", start);
    return () => { cancelAnimationFrame(frame); audio.removeEventListener("play", start); audio.removeEventListener("pause", start); audio.removeEventListener("seeked", start); };
  }, [audioRef, document.sourceAssetId, audioSrc]);
  const cue = cueAt(document.cues, timeUs);
  const style = document.style;
  const elapsedMs = cue ? (timeUs - cue.startUs) / 1000 : 0;
  const remainingMs = cue ? (cue.endUs - timeUs) / 1000 : 0;
  const opacity = style.animation === "fade" ? Math.max(0, Math.min(1, elapsedMs / 120, remainingMs / 120)) : 1;
  const grow = style.animation === "pop" ? 0.94 + 0.06 * Math.max(0, Math.min(1, elapsedMs / 120)) : 1;
  const textStyle: CSSProperties = {
    left: `${style.x}%`, top: `${style.y}%`, width: captionWidth(style), fontFamily: `"${style.fontFamily.replace(/["\\]/g, "")}", Arial, sans-serif`,
    fontSize: style.fontSize, fontWeight: style.bold ? 700 : 400, color: style.textColor,
    WebkitTextStroke: `${style.outlineWidth * 2}px ${style.outlineColor}`, paintOrder: "stroke fill",
    transform: `translate(-50%, -50%) scale(${grow})`, opacity,
  };
  return <section className="panel caption-preview-panel">
    <div className="section-heading"><div><h2><Captions size={17} />Live caption preview</h2><p>1920 × 1080 · synchronized to your {edited ? "edited narration" : "original voiceover"}</p></div><span className="muted-badge">16:9</span></div>
    <div className="caption-canvas" ref={canvas} data-testid="caption-canvas"><div className="caption-canvas-inner" style={{ transform: `scale(${scale})` }}><div className="caption-safe-frame" /><div className="caption-canvas-label">CINEFORGE AI <span>YOUR WORDS. YOUR STYLE.</span></div>{cue ? <div className="caption-overlay" style={textStyle} data-testid="caption-overlay">{wordsAligned(cue) && style.highlight !== "none" ? captionRuns(cue).map(({ word, prefix, text }, index) => {
      const speaking = (style.highlight === "spoken" || style.highlight === "both") && timeUs >= word.startUs && timeUs < word.endUs;
      const important = (style.highlight === "important" || style.highlight === "both") && word.important;
      return <span key={index}>{prefix}<span style={{ color: speaking || important ? style.highlightColor : style.textColor }} data-speaking={speaking || undefined}>{text}</span></span>;
    }) : cue.text}</div> : <div className="caption-no-cue"><Play size={80} strokeWidth={1} /><span>Play narration or select a caption.</span></div>}</div></div>
    <audio ref={audioRef} controls preload="metadata" src={audioSrc || `/api/projects/${projectId}/assets/${document.sourceAssetId}/media`} aria-label={edited ? "Edited caption narration" : "Caption narration"} onTimeUpdate={event => setTimeUs(Math.round(event.currentTarget.currentTime * 1_000_000))} onError={() => setError("Narration playback is unavailable. Reload or render the preview again.")} />
    <p className="field-help">Browser style preview. Font metrics may differ from FFmpeg/libass. Render a video preview to review the final burned-in appearance. SRT contains text and timing; ASS retains styling.</p>
    {error && <p role="alert" className="error-message">{error}</p>}
  </section>;
}
