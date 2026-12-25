import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

async function probe(command: string) {
  try {
    const { stdout } = await execute(command, ["-version"], {
      windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024,
    });
    return { available: true, version: stdout.split(/\r?\n/)[0] };
  } catch {
    return { available: false, version: "Not detected. Check the executable path and restart the app." };
  }
}

export async function systemStatus() {
  const [ffmpeg, ffprobe] = await Promise.all([
    probe(process.env.FFMPEG_PATH || "ffmpeg"),
    probe(process.env.FFPROBE_PATH || "ffprobe"),
  ]);
  return { node: process.version, ffmpeg, ffprobe };
}
