import type { TranscriptData } from "./transcription-types";

export class CaptionError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export type CaptionWord = { text: string; startUs: number; endUs: number; important: boolean };
export type CaptionCue = { id: string; startUs: number; endUs: number; text: string; words: CaptionWord[] };
export type CaptionStyle = {
  fontFamily: string; fontSize: number; bold: boolean; textColor: string; highlightColor: string;
  outlineColor: string; outlineWidth: number; x: number; y: number;
  animation: "none" | "fade" | "pop"; highlight: "none" | "spoken" | "important" | "both";
};
export type CaptionDocument = {
  version: 1; width: 1920; height: 1080; sourceAssetId: string; transcriptId: string;
  durationUs: number; style: CaptionStyle; cues: CaptionCue[];
};
export type CaptionTrackView = { id: string; revision: number; transcriptId: string; document: CaptionDocument };
export type CaptionView = {
  projectId: string; voiceoverId: string | null; durationUs: number; latestTranscriptId: string | null;
  latestWordCount: number; revision: number; outdated: boolean; track: CaptionTrackView | null;
};

export const CAPTION_BODY_LIMIT = 8 * 1024 * 1024;
export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  fontFamily: "Arial", fontSize: 58, bold: true, textColor: "#FFFFFF", highlightColor: "#E6A16B",
  outlineColor: "#080A0D", outlineWidth: 3, x: 50, y: 86, animation: "fade", highlight: "spoken",
};
export const CAPTION_PRESETS = {
  clean: { label: "Clean", style: { ...DEFAULT_CAPTION_STYLE, animation: "none", highlight: "none", fontSize: 52, bold: false } as CaptionStyle },
  cinema: { label: "Cinema", style: { ...DEFAULT_CAPTION_STYLE, fontFamily: "Georgia", fontSize: 56, highlight: "important" } as CaptionStyle },
  punch: { label: "Punch", style: { ...DEFAULT_CAPTION_STYLE, fontFamily: "Impact", fontSize: 72, outlineWidth: 5, animation: "pop", highlight: "both", highlightColor: "#FFD84D" } as CaptionStyle },
  word: { label: "Word focus", style: { ...DEFAULT_CAPTION_STYLE } },
};

export function normalizedText(text: string) { return text.trim().replace(/\s+/gu, " "); }
export function wordsAligned(cue: CaptionCue) {
  return cue.words.length > 0 && normalizedText(cue.text) === normalizedText(cue.words.map(word => word.text).join(" "));
}

export function captionRuns(cue: CaptionCue) {
  if (!wordsAligned(cue)) return [];
  let remaining = cue.text.trim();
  return cue.words.map(word => {
    const pattern = normalizedText(word.text).split(" ").map(token => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
    const match = new RegExp(`^(\\s*)(${pattern})`, "u").exec(remaining);
    if (!match) throw new CaptionError("Caption words do not align with their display text.");
    remaining = remaining.slice(match[0].length);
    return { prefix: match[1], text: match[2], word };
  });
}

export function captionWidth(style: CaptionStyle) {
  return Math.max(200, Math.min(1536, Math.floor(1920 * 2 * Math.min(style.x, 100 - style.x) / 100 - 40)));
}

export function textChanged(cue: CaptionCue, text: string): CaptionCue {
  const parts = normalizedText(text).split(" ");
  const words = parts.length === cue.words.length ? cue.words.map((word, index) => ({ ...word, text: parts[index] })) : cue.words;
  return { ...cue, text, words };
}

export function groupCaptions(transcript: TranscriptData, sourceAssetId: string, transcriptId: string, style = DEFAULT_CAPTION_STYLE): CaptionDocument {
  const words = transcript.segments.flatMap(segment => segment.words).filter(word => word.text.trim());
  if (!words.length) throw new CaptionError("This transcript contains no spoken words. Choose a recording with speech before generating captions.", 422);
  const groups: CaptionWord[][] = [];
  let group: CaptionWord[] = [];
  for (const word of words) {
    const previous = group[group.length - 1];
    const nextText = [...group.map(item => item.text), word.text.trim()].join(" ");
    if (group.length && (group.length >= 7 || nextText.length > 64 || word.endUs - group[0].startUs > 3_000_000 || word.startUs - previous.endUs > 650_000)) {
      groups.push(group); group = [];
    }
    group.push({ text: word.text.trim(), startUs: word.startUs, endUs: word.endUs, important: false });
    if (/[.!?。！？]$/u.test(word.text.trim())) { groups.push(group); group = []; }
  }
  if (group.length) groups.push(group);
  const cues: CaptionCue[] = groups.map((items, index) => {
    const startUs = items[0].startUs;
    const nextStart = groups[index + 1]?.[0].startUs ?? transcript.durationUs;
    const endUs = Math.min(transcript.durationUs, nextStart, Math.max(startUs + 1000, items[items.length - 1].endUs + 120_000));
    return { id: `cue-${index + 1}`, startUs, endUs, text: items.map(word => word.text).join(" "), words: items };
  }).filter(cue => cue.endUs > cue.startUs);
  return parseCaptionDocument({ version: 1, width: 1920, height: 1080, sourceAssetId, transcriptId, durationUs: transcript.durationUs, style, cues }, { sourceAssetId, transcriptId, durationUs: transcript.durationUs });
}

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CaptionError("Invalid caption document.");
  return value as Record<string, unknown>;
};
const integer = (value: unknown, min: number, max: number, label: string) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new CaptionError(`${label} must be an integer between ${min} and ${max}.`);
  return value;
};
const textValue = (value: unknown, max: number, label: string, lines = false) => {
  if (typeof value !== "string") throw new CaptionError(`${label} must contain text.`);
  const text = value.trim().replace(/\r\n/g, "\n");
  if (!text || text.length > max || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text) || (!lines && /[\r\n]/u.test(text))) throw new CaptionError(`${label} is empty, too long, or contains unsupported control characters.`);
  if (lines && (text.split("\n").length > 2 || text.split("\n").some(line => !line.trim()))) throw new CaptionError("Each caption can contain one or two non-empty lines.");
  return text;
};

