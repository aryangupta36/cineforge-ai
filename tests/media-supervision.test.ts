import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";

test("media ownership pipe closes an actual FFmpeg process when its owner disappears", { timeout: 15_000 }, async () => {
  const python = process.env.WHISPER_PYTHON || path.resolve(".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const code = [
    "import json, sys, threading",
    "from workers import media_bridge as bridge",
    "threading.Thread(target=bridge.watch_owner, daemon=True).start()",
    "p = bridge.launch([sys.argv[1], '-hide_banner', '-nostdin', '-v', 'error', '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000', '-t', '60', '-f', 'null', '-'])",
    "print(json.dumps({'pid': p.pid}), flush=True)",
    "p.communicate()",
  ].join("\n");
  const bridge = spawn(python, ["-u", "-c", code, process.env.FFMPEG_PATH || "ffmpeg"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const closed = once(bridge, "close");
  let logs = "", output = "", pid = 0;
  bridge.stderr.on("data", data => { logs += data.toString(); });
  bridge.stdout.on("data", data => { output += data.toString(); });
  try {
    for (let i = 0; i < 100; i++) {
      if (output.includes("\n")) { pid = JSON.parse(output.split("\n")[0]).pid; break; }
      if (bridge.exitCode !== null) throw new Error(logs);
      await delay(50);
    }
    assert.ok(pid > 0, `FFmpeg did not start: ${logs}`);
    process.kill(pid, 0);
    // This is also what happens when the owning Node process is forcibly killed.
    bridge.stdin.end();
    const [exit] = await closed;
    // The main communicate() may return just before the watchdog calls _exit.
    assert.ok(exit === 3 || exit === 0, `Unexpected bridge exit: ${exit}; ${logs}`);
    let exited = false;
    for (let i = 0; i < 30; i++) {
      try { process.kill(pid, 0); } catch { exited = true; break; }
      await delay(50);
    }
    assert.equal(exited, true, "Orphan FFmpeg process survived its owner pipe");
  } finally {
    bridge.stdin.end();
    if (bridge.exitCode === null) { bridge.kill(); await closed; }
    if (pid) { try { process.kill(pid); } catch { /* Already reaped. */ } }
  }
});
