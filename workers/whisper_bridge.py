"""Offline Whisper subprocess. JSON lines on stdout; artifacts written atomically."""
import argparse
import json
import os
from pathlib import Path
import sys
import threading
import time

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")


def emit(event, **values):
    print(json.dumps({"type": event, **values}, ensure_ascii=False), flush=True)


def watch_parent(parent_pid):
    # A killed Node worker must not leave inference using CPU after its lease expires.
    if not parent_pid:
        return
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.WaitForSingleObject.restype = wintypes.DWORD
        handle = kernel.OpenProcess(0x00100000, False, parent_pid)
        if not handle:
            os._exit(3)
        while kernel.WaitForSingleObject(handle, 1000) == 0x00000102:
            pass
        os._exit(3)
    else:
        while os.getppid() == parent_pid:
            time.sleep(1)
        os._exit(3)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--model", choices=["tiny", "base", "small"], default="base")
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--input")
    parser.add_argument("--output")
    parser.add_argument("--duration-us", type=int, default=0)
    parser.add_argument("--language", default="auto")
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--parent-pid", type=int)
    args = parser.parse_args()
    if args.parent_pid:
        threading.Thread(target=watch_parent, args=(args.parent_pid,), daemon=True).start()
    from faster_whisper import WhisperModel
    if args.prepare:
        from faster_whisper.utils import download_model
        emit("stage", stage="Downloading model files")
        download_model(args.model, output_dir=str(Path(args.model_dir).resolve()))
    else:
        os.environ["HF_HUB_OFFLINE"] = "1"
    emit("stage", stage="Loading local Whisper model")
    model = WhisperModel(args.model_dir, device="cpu", compute_type="int8", cpu_threads=args.threads, num_workers=1, local_files_only=True)
    if args.prepare:
        emit("ready", model=args.model)
        return
    if not args.input or not args.output or args.duration_us <= 0:
        raise ValueError("Input, output, and source duration are required")
    emit("stage", stage="Detecting speech and language")
    segments, info = model.transcribe(args.input, language=None if args.language == "auto" else args.language,
        word_timestamps=True, vad_filter=True, vad_parameters={"min_silence_duration_ms": 500},
        beam_size=5, condition_on_previous_text=False, temperature=0)
    result_segments = []
    total_words = 0
    for segment in segments:
        start = max(0, min(args.duration_us, round(segment.start * 1_000_000)))
        end = max(start, min(args.duration_us, round(segment.end * 1_000_000)))
        words = []
        for word in segment.words or []:
            word_start = max(0, min(args.duration_us, round(word.start * 1_000_000)))
            word_end = max(word_start, min(args.duration_us, round(word.end * 1_000_000)))
            if word.word.strip():
                words.append({"text": word.word, "startUs": word_start, "endUs": word_end, "probability": word.probability})
        total_words += len(words)
        result_segments.append({"text": segment.text, "startUs": start, "endUs": end, "words": words})
        emit("progress", processedUs=end, words=total_words)
    result = {"version": 1, "model": args.model, "language": info.language,
        "languageProbability": info.language_probability, "durationUs": args.duration_us,
        "text": "".join(segment["text"] for segment in result_segments).strip(), "segments": result_segments}
    output = Path(args.output)
    temporary = output.with_suffix(".partial.json")
    with temporary.open("w", encoding="utf-8") as target:
        json.dump(result, target, ensure_ascii=False, allow_nan=False)
    os.replace(temporary, output)
    emit("complete", words=total_words)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        emit("error", message=f"{type(error).__name__}: {error}")
        sys.exit(1)