export function parseCaptionDocument(input: unknown, source: { sourceAssetId: string; transcriptId: string; durationUs: number }): CaptionDocument {
  const data = record(input);
  if (data.version !== 1 || data.width !== 1920 || data.height !== 1080 || data.sourceAssetId !== source.sourceAssetId || data.transcriptId !== source.transcriptId || data.durationUs !== source.durationUs) throw new CaptionError("Caption source, transcript, duration, or canvas does not match this project.");
  const raw = record(data.style);
  const fontFamily = textValue(raw.fontFamily, 80, "Font family");
  if (/[{},\\]/u.test(fontFamily)) throw new CaptionError("Font family cannot contain commas, braces, or backslashes.");
  const color = (value: unknown) => {
    if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value)) throw new CaptionError("Caption colours must use six-digit hex values.");
    return value.toUpperCase();
  };
  if (typeof raw.bold !== "boolean" || !["none", "fade", "pop"].includes(String(raw.animation)) || !["none", "spoken", "important", "both"].includes(String(raw.highlight))) throw new CaptionError("Invalid caption style options.");
  const style: CaptionStyle = {
    fontFamily, fontSize: integer(raw.fontSize, 24, 120, "Font size"), bold: raw.bold,
    textColor: color(raw.textColor), highlightColor: color(raw.highlightColor), outlineColor: color(raw.outlineColor),
    outlineWidth: integer(raw.outlineWidth, 0, 8, "Outline width"), x: integer(raw.x, 10, 90, "Horizontal position"), y: integer(raw.y, 5, 95, "Vertical position"),
    animation: raw.animation as CaptionStyle["animation"], highlight: raw.highlight as CaptionStyle["highlight"],
  };
  if (!Array.isArray(data.cues) || data.cues.length > 5000) throw new CaptionError("A caption track can contain at most 5,000 cues.");
  const seen = new Set<string>();
  let previousEnd = 0;
  let wordCount = 0;
  const cues = data.cues.map((inputCue, index): CaptionCue => {
    const cue = record(inputCue);
    if (typeof cue.id !== "string" || !/^[a-z0-9_-]{1,80}$/i.test(cue.id) || seen.has(cue.id)) throw new CaptionError("Caption IDs must be unique.");
    seen.add(cue.id);
    const startUs = integer(cue.startUs, 0, source.durationUs, `Cue ${index + 1} start`);
    const endUs = integer(cue.endUs, startUs + 1000, source.durationUs, `Cue ${index + 1} end`);
    if (startUs < previousEnd) throw new CaptionError(`Cue ${index + 1} overlaps the previous caption. Adjust its timing before saving.`);
    previousEnd = endUs;
    const text = textValue(cue.text, 200, `Cue ${index + 1} text`, true);
    if (!Array.isArray(cue.words) || cue.words.length > 50) throw new CaptionError("Each cue can contain at most 50 timed words.");
    wordCount += cue.words.length;
    if (wordCount > 50_000) throw new CaptionError("Caption tracks are limited to 50,000 timed words.");
    let previousWord = 0;
    const words = cue.words.map((inputWord): CaptionWord => {
      const word = record(inputWord);
      const start = integer(word.startUs, startUs, endUs, "Word start");
      const end = integer(word.endUs, start, endUs, "Word end");
      if (start < previousWord || typeof word.important !== "boolean") throw new CaptionError("Word timings must remain in order and inside their cue.");
      previousWord = start;
      return { text: textValue(word.text, 80, "Word text"), startUs: start, endUs: end, important: word.important };
    });
    return { id: cue.id, startUs, endUs, text, words };
  });
  return { version: 1, width: 1920, height: 1080, ...source, style, cues };
}

export function cueAt(cues: CaptionCue[], timeUs: number): CaptionCue | undefined {
  let low = 0, high = cues.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const cue = cues[middle];
    if (timeUs < cue.startUs) high = middle - 1;
    else if (timeUs >= cue.endUs) low = middle + 1;
    else return cue;
  }
  return undefined;
}
