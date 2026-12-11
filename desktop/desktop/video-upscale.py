import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import av
import torch
from spandrel import ModelLoader

parser = argparse.ArgumentParser()
parser.add_argument("source", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("model", type=Path)
parser.add_argument("--target-height", type=int, choices=(768, 1080), default=1080)
parser.add_argument("--seedvr2", action="store_true")
args = parser.parse_args()
started = time.perf_counter()


def upscale_realesrgan(source, stream, model_path):
    model = ModelLoader().load_from_file(model_path).eval().cuda()
    dtype = torch.float16 if model.supports_half else torch.float32
    model.to(dtype=dtype)
    width, height = stream.width, stream.height
    scale = model.scale
    tile, overlap = 512, 32
    with torch.inference_mode():
        for frame in source.decode(stream):
            rgb = frame.to_ndarray(format="rgb24")
            image = torch.from_numpy(rgb).to(device="cuda", dtype=dtype).permute(2, 0, 1)[None] / 255
            result = torch.empty((3, height * scale, width * scale), dtype=torch.uint8, device="cuda")
            for top in range(0, height, tile):
                for left in range(0, width, tile):
                    y, x = max(0, top - overlap), max(0, left - overlap)
                    bottom, right = min(top + tile, height), min(left + tile, width)
                    patch = model(image[:, :, y:bottom + overlap, x:right + overlap])[0]
                    patch = patch[:, (top-y)*scale:(bottom-y)*scale, (left-x)*scale:(right-x)*scale]
                    result[:, top*scale:bottom*scale, left*scale:right*scale] = (patch.clamp(0, 1) * 255).round().byte()
            yield frame, av.VideoFrame.from_ndarray(result.permute(1, 2, 0).cpu().numpy(), format="rgb24")


def upscale_seedvr2(source, stream, folder, install):
    cli = install / "cli" / "inference_cli.py"
    models = install / "models"
    dit = "seedvr2_ema_3b_fp8_e4m3fn.safetensors"
    vae = "ema_vae_fp16.safetensors"
    if not all(file.is_file() for file in (cli, models / dit, models / vae)):
        raise FileNotFoundError("SeedVR2 worker or model weights are missing on the upscale host")
    frames_dir = Path(folder) / "seedvr2"
    frames_dir.mkdir()
    env = os.environ.copy()
    env["PYTHONPATH"] = os.pathsep.join(filter(None, (str(install / "python"), env.get("PYTHONPATH"))))
    env["PYTHONIOENCODING"] = "utf-8"
    with tempfile.TemporaryFile() as log:
        result = subprocess.run([
            sys.executable, str(cli), str(args.source),
            "--output", str(frames_dir), "--output_format", "png", "--video_backend", "ffmpeg",
            "--model_dir", str(models), "--dit_model", dit,
            "--resolution", str(args.target_height), "--batch_size", "9", "--temporal_overlap", "3",
            "--dit_offload_device", "cpu", "--vae_offload_device", "cpu",
            "--blocks_to_swap", "20", "--swap_io_components",
            "--vae_decode_tiled", "--vae_decode_tile_size", "768",
        ], env=env, stdout=log, stderr=subprocess.STDOUT)
        if result.returncode:
            log.seek(0)
            diagnostics = log.read().decode("utf-8", errors="replace").strip().splitlines()
            raise RuntimeError(diagnostics[-1] if diagnostics else f"SeedVR2 exited with code {result.returncode}")
    # Retain the source frame timestamps instead of adopting the CLI's frame rate.
    files = sorted((frames_dir / args.source.stem).glob("*.png"))
    for frame, image in zip(source.decode(stream), files, strict=True):
        with av.open(str(image)) as still:
            yield frame, next(still.decode(video=0))


with tempfile.TemporaryDirectory(dir=args.output.parent) as folder, av.open(str(args.source)) as source:
    stream = source.streams.video[0]
    width, height = stream.width, stream.height
    short_edge = args.target_height
    if min(width, height) >= short_edge:
        raise ValueError(f"原视频的短边已达到 {short_edge} 像素")
    landscape = width >= height
    ratio = max(width, height) / min(width, height)
    if abs(ratio - 16 / 9) < 0.012:
        ratio = 16 / 9
    long_edge = 2 * round(short_edge * ratio / 2)
    size = (long_edge, short_edge) if landscape else (short_edge, long_edge)
    intermediate = str(Path(folder) / "video.mp4")
    frames = 0
    enhanced_frames = (upscale_seedvr2(source, stream, folder, args.model) if args.seedvr2
                       else upscale_realesrgan(source, stream, args.model))
    with av.open(intermediate, "w") as output:
        target = output.add_stream("libx264", rate=stream.average_rate or 24)
        target.width, target.height = size
        target.pix_fmt = "yuv420p"
        target.options = {"preset": "fast", "crf": "17"}
        target.codec_context.time_base = stream.time_base
        first_pts = None
        for frame, enhanced in enhanced_frames:
            if frame.pts is not None and first_pts is None:
                first_pts = frame.pts
            enhanced = enhanced.reformat(*size, format="yuv420p", interpolation="LANCZOS")
            if frame.pts is not None:
                enhanced.pts = frame.pts - first_pts
                enhanced.time_base = frame.time_base
            for packet in target.encode(enhanced):
                output.mux(packet)
            frames += 1
        for packet in target.encode():
            output.mux(packet)
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", intermediate,
                    "-i", str(args.source), "-map", "0:v:0", "-map", "1:a?", "-c:v", "copy",
                    "-c:a", "copy" if args.source.suffix.lower() in (".mp4", ".mov") else "aac",
                    "-movflags", "+faststart", str(args.output)], check=True)
print(json.dumps({"width": size[0], "height": size[1], "frames": frames,
                  "seconds": round(time.perf_counter() - started, 2)}))
