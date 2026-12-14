"""Audit cinema41 beside a FrameMark manifest, with Blender's OpenImageIO."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import hashlib
import json
import sys

import numpy as np
import OpenImageIO as io


def open_file(file, receipt, spec, number, check):
    if file.stat().st_size != receipt['bytes']:
        raise ValueError(f'{file}: size')
    if check:
        with file.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != receipt['sha256']:
                raise ValueError(f'{file}: SHA-256')
    stream = io.ImageInput.open(str(file))
    if not stream:
        raise ValueError(f'{file}: {io.geterror()}')
    meta = stream.spec()
    if ([meta.width, meta.height] != spec['resolution'] or meta.format != io.FLOAT
            or meta.getattribute('FrameMark:fingerprint') != spec['delivery']['fingerprint']
            or meta.getattribute('FrameMark:frame') != number):
        stream.close()
        raise ValueError(f'{file}: header')
    return stream


def frame_paths(path, frame):
    number, index = frame['sourceIndex'] + 1, frame['index'] + 1
    if path.stem != 'manifest':
        return [path.with_name(f'{path.stem}{key}{index:06d}.exr') for key in ('-', '-a-')]
    # Exported sets use absolute frame numbers, extracted archives start at 1.
    if (path.parent / 'frame-000001.exr').exists():
        number = index
    return [path.parent / f'{key}-{number:06d}.exr' for key in ('frame', 'aux')]


def read_planes(path, spec, frame, names, auxiliary=False, scale=1):
    file = frame_paths(path, frame)[int(auxiliary)]
    stream = open_file(file, frame['aux'] if auxiliary else frame, spec, frame['sourceIndex'] + 1, False)
    try:
        indexes = [stream.spec().channelnames.index('ViewLayer.' + n if auxiliary else n) for n in names]
        start = min(indexes)
        w, h = spec['resolution']
        out = np.empty((h//scale, w//scale, len(names)), np.float32)
        for y in range(0, h, 64):
            end = min(y+64, h)
            pixels = stream.read_scanlines(0, 0, y, end, 0, start, max(indexes)+1, io.FLOAT)
            if pixels is None or not np.isfinite(pixels).all():
                raise ValueError(f'{file}: invalid pixels')
            block = pixels[:, :, np.array(indexes)-start]
            if scale == 2:
                block = block.reshape(-1, 2, w//2, 2, len(names)).mean((1, 3))
            out[y//scale:end//scale] = block
        return out
    finally:
        stream.close()


def reproject(error, guides, previous):
    # Motion refers to the front surface. Exclude disocclusion and inconsistent
    # flow before comparing errors. Specular/refraction motion can still differ.
    prev_error, prev_guides = previous
    h, w = error.shape[:2]
    z, dx, dy = guides[:, :, :3].transpose(2, 0, 1)
    u = np.arange(w, dtype=np.float32) + dx
    v = np.arange(h, dtype=np.float32)[:, None] - dy
    mask = (z > 0) & (z < 1e8) & (u >= 0) & (v >= 0) & (u < w-1) & (v < h-1)
    u, v = np.where(mask, u, 0), np.where(mask, v, 0)
    ref = prev_guides[(v+.5).astype(np.int32), (u+.5).astype(np.int32)]
    mask &= np.abs(ref[:, :, 0]-z) < .025*z+.0002
    mask &= ((dx-ref[:, :, 3])**2 + (dy-ref[:, :, 4])**2) < 1.4
    mask &= (ref[:, :, 5:]*guides[:, :, 5:]).sum(2) > .94
    x, y = u.astype(np.int32), v.astype(np.int32)
    moved = np.zeros_like(error)
    for j, wy in enumerate((1-(v-y), v-y)):
        for i, wx in enumerate((1-(u-x), u-x)):
            moved += prev_error[y+j, x+i] * (wy*wx)[:, :, None]
    return (error-moved)[mask]


def compare(path, spec, reference):
    high = json.loads(reference.read_text(encoding='utf8'))
    for key in ('shotHash', 'assets', 'duration_seconds', 'ratio'):
        if not spec['snapshot'].get(key) or high['snapshot'][key] != spec['snapshot'][key]:
            raise ValueError(f'Reference mismatch: {key}')
    if (high['resolution'] != [2*x for x in spec['resolution']]
            or high['delivery']['rate'] != spec['delivery']['rate'] or high['color'] != spec['color']):
        raise ValueError('Expected a 2x reference at the same frame rate and color space')
    frames = {f['sourceIndex']: f for f in high['frames']}
    layers = [f'{name}.Combined.{c}' for name in ('Spatial', 'Temporal') for c in 'RGB']
    vectors = ['Depth.Z'] + ['Vector.'+c for c in 'XYZW'] + ['Normal.'+c for c in 'XYZ']
    prev = None
    pairs = []
    total = np.zeros(2)
    count = 0

    def log_y(image):
        y = image @ np.array([.2126, .7152, .0722], np.float32)
        return np.log2(1 + np.maximum(0, y)/.18)

    for f in spec['frames']:
        i = f['sourceIndex']
        if i not in frames:
            continue
        if frames[i]['camera'] != f['camera']:
            raise ValueError(f'Camera mismatch at frame {i+1}')
        target = log_y(read_planes(reference, high, frames[i], layers[:3], scale=2))
        low = read_planes(path, spec, f, layers)
        error = log_y(low.reshape(*target.shape, 2, 3))-target[:, :, None]
        guides = read_planes(path, spec, f, vectors, auxiliary=True)
        if prev and prev[0] == i-1 and prev[1] == f['camera']:
            delta = reproject(error, guides, prev[2:])
            if len(delta):
                sums = (delta**2).sum(0, dtype=np.float64)
                total += sums
                count += len(delta)
                pairs.append(dict(frame=i+1, pixels=len(delta), rms=np.sqrt(sums/len(delta)).tolist()))
        prev = i, f['camera'], error, guides
    if not count:
        raise ValueError('No overlapping consecutive frames with valid motion')
    return dict(reference=high['delivery']['fingerprint'], layers=['Spatial', 'Temporal'],
                metric='rms of reprojected log2(1+Y/0.18) error vs 2x2 mean of reference Spatial',
                rms=np.sqrt(total/count).tolist(), pixels=count, pairs=pairs)


def inspect(streams, width, height):
    # Compute the raw pass sum separately from the additive reconstruction.
    # Coverage, holdouts or other unrepresented terms must survive a no-op.
    residual = 0.
    round_trip = 0.
    energy = np.zeros(4, np.float64)
    peaks = np.zeros(4, np.float32)
    for y in range(0, height, 64):
        rows = min(y+64, height)
        channels = {}
        for stream in streams:
            meta = stream.spec()
            data = stream.read_scanlines(0, 0, y, rows, 0, 0, meta.nchannels, io.FLOAT)
            if data is None:
                raise ValueError(stream.geterror())
            channels.update(zip(meta.channelnames, data.transpose(2, 0, 1)))

        def rgb(layer):
            return np.stack([channels[layer + '.' + c] for c in 'RGB'], 2)

        raw = rgb('ViewLayer.Combined')
        reconstructed = rgb('ViewLayer.Env') + rgb('ViewLayer.Emit') + rgb('ViewLayer.Volume')
        for prefix in ('ViewLayer.Diff', 'ViewLayer.Gloss', 'ViewLayer.Trans'):
            reconstructed += (rgb(prefix+'Dir') + rgb(prefix+'Ind')) * rgb(prefix+'Col')
        error = raw - reconstructed
        residual += (error**2).sum(dtype=np.float64)
        round_trip = max(round_trip, float(np.abs(reconstructed + error - raw).max()))
        if not np.array_equal(channels['ViewLayer.Combined.A'], channels['Composite.Combined.A']):
            raise ValueError('Composite alpha')
        for i, layer in enumerate([raw, rgb('Spatial.Combined'), rgb('Temporal.Combined'), rgb('Composite.Combined')]):
            if not np.isfinite(layer).all():
                raise ValueError('Non-finite HDR')
            peaks[i] = max(peaks[i], layer.max())
            energy[i] += (layer * [.2126, .7152, .0722]).sum()
    return dict(rawPassRMSE=(residual/(width*height*3))**.5, withResidualMax=round_trip,
                meanY=(energy/(width*height)).tolist(), peakRGB=peaks.tolist())


def main():
    args = argparse.ArgumentParser()
    args.add_argument('manifest', type=Path)
    args.add_argument('report', type=Path)
    args.add_argument('--sha256', action='store_true')
    args.add_argument('--reference', type=Path, help='Matched 2x cinema41 manifest for temporal comparison')
    args.add_argument('--inspect', nargs='+', type=int, help='One-based source frames for pixel analysis')
    opt = args.parse_args(sys.argv[sys.argv.index('--')+1:])
    path = opt.manifest
    spec = json.loads(path.read_text(encoding='utf8'))
    delivery = spec['delivery']
    if delivery['masterLayout'] != 'cinema41' or len(spec['channels']) != 41:
        raise ValueError('Invalid cinema41 layout')
    frames = spec['frames']
    start, end = delivery.get('masterRange') or delivery.get('outputRange') or [0, len(frames)]
    if len(frames) != end-start or not frames:
        raise ValueError('Master span')
    selected = set(opt.inspect or [start + 1, (start + end + 1)//2, end])
    if not selected.issubset(range(start+1, end+1)):
        raise ValueError('Frame outside master span')
    report = dict(fingerprint=delivery['fingerprint'], frames=len(frames), size=spec['resolution'],
                  channels=[len(spec['channels']), len(spec['auxiliary'])], sha256=opt.sha256,
                  layers=['ViewLayer', 'Spatial', 'Temporal', 'Composite'], measurements={})

    def audit_frame(indexed):
        i, frame = indexed
        number = start + i + 1
        if i != frame['index'] or frame['sourceIndex'] != number-1:
            raise ValueError('Frame order')
        files = frame_paths(path, frame)
        streams = []
        try:
            for file, receipt, names in zip(files, [frame, frame['aux']], ['channels', 'auxiliary']):
                stream = open_file(file, receipt, spec, number, opt.sha256)
                streams.append(stream)
                if set(stream.spec().channelnames) != set(spec[names]):
                    raise ValueError(f'{file}: channels')
            if number in selected:
                return number, inspect(streams, *spec['resolution'])
        finally:
            for stream in streams:
                stream.close()

    # Bound simultaneous EXR readers and 64-line working sets, even for 4K.
    with ThreadPoolExecutor(max_workers=3 if opt.sha256 else 1) as pool:
        for result in pool.map(audit_frame, enumerate(frames)):
            if result is not None:
                number, measurements = result
                report['measurements'][number] = measurements
    if opt.reference:
        report['comparison'] = compare(path, spec, opt.reference)
    opt.report.write_text(json.dumps(report, indent=2, allow_nan=False), encoding='utf8')
    print('FM_CINEMA', report['frames'], report['channels'], opt.report)


if __name__ == '__main__':
    main()
