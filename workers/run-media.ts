import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { whisperPython } from "../src/lib/whisper-config";

export function runMedia(plan: string, signal: AbortSignal, onEvent: (event: Record<string, unknown>) => void) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(whisperPython(), ["-u", path.resolve("workers/media_bridge.py"), "--plan", plan], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" },
    });
    let details = "", spawnError: Error | undefined;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
      try { const event = JSON.parse(line) as Record<string, unknown>; if (event.type === "error") details = String(event.message).slice(-2000); onEvent(event); }
      catch { /* Process diagnostics are not progress events. */ }
    });
    child.stderr.on("data", data => { details = (details + data.toString()).slice(-2000); });
    child.stdin.on("error", () => { /* The child can exit before cancellation. */ });
    child.on("error", error => { spawnError = error; });
    // Closing the pipe lets Python kill and reap its current FFmpeg process.
    const cancel = () => { child.stdin.end(); };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    child.once("close", code => {
      lines.close(); signal.removeEventListener("abort", cancel);
      if (signal.aborted) reject(new DOMException("Media task interrupted", "AbortError"));
      else if (spawnError) reject(new Error(`Cannot start the local media processor: ${spawnError.message}`));
      else if (code !== 0) reject(new Error(details || `Media processor exited with code ${code}.`));
      else resolve();
    });
  });
}
