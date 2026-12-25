import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { whisperPython } from "../src/lib/whisper-config";

export function runPython(args: string[], signal: AbortSignal, onEvent: (event: Record<string, unknown>) => void) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(whisperPython(), ["-u", path.resolve("workers/whisper_bridge.py"), ...args, "--parent-pid", String(process.pid)], {
      windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1", HF_HUB_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1" },
    });
    let errorText = "";
    let spawnError: Error | undefined;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
      try {
        const event = JSON.parse(line) as Record<string, unknown>;
        if (event.type === "error") errorText = String(event.message).slice(-2000);
        onEvent(event);
      } catch { /* Diagnostic output is not progress. */ }
    });
    child.stderr.on("data", data => { errorText = (errorText + data.toString()).slice(-2000); });
    child.on("error", error => { spawnError = error; });
    const cancel = () => { child.kill(); };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    child.once("close", code => {
      lines.close();
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) reject(new DOMException("Transcription interrupted", "AbortError"));
      else if (spawnError) reject(new Error(`Cannot start local Whisper: ${spawnError.message}`));
      else if (code !== 0) reject(new Error(errorText || `Whisper exited with code ${code}.`));
      else resolve();
    });
  });
}
