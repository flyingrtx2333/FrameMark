import argparse
import json
import subprocess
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
args = parser.parse_args()
started = time.perf_counter()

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
    model = ModelLoader().load_from_file(args.model).eval().cuda()
    dtype = torch.float16 if model.supports_half else torch.float32
    model.to(dtype=dtype)
    intermediate = str(Path(folder) / "video.mp4")
    frames = 0
    with av.open(intermediate, "w") as output, torch.inference_mode():
        target = output.add_stream("libx264", rate=stream.average_rate or 24)
        target.width, target.height = size
        target.pix_fmt = "yuv420p"
        target.options = {"preset": "fast", "crf": "17"}
        target.codec_context.time_base = stream.time_base
        first_pts = None
        for frame in source.decode(stream):
            if frame.pts is not None and first_pts is None:
                first_pts = frame.pts
            rgb = frame.to_ndarray(format="rgb24")
            image = torch.from_numpy(rgb).to(device="cuda", dtype=dtype).permute(2, 0, 1)[None] / 255
            # Overlap keeps convolution artifacts away from interior tile edges.
            scale = model.scale
            result = torch.empty((3, height * scale, width * scale), dtype=torch.uint8, device="cuda")
            tile, overlap = 512, 32
            for top in range(0, height, tile):
                for left in range(0, width, tile):
                    y, x = max(0, top - overlap), max(0, left - overlap)
                    bottom, right = min(top + tile, height), min(left + tile, width)
                    patch = model(image[:, :, y:bottom + overlap, x:right + overlap])[0]
                    patch = patch[:, (top-y)*scale:(bottom-y)*scale, (left-x)*scale:(right-x)*scale]
                    result[:, top*scale:bottom*scale, left*scale:right*scale] = (patch.clamp(0, 1) * 255).round().byte()
            enhanced = av.VideoFrame.from_ndarray(result.permute(1, 2, 0).cpu().numpy(), format="rgb24")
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
