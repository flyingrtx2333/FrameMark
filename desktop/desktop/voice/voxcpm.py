"""FrameMark SSH worker. One model load per SSH session, one verified PCM stream per cue."""
import base64
import ctypes
import msvcrt
import hashlib
import io
import json
import os
from pathlib import Path
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time

BASE = Path("D:/ASMR/_xiaoyan_clean")
ROOT = BASE.parent / "_voice_studio"
REFERENCE = BASE / "frontdesk.wav"
REFERENCE_SHA = "2c184d5fdcda169462e964ef4c7a1d8f88b6542ce853309b9d81be4f2b906992"
STYLES = {
    "calm": (42, "普通话，平静温和。像夜里轻声和朋友说话。语速稍慢，吐字清楚，句尾自然收住。"),
    "soft": (73, "普通话女声，安静、放松、平稳。小声说话，停顿短而自然，声音清楚柔和。"),
}
OUTPUT = sys.stdout
sys.stdout = sys.stderr
sys.stderr.reconfigure(encoding="utf-8", errors="replace")
os.environ.update(HF_HUB_OFFLINE="1", OMP_NUM_THREADS="6")
sys.path.insert(0, str(BASE / "source/src"))


def event(stage, **data):
    print("FMVOICE " + json.dumps(dict(stage=stage, **data)), file=OUTPUT, flush=True)


def gpu():
    try:
        result = subprocess.check_output([
            "nvidia-smi", "--id=0", "--query-gpu=name,memory.free,utilization.gpu",
            "--format=csv,noheader,nounits",
        ], text=True, timeout=10)
        name, free, utilization = result.strip().split(", ")
        return name, int(free), int(utilization)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise ValueError("远程 NVIDIA 显卡不可用") from exc


def check():
    for item in ("source/src/voxcpm/__init__.py", "VoxCPM2/config.json",
                 "VoxCPM2/model.safetensors", "VoxCPM2/audiovae.pth", "frontdesk.wav"):
        if not (BASE / item).is_file():
            raise ValueError("远程缺少 " + item)
    if hashlib.sha256(REFERENCE.read_bytes()).hexdigest() != REFERENCE_SHA:
        raise ValueError("小Y参考音频与已确认的版本不一致")
    if not shutil.which("ffmpeg"):
        raise ValueError("远程缺少 FFmpeg")
    name, free, _ = gpu()
    event("ready", gpu=name, free=free)


def acquire(lock):
    if lock.tell() == 0:
        lock.write(b"1")
        lock.flush()
    deadline = time.monotonic() + 600
    while time.monotonic() < deadline:
        _, free, utilization = gpu()
        if free >= 6500 and utilization <= 45:
            lock.seek(0)
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                return
            except OSError:
                pass
        event("waiting")
        time.sleep(6)
    raise ValueError("显卡忙，请稍后重试")


