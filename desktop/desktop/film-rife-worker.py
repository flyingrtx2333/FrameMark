"""Ephemeral Windows SSH worker. The desktop controls cut boundaries and timing."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys


def send(**fields):
    print(json.dumps(fields), flush=True)


def frame(folder, index):
    return Path(folder) / f"{index + 1:08d}.png"


def render():
    os.chdir(Path(__file__).resolve().parent)
    plan = json.loads(Path("plan.json").read_text(encoding="utf-8"))
    if shutil.disk_usage(".").free < plan["required"] + 256 * 1024**2:
        raise RuntimeError("远程机器临时空间不足")
    for name in ("frames", "source", "result", "scene"):
        Path(name).mkdir()
    subprocess.run(["ffmpeg", "-loglevel", "error", *plan["decode"]], check=True)
    count = sum(1 for _ in Path("source").glob("*.png"))
    if not count:
        raise RuntimeError("未能读取视频画面")
    send(sourceCount=count, metadata=Path("cuts.txt").read_text(), progress=.08)
    spans = json.loads(sys.stdin.readline())
    total = plan["frames"]
    for span in spans:
        first, end, offset, size = (span[k] for k in ("first", "end", "offset", "count"))
        if not size:
            continue
        if end-first == 1 or size == 1:
            for i in range(size):
                shutil.copyfile(frame("source", first), frame("frames", offset+i))
            continue
        for i in range(first, end):
            frame("source", i).rename(frame("scene", i-first))
        args = [str(Path("rife-ncnn-vulkan.exe").resolve()), "-m", "rife-v4.6", "-i", "scene",
                "-o", "result", "-n", str(size), "-f", "%08d.png", "-j", "2:1:2", "-g", "0", "-v"]
        with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              encoding="utf-8", errors="replace") as proc:
            done, percent, gpu = 0, -1, None
            for line in proc.stdout:
                device = re.match(r"^\[0 (.+?)\]", line)
                if device:
                    gpu = device[1]
                if ".png done" in line:
                    done += 1
                    current = int(100 * (offset + done) / total)
                    if current != percent:
                        send(progress=.08 + .78 * current / 100)
                        percent = current
        if proc.returncode or sum(1 for _ in Path("result").glob("*.png")) != size:
            raise RuntimeError("RIFE 输出不完整，请检查远程显存和驱动")
        if gpu:
            send(gpu=gpu)
        for i in range(size):
            frame("result", i).rename(frame("frames", offset+i))
        for i in range(end-first):
            frame("scene", i).unlink()
    send(progress=.87)
    color = ["-colorspace", "bt709", "-color_trc", plan["transfer"], "-color_primaries", "bt709",
             "-color_range", "tv"] if plan.get("transfer") else []
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-framerate", str(plan["fps"]),
                    "-start_number", "1", "-i", "frames/%08d.png", "-c:v", "libx264", "-crf", "15",
                    "-preset", "fast", "-pix_fmt", "yuv420p", *color, "-movflags", "+faststart",
                    "output.mp4"], check=True)
    send(progress=1)


if __name__ == "__main__":
    try:
        render()
    except RuntimeError as error:
        send(error=str(error))
        sys.exit(1)
    except (OSError, subprocess.CalledProcessError, ValueError):
        send(error="请检查远程 FFmpeg、RIFE 引擎和可用空间")
        sys.exit(1)
