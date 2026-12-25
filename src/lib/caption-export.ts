import { captionRuns, captionWidth, wordsAligned, type CaptionCue, type CaptionDocument, type CaptionStyle } from "./caption-model";

export function srtTime(timeUs: number) {
  const ms = Math.round(timeUs / 1000);
  return `${String(Math.floor(ms / 3_600_000)).padStart(2, "0")}:${String(Math.floor(ms / 60_000) % 60).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`;
}

function safeSrtText(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function exportSrt(document: CaptionDocument) {
  return document.cues.map((cue, index) => `${index + 1}\r\n${srtTime(cue.startUs)} --> ${srtTime(cue.endUs)}\r\n${safeSrtText(cue.text)}\r\n`).join("\r\n");
}

function assTime(timeUs: number) {
  const cs = Math.round(timeUs / 10_000);
  return `${Math.floor(cs / 360_000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}
export function assColor(hex: string) { return `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`; }
function styleColor(hex: string) { return `&H00${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`; }

export function escapeAss(text: string) {
  // libass supports escaped literal braces. A word joiner breaks user-entered
  // sequences such as backslash-N without changing the visible characters.
  return text.replace(/\\/g, "\\\u2060").replace(/{/g, "\\{").replace(/}/g, "\\}").replace(/\r?\n/g, "\\N");
}

function cueBody(cue: CaptionCue, style: CaptionStyle) {
  if (!wordsAligned(cue) || style.highlight === "none") return escapeAss(cue.text);
  const spoken = style.highlight === "spoken" || style.highlight === "both";
  const important = style.highlight === "important" || style.highlight === "both";
  return captionRuns(cue).map(({ word, text, prefix }) => {
    const base = important && word.important ? style.highlightColor : style.textColor;
    let tags = `\\1c${assColor(base)}`;
    if (spoken && word.endUs > word.startUs) {
      const start = Math.round((word.startUs - cue.startUs) / 1000);
      const end = Math.round((word.endUs - cue.startUs) / 1000);
      // A zero t2 means the whole event duration in ASS; use a 1 ms
      // transition so a word starting at the cue boundary highlights at once.
      tags += `\\t(${start},${start + 1},\\1c${assColor(style.highlightColor)})\\t(${end},${end + 1},\\1c${assColor(base)})`;
    }
    return `${escapeAss(prefix)}{${tags}}${escapeAss(text)}`;
  }).join("");
}

export function exportAss(document: CaptionDocument) {
  const style = document.style;
  const header = `[Script Info]\nTitle: CineForge AI Captions\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,${style.fontFamily},${style.fontSize},${styleColor(style.textColor)},${styleColor(style.highlightColor)},${styleColor(style.outlineColor)},&H80000000,${style.bold ? -1 : 0},0,0,0,100,100,0,0,1,${style.outlineWidth},0,5,192,192,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  return header + document.cues.map(cue => {
    const start = assTime(cue.startUs);
    // ASS timestamps have centisecond precision. Retain even very short cues.
    const end = assTime(Math.max(cue.endUs, Math.round(cue.startUs / 10_000) * 10_000 + 10_000));
    const animation = style.animation === "fade" ? "\\fad(120,120)" : style.animation === "pop" ? "\\fscx94\\fscy94\\t(0,120,\\fscx100\\fscy100)" : "";
    const tags = `\\an5\\pos(${Math.round(1920 * style.x / 100)},${Math.round(1080 * style.y / 100)})${animation}`;
    const margin = Math.ceil((1920 - captionWidth(style)) / 2);
    return `Dialogue: 0,${start},${end},Default,,${margin},${margin},0,,{${tags}}${cueBody(cue, style)}\n`;
  }).join("");
}
