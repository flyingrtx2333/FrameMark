"""Compare calibration PNGs. Requires Python 3, Pillow and NumPy."""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image


def centers(path):
    with Image.open(path) as image:
        if image.size != (1920, 1080):
            raise ValueError(f'分辨率不一致 · {path}')
        red, green, blue = np.asarray(image.convert('RGB'), dtype=np.int16).transpose(2, 0, 1)
    # Chroma thresholds tolerate different display transforms. Reject a blank
    # frame or a missing target even if both renderers omitted the same one.
    masks = [
        red - np.maximum(green, blue),
        green - np.maximum(red, blue),
        blue - np.maximum(red, green),
        np.minimum(red, green) - blue - np.abs(red - green),
    ]
    points = []
    for score in masks:
        y, x = np.where(score > 55)
        if not 250 <= x.size <= 5000 or np.ptp(x) > 100 or np.ptp(y) > 100:
            raise ValueError(f'校准标记缺失或异常 · {path}')
        points.append([x.mean(), y.mean()])
    return np.array(points)


def measure(first, second):
    names = [f'shot_{i:06d}.png' for i in range(6)]
    for folder in (first, second):
        if sorted(p.name for p in folder.glob('shot_*.png')) != names:
            raise ValueError(f'帧号或帧数不一致 · {folder}')
    errors = []
    for name in names:
        delta = centers(first / name) - centers(second / name)
        errors.append(np.linalg.norm(delta, axis=1))
    return {
        'resolution': [1920, 1080],
        'cutFrame': 3,
        'errorsPx': np.array(errors).round(4).tolist(),
        'meanPx': float(np.mean(errors)),
        'maxPx': float(np.max(errors)),
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('framemark', type=Path)
    parser.add_argument('reference', type=Path)
    args = parser.parse_args()
    result = measure(args.framemark, args.reference)
    print(json.dumps(result, indent=2))
    if result['maxPx'] > 1:
        raise SystemExit('最大校准偏差超过 1 像素')
