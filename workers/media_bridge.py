"""FFmpeg silence analysis and bounded-memory, sample-accurate PCM narration cuts.

The Node owner holds stdin open. EOF (including a forced Node exit) terminates
the active FFmpeg child, so an expired worker lease cannot leave an orphan render.
"""
import argparse
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import wave

active_lock = threading.Lock()
active = None


def emit(kind, **values):
    print(json.dumps({"type": kind, **values}, ensure_ascii=False), flush=True)


def watch_owner():
    # Use the OS descriptor: a daemon blocked on BufferedReader.read would hold
    # Python's buffered-I/O lock during otherwise successful interpreter shutdown.
    os.read(sys.stdin.fileno(), 1)
    with active_lock:
        if active is not None and active.poll() is None:
            active.kill()
            active.wait(timeout=5)
    os._exit(3)


def launch(args, cwd=None):
    global active
    with active_lock:
        active = subprocess.Popen(args, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, creationflags=0x08000000 if os.name == "nt" else 0)
    return active


def error_reader(process, on_line=None):
    errors = []

    def read():
        for raw in process.stderr:
            line = raw.decode("utf-8", "replace").strip()
            errors.append(line)
            if len(errors) > 20:
                errors.pop(0)
            if on_line:
                on_line(line)
    thread = threading.Thread(target=read, daemon=True)
    thread.start()
    return thread, errors


def detect(plan):
    options = plan["options"]
    silences = []
    open_start = None
    overflow = False

    def log(line):
        nonlocal open_start, overflow
        start = re.search(r"silence_start: ([-+\deE.]+)", line)
        end = re.search(r"silence_end: ([-+\deE.]+)", line)
        if start:
            open_start = max(0, round(float(start.group(1)) * 1_000_000))
        if end and open_start is not None:
            silences.append({"startUs": open_start, "endUs": min(plan["durationUs"], round(float(end.group(1)) * 1_000_000))})
            open_start = None
        if len(silences) > 10_000:
            overflow = True
            process.kill()

    emit("stage", stage="Measuring quiet sections with FFmpeg")
    process = launch([plan["ffmpeg"], "-hide_banner", "-nostdin", "-nostats", "-threads", "2",
                      "-protocol_whitelist", "file", "-i", plan["input"], "-map", "0:a:0", "-vn",
                      "-af", f"silencedetect=noise={options['thresholdDb']}dB:d={options['minimumMs'] / 1000:.3f}",
                      "-progress", "pipe:1", "-f", "null", "-"])
    thread, errors = error_reader(process, log)
    for raw in process.stdout:
        line = raw.decode("ascii", "replace").strip()
        if line.startswith("out_time_us="):
            try:
                emit("progress", processedUs=max(0, int(line.split("=", 1)[1])))
            except ValueError:
                pass
    code = process.wait()
    thread.join()
    if overflow:
        raise ValueError("More than 10,000 quiet sections. Increase the minimum pause duration.")
    if code:
        raise RuntimeError("FFmpeg could not analyze the recording: " + "\n".join(errors)[-2000:])
    if open_start is not None:
        silences.append({"startUs": open_start, "endUs": plan["durationUs"]})
    return {"silences": silences}


