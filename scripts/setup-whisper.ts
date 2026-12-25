import "dotenv/config";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { modelDirectory, modelsRoot, MODEL_NAMES, whisperModel, whisperPython, whisperThreads } from "../src/lib/whisper-config";

async function run(command: string, args: string[]) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: "inherit", env: { ...process.env, PYTHONIOENCODING: "utf-8", HF_HOME: path.join(modelsRoot(), ".hub"), HF_HUB_DISABLE_TELEMETRY: "1" } });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error(`Setup command exited with code ${code}.`)));
  });
}

async function main() {
  const modelIndex = process.argv.indexOf("--model");
  const model = modelIndex >= 0 ? process.argv[modelIndex + 1] : whisperModel();
  if (!(MODEL_NAMES as readonly string[]).includes(model)) throw new Error("Choose --model tiny, base, or small.");
  if (!existsSync(whisperPython())) {
    if (process.env.WHISPER_PYTHON) throw new Error("WHISPER_PYTHON does not point to an existing Python executable.");
    await run("python", ["-m", "venv", ".venv"]);
  }
  await run(whisperPython(), ["-m", "pip", "install", "--cache-dir", ".pip-cache", "-r", "workers/requirements.txt"]);
  await run(whisperPython(), ["-u", "workers/whisper_bridge.py", "--prepare", "--model", model, "--model-dir", modelDirectory(model), "--threads", String(whisperThreads())]);
  console.log(`Local ${model} model is ready. Start the worker with npm run worker.`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
