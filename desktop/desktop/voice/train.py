"""One offline VoxCPM2 job, independent of the submitting SSH session."""
import hashlib
import json
import msvcrt
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import traceback

JOB = Path(__file__).resolve().parent
STUDIO = JOB.parent
BASE = STUDIO.parent / "_xiaoyan_clean"
HISTORY = STUDIO.parent / "_xiaoyan_voxcpm2_20261204"
STATE = JOB / "state.json"
CHECKPOINTS = JOB / "checkpoints"
os.environ.update(HF_HUB_OFFLINE="1", HF_DATASETS_OFFLINE="1", TOKENIZERS_PARALLELISM="false",
                  PYTHONPATH=str(BASE / "source/src"), PYTHONIOENCODING="utf-8")
sys.path.insert(0, str(BASE / "source/src"))


def read(path):
    return json.loads(path.read_text("utf-8"))


def status(state, **fields):
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(state=state, at=time.time(), **fields)), "utf-8")
    for attempt in range(10):
        try:
            tmp.replace(STATE)
            return
        except PermissionError:
            time.sleep(0.1)
    tmp.replace(STATE)


def blocked():
    if (JOB / "pause").exists():
        return "paused"
    lease = JOB / "video"
    try:
        if time.time() - lease.stat().st_mtime < 90:
            return "video"
    except FileNotFoundError:
        pass
    return ""


def prepare():
    config = read(JOB / "job.json")
    if config["history"]:
        manifest = HISTORY / "dataset/train.jsonl"
        validation = HISTORY / "dataset/val.jsonl"
    else:
        import base64
        manifest = JOB / "train.jsonl"
        validation = JOB / "val.jsonl"
        records = []
        for i, sample in enumerate(config["samples"]):
            wav = base64.b64decode(sample["audio"], validate=True)
            if hashlib.sha256(wav).hexdigest() != sample["digest"]:
                raise ValueError("音频传输校验失败")
            name = f"clip-{i}.wav"
            (JOB / name).write_bytes(wav)
            records.append(json.dumps(dict(audio=name, text=sample["text"], duration=sample["duration"])))
        # Keep a separate validation clip. No selected clip appears in both lists.
        validation.write_text(records[-1] + "\n", "utf-8")
        manifest.write_text("\n".join(records[:-1]) + "\n", "utf-8")
    for path in (manifest, validation):
        for row in path.read_text("utf-8").splitlines():
            if not (path.parent / json.loads(row)["audio"]).is_file():
                raise ValueError("缺少训练音频")
    return manifest, validation, config["steps"]


