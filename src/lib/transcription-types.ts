export const TRANSCRIPTION_LANGUAGES = [
  ["auto", "Detect automatically"], ["en", "English"], ["hi", "Hindi"], ["ur", "Urdu"],
  ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["pt", "Portuguese"],
  ["ar", "Arabic"], ["ja", "Japanese"], ["ko", "Korean"], ["zh", "Chinese"], ["ru", "Russian"],
] as const;

export type WordTiming = { text: string; startUs: number; endUs: number; probability: number };
export type TranscriptData = {
  version: 1; model: string; language: string; languageProbability: number;
  durationUs: number; text: string;
  segments: { text: string; startUs: number; endUs: number; words: WordTiming[] }[];
};
export type TranscriptPreview = {
  id: string; text: string; model: string; language: string; languageProbability: number;
  wordCount: number; words: WordTiming[]; truncated: boolean;
};
export type JobView = {
  id: string; status: string; progress: number; stage: string; error: string | null;
  language: string; model: string; attempts: number; cancelRequested: boolean;
};
export type WorkerView = { online: boolean; modelReady: boolean; pythonReady: boolean; model: string; heartbeatAt: string | null };
export type TranscriptionView = { voiceoverId: string | null; job: JobView | null; transcriptId: string | null; transcript: TranscriptPreview | null; worker: WorkerView };

export function activeJob(status: string) { return status === "QUEUED" || status === "RUNNING"; }

export function validateTranscript(input: unknown, durationUs: number): TranscriptData {
  const data = input as TranscriptData;
  if (!data || data.version !== 1 || typeof data.text !== "string" || !Array.isArray(data.segments)
    || typeof data.language !== "string" || !Number.isFinite(data.languageProbability)
    || data.languageProbability < 0 || data.languageProbability > 1 || data.durationUs !== durationUs) {
    throw new Error("Whisper returned invalid transcript metadata.");
  }
  let previous = 0;
  const validTime = (start: number, end: number) => Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start && end <= durationUs;
  for (const segment of data.segments) {
    if (typeof segment.text !== "string" || !validTime(segment.startUs, segment.endUs) || !Array.isArray(segment.words)) throw new Error("Invalid transcript segment timing.");
    for (const word of segment.words) {
      if (typeof word.text !== "string" || !word.text.trim() || !validTime(word.startUs, word.endUs)
        || word.startUs < previous || !Number.isFinite(word.probability) || word.probability < 0 || word.probability > 1) {
        throw new Error("Invalid transcript word timing.");
      }
      previous = word.startUs;
    }
  }
  return data;
}
