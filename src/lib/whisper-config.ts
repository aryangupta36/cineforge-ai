import path from "node:path";
import { existsSync } from "node:fs";
import { db } from "./db";
import { MediaError } from "./media-storage";
import type { WorkerView } from "./transcription-types";

export const WORKER_LEASE_MS = 15_000;
export const MODEL_NAMES = ["tiny", "base", "small"] as const;

export function whisperModel() {
  const model = process.env.WHISPER_MODEL || "base";
  if (!(MODEL_NAMES as readonly string[]).includes(model)) throw new MediaError("WHISPER_MODEL must be tiny, base, or small.", 503);
  return model;
}

export function whisperThreads() {
  const threads = Number(process.env.WHISPER_THREADS || 4);
  if (!Number.isInteger(threads) || threads < 1 || threads > 8) throw new MediaError("WHISPER_THREADS must be between 1 and 8.", 503);
  return threads;
}

export function whisperPython() {
  return process.env.WHISPER_PYTHON || path.join(process.cwd(), ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
}

export function modelsRoot() {
  return path.resolve(/* turbopackIgnore: true */ process.env.WHISPER_MODELS_DIR || path.join(process.cwd(), "storage", "models"));
}

export function modelDirectory(model = whisperModel()) {
  if (!(MODEL_NAMES as readonly string[]).includes(model)) throw new MediaError("Unsupported Whisper model.", 400);
  return path.join(/* turbopackIgnore: true */ modelsRoot(), model);
}

export function modelIsReady(model = whisperModel()) {
  return ["model.bin", "config.json", "tokenizer.json"].every(file => existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ modelDirectory(model), file)));
}

export async function workerStatus(): Promise<WorkerView> {
  const worker = await db.workerState.findUnique({ where: { id: "media" } });
  const now = Date.now();
  return {
    online: Boolean(worker?.ownerId && worker.leaseUntil && worker.leaseUntil.getTime() > now && worker.heartbeatAt && now - worker.heartbeatAt.getTime() < WORKER_LEASE_MS),
    modelReady: modelIsReady(), pythonReady: existsSync(/* turbopackIgnore: true */ whisperPython()),
    model: whisperModel(), heartbeatAt: worker?.heartbeatAt?.toISOString() ?? null,
  };
}
