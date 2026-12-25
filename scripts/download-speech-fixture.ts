import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const source = "https://raw.githubusercontent.com/openai/whisper/main/tests/jfk.flac";
const expected = "63a4b1e4c1dc655ac70961ffbf518acd249df237e5a0152faae9a4a836949715";
const target = path.resolve(".test-output/fixtures/jfk.flac");
const digest = (buffer: Uint8Array) => createHash("sha256").update(buffer).digest("hex");

async function main() {
  try { if (digest(await readFile(target)) === expected) { console.log("Speech fixture is already verified."); return; } } catch { /* First setup. */ }
  const response = await fetch(source, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Fixture download failed: HTTP ${response.status}`);
  const buffer = new Uint8Array(await response.arrayBuffer());
  if (digest(buffer) !== expected) throw new Error("Speech fixture checksum changed. Review the upstream recording before using it.");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, buffer);
  console.log("Downloaded and verified the upstream Whisper JFK speech fixture.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
