"""Optional transmission refinement of an existing cinema41 composite."""
from contextlib import ExitStack

import numpy as np
import OpenImageIO as io

from linear import box


def refine(composite, indirect, color, normal, trans, emit):
    # Denoising albedo itself can be noisy behind curved refractive surfaces.
    # Estimate path noise from the raw and filtered contributions, then
    # suppress detail only where it is small relative to that uncertainty.
    noise = indirect*color - trans
    raw_var = box((noise**2).mean(2), 3)
    mean = box(box(trans, 3), 3)
    moment = box(box((trans**2).mean(2), 3), 3)
    var = np.maximum(0., moment - (mean**2).mean(2))
    scale = (.001 + .7*np.maximum(mean, 0.).mean(2))**2
    trust = raw_var / (raw_var + scale*.15 + var*2)
    trust *= 1/(1 + (var/scale)**2)

    # Protect surface and color discontinuities, the specular core and
    # directly visible emitters. Leave the non-transmitting background alone.
    vector = np.concatenate((normal, color), axis=2)
    spread = ((vector-box(vector, 2))**2).sum(2)
    trust *= 1/(1 + box(spread, 2)/.00002)
    # Even a smooth, tightly curved surface can move the reflected image
    # several pixels between neighboring samples. Keep its fine structure.
    tilt = np.maximum(0., box((normal**2).sum(2), 2) - (box(normal, 2)**2).sum(2))
    trust *= 1/(1 + (tilt/.00010)**2)
    trust *= np.clip((.55-composite.max(2))*5, 0, 1)
    trust *= np.clip((.001-emit.max(2))*1000, 0, 1)
    share = np.maximum(trans, 0.).mean(2)/(.0005+np.abs(composite).mean(2))
    trust *= np.clip((share-.2)*2, 0, 1)
    correction = (trans-mean)*(.96*trust[:, :, None])
    limit = .46*np.maximum(composite, 0.)
    return composite - np.clip(correction, -limit, limit)


def channels(stream, layers, lo, hi):
    names = stream.spec().channelnames
    indexes = [[names.index(name+'.'+c) for c in suffix] for name, suffix in layers]
    start = min(map(min, indexes))
    stop = max(map(max, indexes)) + 1
    block = stream.read_scanlines(0, 0, lo, hi, 0, start, stop, io.FLOAT)
    if block is None:
        raise ValueError(stream.geterror())
    return [block[:, :, np.array(ix)-start] for ix in indexes]


def refine_frame(main, auxiliary):
    with ExitStack() as resources:
        streams = []
        for file in (main, auxiliary):
            stream = io.ImageInput.open(file)
            if not stream:
                raise ValueError(io.geterror())
            resources.callback(stream.close)
            streams.append(stream)
        a, b = [s.spec() for s in streams]
        if ((a.width, a.height) != (b.width, b.height)
                or any(a.getattribute(key) is None or a.getattribute(key) != b.getattribute(key)
                       for key in ('FrameMark:frame', 'FrameMark:fingerprint'))):
            raise ValueError('主辅母版不匹配')
        result = np.empty((a.height, a.width, 3), np.float32)
        for y in range(0, a.height, 96):
            # A pair of radius-three box filters needs six rows on each side.
            end = min(y+96, a.height)
            lo, hi = max(0, y-6), min(a.height, end+6)
            beauty, indirect, emit = channels(streams[0], [
                ('Composite.Combined', 'RGB'), ('ViewLayer.TransInd', 'RGB'), ('ViewLayer.Emit', 'RGB')
            ], lo, hi)
            trans, color, normal = channels(streams[1], [
                ('Filtered.Trans', 'RGB'), ('ViewLayer.TransCol', 'RGB'), ('ViewLayer.Normal', 'XYZ')
            ], lo, hi)
            block = refine(beauty, indirect, color, normal, trans, emit)
            result[y:end] = block[y-lo:end-lo]
        if not np.isfinite(result).all():
            raise ValueError('透射光数值异常')
        return result
