import { wordsAligned, type CaptionDocument, type CaptionCue } from "./caption-model";
import type { JobView, WorkerView } from "./transcription-types";

export type Span = { startUs: number; endUs: number };
export type SilenceOptions = { thresholdDb: number; minimumMs: number; paddingMs: number };
export type SilenceCandidate = Span & { id: string; silenceStartUs: number; silenceEndUs: number };
export type SilenceAnalysis = { version: 1; sourceAssetId: string; durationUs: number; options: SilenceOptions; transcriptId: string | null; candidates: SilenceCandidate[]; detectedCount: number };
export type EditSegment = Span & { outputStartUs: number };
export type NarrationDocument = { version: 1; sourceAssetId: string; durationUs: number; analysisJobId: string; selectedIds: string[]; cuts: Span[]; segments: EditSegment[]; outputDurationUs: number };
export type NarrationView = {
  projectId: string; voiceoverId: string | null; durationUs: number; revision: number; worker: WorkerView;
  analysis: { jobId: string; result: SilenceAnalysis } | null;
  edit: { revision: number; document: NarrationDocument } | null;
  jobs: JobView[]; preview: { jobId: string; revision: number; durationUs: number } | null;
};
export class NarrationError extends Error { constructor(message: string, public status = 400) { super(message); } }
export const DEFAULT_SILENCE_OPTIONS: SilenceOptions = { thresholdDb: -35, minimumMs: 700, paddingMs: 180 };
export function silenceOptions(input: unknown): SilenceOptions {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new NarrationError("Send silence settings as an object.");
  const value = input as Record<string, unknown>;
  const field = (key: string, min: number, max: number) => {
    const v = value[key];
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) throw new NarrationError(`${key} must be an integer between ${min} and ${max}.`);
    return v;
  };
  return { thresholdDb: field("thresholdDb", -60, -15), minimumMs: field("minimumMs", 300, 10_000), paddingMs: field("paddingMs", 50, 1000) };
}

export function mergeSpans(spans: Span[]): Span[] {
  const result: Span[] = [];
  for (const item of [...spans].sort((a, b) => a.startUs - b.startUs)) {
    const last = result.at(-1);
    if (last && item.startUs <= last.endUs) last.endUs = Math.max(last.endUs, item.endUs);
    else result.push({ ...item });
  }
  return result;
}

export function suggestCuts(silences: Span[], durationUs: number, options: SilenceOptions, protectedWords: Span[] = []): SilenceCandidate[] {
  const protectedSpans = mergeSpans(protectedWords.map(word => ({ startUs: Math.max(0, word.startUs - 80_000), endUs: Math.min(durationUs, word.endUs + 80_000) })));
  const candidates: SilenceCandidate[] = [];
  let protectedIndex = 0;
  for (const silence of mergeSpans(silences)) {
    let fragments: Span[] = [{ startUs: Math.max(0, silence.startUs) + options.paddingMs * 1000, endUs: Math.min(durationUs, silence.endUs) - options.paddingMs * 1000 }];
    while (protectedIndex < protectedSpans.length && protectedSpans[protectedIndex].endUs <= silence.startUs) protectedIndex++;
    for (let index = protectedIndex; index < protectedSpans.length && protectedSpans[index].startUs < silence.endUs; index++) {
      const word = protectedSpans[index];
      fragments = fragments.flatMap(fragment => word.endUs <= fragment.startUs || word.startUs >= fragment.endUs ? [fragment] : [
        { startUs: fragment.startUs, endUs: Math.min(fragment.endUs, word.startUs) },
        { startUs: Math.max(fragment.startUs, word.endUs), endUs: fragment.endUs },
      ].filter(span => span.endUs > span.startUs));
    }
    for (const fragment of fragments) if (fragment.endUs - fragment.startUs >= 100_000) candidates.push({ ...fragment, id: `pause-${candidates.length + 1}`, silenceStartUs: Math.max(0, silence.startUs), silenceEndUs: Math.min(durationUs, silence.endUs) });
  }
  if (candidates.length > 500) throw new NarrationError("More than 500 cuts were detected. Increase the minimum pause or split this recording.", 422);
  return candidates;
}

export function buildNarrationEdit(analysis: SilenceAnalysis, analysisJobId: string, selected: unknown): NarrationDocument {
  if (!Array.isArray(selected) || selected.length > 500 || selected.some(id => typeof id !== "string") || new Set(selected).size !== selected.length) throw new NarrationError("Choose each detected pause at most once.");
  const byId = new Map(analysis.candidates.map(candidate => [candidate.id, candidate]));
  if (selected.some(id => !byId.has(id))) throw new NarrationError("A selected cut does not belong to this analysis.");
  const cuts = mergeSpans(selected.map(id => { const c = byId.get(id)!; return { startUs: c.startUs, endUs: c.endUs }; }));
  const segments: EditSegment[] = [];
  let source = 0, output = 0;
  for (const cut of [...cuts, { startUs: analysis.durationUs, endUs: analysis.durationUs }]) {
    if (cut.startUs > source) { segments.push({ startUs: source, endUs: cut.startUs, outputStartUs: output }); output += cut.startUs - source; }
    source = cut.endUs;
  }
  if (output < 100_000) throw new NarrationError("Keep at least 0.1 seconds of narration.", 422);
  return { version: 1, sourceAssetId: analysis.sourceAssetId, durationUs: analysis.durationUs, analysisJobId, selectedIds: [...selected], cuts, segments, outputDurationUs: output };
}

export function sourceTimeAt(segments: EditSegment[], outputUs: number) {
  const segment = segments.find(item => outputUs >= item.outputStartUs && outputUs < item.outputStartUs + item.endUs - item.startUs);
  return segment ? segment.startUs + outputUs - segment.outputStartUs : segments.at(-1)?.endUs ?? 0;
}

// Split cues at every cut. Aligned labels retain their true word spans. A custom
// unaligned rewrite remains text-only on each surviving fragment; no new alignment.
export function remapCaptions(document: CaptionDocument, edit: NarrationDocument): CaptionDocument {
  if (document.sourceAssetId !== edit.sourceAssetId || document.durationUs !== edit.durationUs) throw new NarrationError("Captions and cuts must use the same recording.", 409);
  const cues: CaptionCue[] = [];
  for (const cue of document.cues) {
    for (const [index, segment] of edit.segments.entries()) {
      const start = Math.max(cue.startUs, segment.startUs), end = Math.min(cue.endUs, segment.endUs);
      if (end <= start) continue;
      const offset = segment.outputStartUs - segment.startUs;
      const words = cue.words.filter(word => word.endUs > start && word.startUs < end).map(word => ({ ...word, startUs: Math.max(start, word.startUs) + offset, endUs: Math.min(end, word.endUs) + offset }));
      const aligned = wordsAligned(cue);
      if (aligned && !words.length) continue;
      cues.push({ id: `${cue.id}-segment-${index}`, startUs: start + offset, endUs: end + offset, text: aligned ? words.map(word => word.text).join(" ") : cue.text, words: aligned ? words : [] });
    }
  }
  return { ...document, durationUs: edit.outputDurationUs, cues };
}