def trim(audio, rate, np):
    window = rate // 100
    levels = np.max(np.abs(audio[:len(audio) // window * window].reshape(-1, window)), axis=1)
    active = np.flatnonzero(levels > np.max(levels) * 0.012)
    if not len(active):
        raise ValueError("模型生成了静音")
    start = max(0, active[0] * window - 4 * window)
    end = min(len(audio), (active[-1] + 1) * window + 8 * window)
    trimmed = audio[start:end].copy()
    ramp = rate // 200
    trimmed[:ramp] *= np.linspace(0, 1, ramp)
    trimmed[-ramp:] *= np.linspace(1, 0, ramp)
    return trimmed


def load_model():
    event("loading")
    import numpy as np
    import soundfile as sf
    import torch
    from voxcpm import VoxCPM
    from voxcpm.model.voxcpm2 import LoRAConfig

    torch.set_num_threads(6)
    adapter = LoRAConfig(enable_lm=True, enable_dit=True, enable_proj=False, r=8, alpha=16, dropout=0.0)
    model = VoxCPM.from_pretrained(str(BASE / "VoxCPM2"), load_denoiser=False, lora_config=adapter,
                                   optimize=False, device="cuda")
    model.set_lora_enabled(False)
    rate = model.tts_model.sample_rate
    if rate != 48000:
        raise ValueError("音声模型采样率不匹配")
    return model, rate, np, sf


def select_version(model, adapter):
    model.set_lora_enabled(False)
    if not adapter:
        return
    key = adapter["id"]
    if key in ("xy44", "xy88"):
        folder = BASE.parent / "_xiaoyan_voxcpm2_20261204/checkpoints" / f"step_{int(key[2:]):07d}"
    else:
        import uuid
        folder = ROOT / ("train-" + str(uuid.UUID(key))) / "checkpoints/latest"
    if getattr(model, "_fm_adapter", None) != adapter["digest"]:
        weights = folder / "lora_weights.safetensors"
        if not weights.is_file() or hashlib.sha256(weights.read_bytes()).hexdigest() != adapter["digest"]:
            raise ValueError("训练权重缺失或校验失败，请切回原版")
        loaded, skipped = model.load_lora(str(weights))
        if skipped or set(loaded) != set(model.get_lora_state_dict()):
            raise ValueError("训练权重与模型不匹配")
        model._fm_adapter = adapter["digest"]
    model.set_lora_enabled(True)


def render(job, model, rate, np, sf):
    select_version(model, job.get("adapter"))
    if job.get("design"):
        synthesize(job, None, model, rate, np, sf)
    elif job.get("reference"):
        data = base64.b64decode(job["reference"], validate=True)
        if len(data) > 2160044:
            raise ValueError("声线录音过长")
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as folder:
            reference = Path(folder) / "reference.wav"
            reference.write_bytes(data)
            synthesize(job, str(reference), model, rate, np, sf)
    else:
        synthesize(job, str(REFERENCE), model, rate, np, sf)


def synthesize(job, reference, model, rate, np, sf):
    seed, style = STYLES[job["style"]]
    if job.get("reference"):
        style = style.replace("普通话女声", "普通话")
    direction = job.get("design") or (style + " " + job["direction"]).strip()
    for index, text in enumerate(job["texts"]):
        event("rendering", index=index)
        audio = np.asarray(model.generate(
            text=f"({direction}){text}", reference_wav_path=reference,
            cfg_value=2.0, inference_timesteps=16, seed=job["seeds"][index] or seed,
            max_len=max(48, min(450, len(text) * 5)),
        ), dtype=np.float32).reshape(-1)
        if len(audio) < rate // 5 or not np.isfinite(audio).all():
            raise ValueError("未生成有效的音声片段")
        audio = trim(audio, rate, np)
        if job["speed"] != 1:
            raw = subprocess.check_output([
                "ffmpeg", "-nostdin", "-v", "error", "-f", "f32le", "-ar", str(rate),
                "-ac", "1", "-i", "pipe:0", "-af", f"atempo={job['speed']}",
                "-f", "f32le", "pipe:1",
            ], input=audio.astype("<f4").tobytes(), timeout=35)
            audio = np.frombuffer(raw, dtype="<f4")
        if not len(audio) or not np.max(np.abs(audio)):
            raise ValueError("音声片段为空")
        audio = audio * min(1, 0.89 / float(np.max(np.abs(audio))))
        pcm = io.BytesIO()
        sf.write(pcm, audio, rate, format="RAW", subtype="PCM_24", endian="LITTLE")
        data = pcm.getvalue()
        for offset in range(0, len(data), 49152):
            event("data", chunk=base64.b64encode(data[offset:offset + 49152]).decode("ascii"))
        event("piece", index=index, digest=hashlib.sha256(data).hexdigest())


def read_requests(requests):
    # The desktop keeps stdin open for the entire session. Drop the GPU on SSH EOF.
    # Blocking on Python's stdin locks the Windows CRT descriptor during DLL imports.
    handle = ctypes.c_void_p(msvcrt.get_osfhandle(sys.stdin.fileno()))
    received = ctypes.c_ulong()
    buffer = ctypes.create_string_buffer(8192)
    pending = bytearray()
    while ctypes.windll.kernel32.ReadFile(handle, buffer, len(buffer), ctypes.byref(received), None):
        if not received.value:
            break
        pending.extend(buffer.raw[:received.value])
        while b"\n" in pending:
            line, _, pending = pending.partition(b"\n")
            requests.put(line)
    os._exit(1)


def main():
    if "--probe" in sys.argv:
        check()
        return
    job = json.loads(sys.stdin.buffer.readline())
    requests = queue.Queue()
    threading.Thread(target=read_requests, args=(requests,), daemon=True).start()
    check()
    with (ROOT / "active.lock").open("a+b") as lock:
        acquire(lock)
        model = load_model()
        while job:
            if not job.get("preload"):
                render(job, *model)
            event("next")
            try:
                job = json.loads(requests.get(timeout=600))
            except queue.Empty:
                break
    event("done")
    OUTPUT.flush()
    os._exit(0)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        message = str(exc) if isinstance(exc, ValueError) else "VoxCPM2 生成失败，请检查远程环境和显存"
        event("error", message=message[:200])
        os._exit(1)
