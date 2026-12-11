import os
import site
import sys
import wave
from pathlib import Path

if os.name == "nt":
    for root in [sys.prefix, *site.getsitepackages()]:
        nvidia_dir = Path(root) / "Lib" / "site-packages" / "nvidia"
        if not nvidia_dir.is_dir():
            nvidia_dir = Path(root) / "nvidia"
        if nvidia_dir.is_dir():
            for bin_dir in nvidia_dir.glob("*/bin"):
                os.add_dll_directory(str(bin_dir))
                os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")

import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.utils import download_model
from huggingface_hub.errors import LocalEntryNotFoundError
from opencc import OpenCC


def timestamp(seconds):
    minutes, remainder = divmod(round(seconds * 1000), 60000)
    hours, minutes = divmod(minutes, 60)
    seconds, milliseconds = divmod(remainder, 1000)
    return f"{hours:02}:{minutes:02}:{seconds:02},{milliseconds:03}"


def speech_cues(segments, duration):
    previous_end = 0.0
    for segment in segments:
        words = segment.words or []
        first = 0
        for index, word in enumerate(words):
            if index + 1 < len(words) and words[index + 1].start - word.end < 0.45:
                continue
            start, end = max(previous_end, words[first].start), min(duration, word.end)
            if end > start:
                yield start, end, "".join(item.word for item in words[first:index + 1]).strip()
                previous_end = end
            first = index + 1


def main():
    with wave.open(sys.argv[1], "rb") as source:
        duration = source.getnframes() / source.getframerate()
        samples = np.frombuffer(source.readframes(source.getnframes()), dtype="<i2").astype(np.float32) / 32768

    revision = "08e178d48790749d25932bbc082711ddcfdfbc4f"
    try:
        model_path = download_model("medium", revision=revision, local_files_only=True)
    except LocalEntryNotFoundError:
        model_path = download_model("medium", revision=revision)
    use_gpu = "--gpu" in sys.argv[3:]
    if use_gpu:
        try:
            model = WhisperModel(model_path, device="cuda", compute_type="float16")
        except Exception:
            model = WhisperModel(model_path, device="cpu", compute_type="int8", cpu_threads=min(6, os.cpu_count() or 1))
    else:
        model = WhisperModel(model_path, device="cpu", compute_type="int8", cpu_threads=min(6, os.cpu_count() or 1))
    segments, info = model.transcribe(
        samples,
        word_timestamps=True,
        condition_on_previous_text=False,
        language_detection_segments=3,
        vad_filter="--speech-only" in sys.argv[3:],
        vad_parameters={"min_silence_duration_ms": 400, "speech_pad_ms": 140},
    )
    converter = OpenCC("t2s") if info.language == "zh" else None
    blocks = []
    for start, end, text in speech_cues(segments, duration):
        if text:
            caption = converter.convert(text) if converter else text
            blocks.append(f"{len(blocks) + 1}\n{timestamp(start)} --> {timestamp(end)}\n{caption}\n")
    Path(sys.argv[2]).write_text("\n".join(blocks), encoding="utf-8")


if __name__ == "__main__":
    main()
