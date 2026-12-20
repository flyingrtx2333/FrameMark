"""Offline speech preparation. The input, speaker reference and intermediate files are temporary."""
import json
from pathlib import Path
import shutil
import subprocess
import sys

import numpy as np
import sherpa_onnx as sherpa
import soundfile as sf
from scipy.signal import resample_poly

MODELS = Path(sys.argv[1])
RATE = 16000


def isolate(samples):
    import torch
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    torch.set_num_threads(4)
    model = get_model("955717e8", repo=Path(torch.hub.get_dir()) / "checkpoints").eval()
    audio = torch.tensor(resample_poly(samples, model.samplerate, RATE))
    mix = audio.repeat(2, 1)
    with torch.inference_mode():
        result = apply_model(model, mix[None], shifts=0, device="cpu")
    vocals = result[0, model.sources.index("vocals")].mean(0).numpy()
    return resample_poly(vocals, RATE, model.samplerate)


def spans(samples, embedding):
    segmentation = sherpa.OfflineSpeakerSegmentationModelConfig(
        pyannote=sherpa.OfflineSpeakerSegmentationPyannoteModelConfig(
            model=str(MODELS / "sherpa-onnx-pyannote-segmentation-3-0/model.onnx")), num_threads=2)
    config = sherpa.OfflineSpeakerDiarizationConfig(
        segmentation=segmentation, embedding=embedding,
        clustering=sherpa.FastClusteringConfig(num_clusters=-1, threshold=0.5),
        min_duration_on=0.35, min_duration_off=0.45)
    result = sherpa.OfflineSpeakerDiarization(config).process(samples)
    segments = result.sort_by_start_time()
    # Exclude simultaneous speech. Split long turns at a nearby quiet frame.
    end = 0
    for index, seg in enumerate(segments):
        start = max(end, int(seg.start * RATE))
        end = max(end, int(seg.end * RATE))
        stop = min(len(samples), int(seg.end * RATE))
        if index + 1 < len(segments):
            stop = min(stop, int(segments[index + 1].start * RATE))
        while stop - start > 10 * RATE:
            left = start + 5 * RATE
            frames = samples[left:left + 4 * RATE].reshape(-1, 640)
            split = left + int(np.argmin(np.mean(frames ** 2, axis=1))) * 640 + 320
            yield seg.speaker, samples[start:split]
            start = split
        yield seg.speaker, samples[start:stop]


def transcribe(count):
    executable = shutil.which("whisper-cli")
    if not executable:
        raise RuntimeError("缺少 whisper-cli")
    for first in range(0, count, 50):
        args = [executable, "-m", str(MODELS / "ggml-base.bin"), "-l", "zh",
                "-np", "-nt", "-otxt", "--prompt", "以下是普通话简体中文。"]
        for i in range(first, min(first + 50, count)):
            args.extend(["-f", f"{i}.wav"])
        subprocess.run(args, check=True, stdout=subprocess.DEVNULL, timeout=1200)


def main():
    samples = sf.read("source.wav", dtype="float32")[0]
    if sys.argv[2] == "music":
        samples = isolate(samples)
    embedding = sherpa.SpeakerEmbeddingExtractorConfig(model=str(MODELS / "campplus.onnx"), num_threads=2)
    extractor = sherpa.SpeakerEmbeddingExtractor(embedding)

    def vector(audio):
        stream = extractor.create_stream()
        stream.accept_waveform(RATE, audio)
        stream.input_finished()
        values = np.array(extractor.compute(stream))
        return values / max(np.linalg.norm(values), 1e-8)

    ref, rate = sf.read("reference.wav", dtype="float32")
    ref = ref.mean(1) if ref.ndim > 1 else ref
    target = vector(resample_poly(ref, RATE, rate))
    items = []
    for person, clip in spans(samples, embedding):
        if len(clip) < RATE or np.max(np.abs(clip)) < 0.005 or np.mean(np.abs(clip) > 0.999) > 0.01:
            continue
        scaled = clip * min(5, 0.9 / np.max(np.abs(clip)))
        sf.write(f"{len(items)}.wav", scaled, RATE, subtype="PCM_16")
        items.append(dict(person=int(person), duration=len(clip) / RATE,
                          match=round(float(target @ vector(scaled)), 3)))
    transcribe(len(items))
    for i, item in enumerate(items):
        item["text"] = Path(f"{i}.wav.txt").read_text("utf-8").strip().replace("\n", "")
    Path("clips.json").write_text(json.dumps(items), "utf-8")


if __name__ == "__main__":
    main()