def render(plan):
    rate, channels = plan["sampleRate"], plan["channels"]
    block = channels * 3
    segments = [(round(item["startUs"] * rate / 1_000_000), round(item["endUs"] * rate / 1_000_000)) for item in plan["document"]["segments"]]
    emit("stage", stage="Rendering approved cuts to lossless WAV")
    process = launch([plan["ffmpeg"], "-hide_banner", "-nostdin", "-v", "error", "-threads", "2",
                      "-protocol_whitelist", "file", "-i", plan["input"], "-map", "0:a:0", "-vn",
                      "-ar", str(rate), "-ac", str(channels), "-c:a", "pcm_s24le", "-f", "s24le", "pipe:1"])
    thread, errors = error_reader(process)
    position, segment_index, written, last_progress = 0, 0, 0, -1
    pending = b""
    with wave.open(plan["output"], "wb") as target:
        target.setnchannels(channels)
        target.setsampwidth(3)
        target.setframerate(rate)
        while True:
            chunk = process.stdout.read(65536)
            if not chunk:
                break
            pending += chunk
            length = len(pending) // block * block
            data, pending = pending[:length], pending[length:]
            count = length // block
            end = position + count
            while segment_index < len(segments):
                begin, finish = segments[segment_index]
                left, right = max(position, begin), min(end, finish)
                if right > left:
                    target.writeframesraw(data[(left - position) * block:(right - position) * block])
                    written += right - left
                if finish <= end:
                    segment_index += 1
                else:
                    break
            position = end
            second = position // rate
            if second != last_progress:
                emit("progress", processedUs=round(position / rate * 1_000_000))
                last_progress = second
    code = process.wait()
    thread.join()
    if code or pending or not written:
        raise RuntimeError("FFmpeg could not decode this recording: " + "\n".join(errors)[-2000:])
    actual_us = round(written / rate * 1_000_000)
    expected_us = plan["document"]["outputDurationUs"]
    tolerance_us = 100_000 + math.ceil(len(segments) * 1_000_000 / rate)
    if abs(actual_us - expected_us) > tolerance_us:
        raise ValueError("Decoded duration does not match the edit timeline. Re-import a complete recording.")
    emit("stage", stage="Verifying rendered audio")
    probe = launch([plan["ffprobe"], "-v", "error", "-show_entries", "format=duration:stream=codec_name,sample_rate,channels", "-of", "json", plan["output"]])
    stdout, stderr = probe.communicate(timeout=30)
    if probe.returncode:
        raise RuntimeError("FFprobe could not verify the rendered WAV: " + stderr.decode("utf-8", "replace")[-1000:])
    info = json.loads(stdout)
    stream = info["streams"][0]
    if stream["codec_name"] != "pcm_s24le" or int(stream["sample_rate"]) != rate or stream["channels"] != channels or abs(float(info["format"]["duration"]) * 1_000_000 - actual_us) > 100:
        raise ValueError("Rendered narration failed audio verification.")
    return {"durationUs": actual_us, "sampleRate": rate, "channels": channels}


def command(plan):
    """Run a server-compiled FFmpeg argument array, supervised by the owner pipe."""
    emit("stage", stage=plan.get("stage", "Rendering video"))
    process = launch([plan["ffmpeg"], "-hide_banner", "-nostdin", "-nostats", "-y",
                      "-filter_threads", "2", "-filter_complex_threads", "2", "-progress", "pipe:1"] + plan["args"], plan.get("cwd"))
    thread, errors = error_reader(process)
    for raw in process.stdout:
        line = raw.decode("ascii", "replace").strip()
        if line.startswith("out_time_us="):
            try:
                emit("progress", processedUs=max(0, int(line.split("=", 1)[1])))
            except ValueError:
                pass
    code = process.wait()
    thread.join()
    if code:
        raise RuntimeError("FFmpeg failed: " + "\n".join(errors)[-2000:])
    return {"complete": True}


def scenes(plan):
    emit("stage", stage="Detecting scene changes in footage")
    points = []
    overflow = False

    def log(line):
        nonlocal overflow
        match = re.search(r"pts_time:([-+\deE.]+)", line)
        if match:
            points.append(round(float(match.group(1)) * 1_000_000))
        if len(points) > 5000:
            overflow = True
            process.kill()

    process = launch([plan["ffmpeg"], "-hide_banner", "-nostdin", "-nostats", "-threads", "2", "-filter_threads", "2",
                      "-protocol_whitelist", "file", "-i", plan["input"], "-map", "0:v:0", "-an",
                      "-vf", "fps=2,scale=320:-2,select='gt(scene,0.35)',showinfo", "-progress", "pipe:1", "-f", "null", "-"])
    thread, errors = error_reader(process, log)
    for raw in process.stdout:
        line = raw.decode("ascii", "replace").strip()
        if line.startswith("out_time_us="):
            try:
                emit("progress", processedUs=max(0, int(line.split("=", 1)[1])))
            except ValueError:
                pass
    code = process.wait()
    thread.join()
    if overflow:
        raise ValueError("More than 5,000 scene boundaries. Split the footage into smaller clips.")
    if code:
        raise RuntimeError("Scene analysis failed: " + "\n".join(errors)[-2000:])
    return {"points": points}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--plan", required=True)
    args = parser.parse_args()
    threading.Thread(target=watch_owner, daemon=True).start()
    with open(args.plan, encoding="utf-8") as source:
        plan = json.load(source)
    actions = {"analyze": detect, "preview": render, "command": command, "scenes": scenes}
    if plan["action"] not in actions:
        raise ValueError("Unsupported media action")
    result = actions[plan["action"]](plan)
    output = Path(plan["result"])
    temporary = output.with_suffix(".partial.json")
    with temporary.open("w", encoding="utf-8") as target:
        json.dump(result, target, ensure_ascii=False, allow_nan=False)
    os.replace(temporary, output)
    emit("complete")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        with active_lock:
            if active is not None and active.poll() is None:
                active.kill()
                active.wait(timeout=5)
        emit("error", message=f"{type(error).__name__}: {error}")
        sys.exit(1)
