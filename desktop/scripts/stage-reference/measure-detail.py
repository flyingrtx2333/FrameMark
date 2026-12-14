"""Compare linear RGB to the exact area covered on each sensor pixel, without using a rendered reference."""
import json
import math
import sys
from pathlib import Path

import numpy as np
import OpenImageIO as oiio


def linear(c):
    return c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4


def integral(x):
    # Integral of clamp(x, 0, 1), with an origin at zero.
    return np.where(x >= 1, x - .5, .5 * np.maximum(0, x)**2)


def reference(chart, offset):
    w, h = chart['resolution']
    result = np.zeros((h, w, 3), dtype=np.float32)
    for x, y, dx, dy, angle, color in chart['rectangles']:
        a = math.radians(angle)
        u, v = math.cos(a), math.sin(a)
        corners = [(x-offset[0]+i*dx*u-j*dy*v, y-offset[1]+i*dx*v+j*dy*u)
                   for i, j in ((-.5, -.5), (.5, -.5), (.5, .5), (-.5, .5))]
        xs, ys = zip(*corners)
        l, r = math.floor(min(xs)), math.ceil(max(xs))
        t, b = math.floor(min(ys)), math.ceil(max(ys))
        if not (0 <= l < r <= w and 0 <= t < b <= h):
            raise ValueError('Chart exceeds the film gate')
        col, row = np.arange(l, r), np.arange(t, b)[:, None]
        area = np.zeros((b-t, r-l))
        # Green's theorem. Clip each directed edge to a scanline, then
        # integrate the horizontal coverage over the height of that edge.
        for (x0, y0), (x1, y1) in zip(corners, corners[1:] + corners[:1]):
            if abs(y1-y0) < 1e-10:
                continue
            start = np.clip(y0, row, row+1)
            end = np.clip(y1, row, row+1)
            slope = (x1-x0) / (y1-y0)
            if abs(slope) < 1e-8:
                area += (end-start)*np.clip(x0-col, 0, 1)
            else:
                area += (integral(x0-col+slope*(end-y0))-integral(x0-col+slope*(start-y0)))/slope
        if abs(area.sum()-dx*dy) > 1e-4 or area.min() < -1e-5 or area.max() > 1.00001:
            raise ValueError('Coverage integral failed')
        rgb = [linear(int(color[i:i+2], 16)/255) for i in (1, 3, 5)]
        result[t:b, l:r] += np.clip(area, 0, 1)[:, :, None] * rgb
    if result.max() > 1.00001:
        raise ValueError('Overlapping emitters')
    return result


def read_rgb(file):
    image = oiio.ImageInput.open(str(file))
    if not image:
        raise ValueError(file)
    try:
        channels = list(image.spec().channelnames)
        for layer in ('Composite.Combined.', 'ViewLayer.Combined.', '', 'FinalImagePathTracer.', 'FinalImage.'):
            keys = [layer + c for c in 'RGB']
            if all(k in channels for k in keys):
                index = channels.index(keys[0])
                if channels[index:index+3] != keys:
                    raise ValueError('Noncontiguous RGB channels')
                return image.read_image(0, 0, index, index + 3, oiio.FLOAT)
        raise ValueError(channels)
    finally:
        image.close()


def measure(chart, folders):
    count = len(chart['offsets'])
    results = []
    for folder in folders:
        files = sorted(Path(folder).glob('*.exr'))
        if len(files) != count:
            raise ValueError(f'{folder} has {len(files)} EXRs, expected {count}')
        if not any([f.name for f in files] == [f'{prefix}{i+first:06}.exr' for i in range(count)]
                   for prefix, first in [('frame-', 1), ('shot_', 0)]):
            raise ValueError('Unexpected or nonconsecutive frame numbers')
        results.append(dict(folder=str(folder), files=files, mse=[], residual=[], previous=None))
    for frame, offset in enumerate(chart['offsets']):
        exact = reference(chart, offset)
        h, w, _ = exact.shape
        for row in results:
            rgb = read_rgb(row['files'][frame])
            if rgb.shape != exact.shape or not np.isfinite(rgb).all():
                raise ValueError('Invalid dimensions or non-finite image')
            center = rgb[h//2-5:h//2+5, w//2-5:w//2+5]
            if abs(float(center.mean())-1) > .02 or np.abs(rgb[:20]).mean() > .001:
                raise ValueError(f"Check linear exposure and framing: {row['files'][frame]}, center {center.mean()}")
            error = rgb - exact
            row['mse'].append(float(np.mean(error**2, dtype=np.float64)))
            if frame:
                row['residual'].append(float(np.mean((error-row['previous'])**2, dtype=np.float64)))
            row['previous'] = error
    for row in results:
        mse = np.mean(row['mse'])
        yield dict(folder=row['folder'], frames=count, rmse=math.sqrt(mse),
                   psnr=-10*math.log10(max(1e-18, mse)),
                   temporal_rmse=math.sqrt(np.mean(row['residual'])) if count > 1 else None,
                   per_frame_rmse=[math.sqrt(m) for m in row['mse']])


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else sys.argv[1:]
    if len(args) < 2:
        raise SystemExit('measure-detail.py chart.json EXR_DIRECTORY [EXR_DIRECTORY ...]')
    with open(args[0], encoding='utf8') as source:
        print(json.dumps(list(measure(json.load(source), args[1:])), indent=2))