def train():
    import importlib.util
    import random
    import numpy as np
    import torch
    from voxcpm.model.voxcpm2 import VoxCPM2Model

    random.seed(407)
    np.random.seed(407)
    torch.manual_seed(407)
    torch.set_num_threads(6)
    torch.set_autocast_dtype("cuda", torch.bfloat16)
    loader = VoxCPM2Model.from_local

    @classmethod
    def load(cls, path, *, training=False, **kwargs):
        model = loader(path, training=training, **kwargs)
        if training and model.lora_config is not None:
            with torch.no_grad():
                for name, param in model.named_parameters():
                    if not param.requires_grad and not name.startswith("audio_vae."):
                        param.data = param.data.to(torch.bfloat16)
        return model

    VoxCPM2Model.from_local = load
    spec = importlib.util.spec_from_file_location("fm_finetune", BASE / "source/scripts/train_voxcpm_finetune.py")
    upstream = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = upstream
    spec.loader.exec_module(upstream)
    validate, save = upstream.validate, upstream.save_checkpoint
    # Disable the trainer's second FP32 preview VAE, retain held-out validation.
    def held_out(*args, **kwargs):
        kwargs["writer"] = None
        return validate(*args, **kwargs)

    steps = int(sys.argv[4])

    def checkpoint(*args):
        step = int(args[4])
        pause = bool(blocked())
        if step % 10 == 0 or step == steps or pause:
            save(*args)
            if read(CHECKPOINTS / "latest/training_state.json")["step"] != step:
                raise ValueError("训练进度保存失败")
            for folder in CHECKPOINTS.glob("step_*"):
                if folder.name != f"step_{step:07d}":
                    shutil.rmtree(folder)
        status("training", step=step, total=steps)
        if step < steps and pause:
            # Stop only after weights, optimizer and scheduler are on disk.
            raise SystemExit(75)

    upstream.validate = held_out
    upstream.save_checkpoint = checkpoint
    upstream.train(pretrained_path=str(BASE / "VoxCPM2"), train_manifest=sys.argv[2],
                   val_manifest=sys.argv[3], sample_rate=16000, out_sample_rate=48000,
                   batch_size=1, grad_accum_steps=2, num_workers=0, preprocessing_num_workers=1,
                   num_iters=steps, max_steps=steps, warmup_steps=min(6, steps // 4),
                   save_interval=1, valid_interval=max(10, steps // 2), log_interval=5,
                   max_batch_tokens=128, max_grad_norm=1.0, learning_rate=0.00006,
                   save_path=str(CHECKPOINTS), lora=dict(enable_lm=True, enable_dit=True,
                                                       enable_proj=False, r=8, alpha=16, dropout=0.0))


def verify():
    from safetensors.torch import load_file
    import torch
    folder = CHECKPOINTS / "latest"
    path = folder / "lora_weights.safetensors"
    tensors = load_file(str(path), device="cpu")
    if not tensors or not all(torch.isfinite(v).all() for v in tensors.values()) or not any(
            torch.count_nonzero(v) for v in tensors.values()):
        raise ValueError("训练权重无效")
    return hashlib.sha256(path.read_bytes()).hexdigest()


def supervise():
    manifest, validation, steps = prepare()
    step = 0
    status("queued", step=step, total=steps)
    while not (JOB / "cancel").exists():
        if blocked():
            status(blocked() or "queued", step=step, total=steps)
            time.sleep(2)
            continue
        with (STUDIO / "active.lock").open("a+b") as lock:
            if not lock.tell():
                lock.write(b"1")
                lock.flush()
            lock.seek(0)
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                status("waiting", step=step, total=steps)
                time.sleep(3)
                continue
            mem, usage = subprocess.check_output([
                "nvidia-smi", "--id=0", "--query-gpu=memory.free,utilization.gpu",
                "--format=csv,noheader,nounits"], timeout=10, text=True).strip().split(",")
            if int(mem) < 8200 or int(usage) > 45 or blocked():
                status("waiting", step=step, total=steps)
                time.sleep(3)
                continue
            status("loading", step=step, total=steps)
            cmd = [sys.executable, "-X", "utf8", "-B", "-u", __file__, "train", str(manifest), str(validation), str(steps)]
            with (JOB / "train.log").open("ab") as log:
                proc = subprocess.Popen(cmd, cwd=JOB, stdout=log, stderr=subprocess.STDOUT)
                while proc.poll() is None:
                    if (JOB / "cancel").exists():
                        proc.terminate()
                        proc.wait()
                        break
                    time.sleep(0.5)
            if (JOB / "cancel").exists():
                break
            if proc.returncode == 75:
                step = read(CHECKPOINTS / "latest/training_state.json")["step"]
                continue
            if proc.returncode:
                raise ValueError("训练进程失败，请检查素材与显存")
            digest = verify()
            status("done", step=steps, total=steps, digest=digest)
            return
    status("cancelled")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        train()
    else:
        try:
            supervise()
        except Exception as reason:
            with (JOB / "train.log").open("a", encoding="utf-8") as log:
                traceback.print_exc(file=log)
            status("failed", error=str(reason)[:130] if isinstance(reason, ValueError) else "训练异常中断")
        finally:
            for file in [*JOB.glob("clip-*.wav"), JOB / "job.json", JOB / "train.jsonl", JOB / "val.jsonl"]:
                file.unlink(missing_ok=True)
            subprocess.run(["schtasks", "/Delete", "/TN", "FrameMark-" + JOB.name, "/F"], capture_output=True)
