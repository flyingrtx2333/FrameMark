"""Motion-guided cleanup of display-referred Cycles video frames.

Use the view-transformed RGB values once, so EXR highlights, the original
colour transform and the renderer's dithering stay independent of the filter.
"""
import numpy as np
import OpenImageIO as oiio


def read_guides(path, size):
    keys = ['Depth.Z'] + ['Normal.' + c for c in 'XYZ'] + ['Vector.' + c for c in 'XYZW']
    return read_planes(path, size, keys)


def read_planes(path, size, keys, allocate=np.empty):
    source = oiio.ImageInput.open(str(path))
    if not source:
        raise ValueError('无法读取时域采样帧')
    try:
        spec = source.spec()
        w, h = size
        if (spec.width, spec.height) != (w, h):
            raise ValueError('时域采样分辨率不匹配')
        names = spec.channelnames
        indices = [k if callable(k) else names.index(
            'Composite.' + k if k.startswith('Combined.') and 'Composite.' + k in names else 'ViewLayer.' + k
        ) for k in keys]
        # A derived guide can use the other passes in this strip. Never reopen
        # or expand the entire multi-layer EXR to get a single extra plane.
        derived = any(callable(i) for i in indices)
        first, last = (0, len(names)) if derived else (min(indices), max(indices)+1)
        # Bound scratch space for EXRs containing many light and matte passes.
        data = allocate((len(indices), h, w), dtype=np.float32)
        for y in range(0, h, 64):
            end = min(y+64, h)
            strip = source.read_scanlines(0, 0, y, end, 0, first, last, oiio.FLOAT)
            if strip is None:
                raise ValueError('时域采样帧不完整')
            if derived:
                planes = dict(zip(names, strip.transpose(2, 0, 1)))
            for dest, index in enumerate(indices):
                data[dest, y:end] = index(planes) if callable(index) else strip[:, :, index-first]
        return data
    finally:
        source.close()


def read_rgb(path, size):
    source = oiio.ImageInput.open(str(path))
    if not source:
        raise ValueError('无法读取视频帧')
    try:
        rgb = source.read_image(0, 0, 0, 3, oiio.UINT8)
        if rgb is None or rgb.shape != (size[1], size[0], 3):
            raise ValueError('视频帧尺寸错误')
        return rgb
    finally:
        source.close()


def write_rgb(path, rgb):
    target = oiio.ImageOutput.create(str(path))
    spec = oiio.ImageSpec(rgb.shape[1], rgb.shape[0], 3, oiio.UINT8)
    spec.attribute('png:compressionLevel', 1)
    spec.attribute('oiio:ColorSpace', 'sRGB')
    if not target or not target.open(str(path), spec):
        raise ValueError('无法写入时域降噪帧')
    try:
        if not target.write_image(rgb):
            raise ValueError('时域降噪帧写入失败')
    finally:
        target.close()


def box_sum(field, radius):
    padded = np.pad(field, radius, mode='edge')
    if radius in (1, 4):
        # Three adjacent triples give a nine-tap sum. Keeping the sums
        # local avoids losing dark detail after a bright highlight in HDR.
        rows = padded[:, :-2]+padded[:, 1:-1]+padded[:, 2:]
        if radius == 4:
            rows = rows[:, :-6]+rows[:, 3:-3]+rows[:, 6:]
        sums = rows[:-2]+rows[1:-1]+rows[2:]
        return sums if radius == 1 else sums[:-6]+sums[3:-3]+sums[6:]
    # Two sliding sums for the larger display-referred filter.
    width = radius*2+1
    horizontal = np.cumsum(np.pad(padded, ((0, 0), (1, 0))), axis=1)
    vertical = np.cumsum(np.pad(horizontal[:, width:] - horizontal[:, :-width], ((1, 0), (0, 0))), axis=0)
    return vertical[width:] - vertical[:-width]


def reproject(rgb, guides, old_rgb, old_guides):
    # Cycles motion uses pixels with Y up. XY points to the previous
    # sample. ZW at the old sample uses the opposite time convention.
    h, w = rgb.shape[:2]
    x = np.arange(w, dtype=np.float32)
    radius = 6
    accepted = 0
    result = np.empty_like(rgb)
    for start in range(0, h, 128):
        end = min(start+128, h)
        lo, hi = max(0, start-radius), min(h, end+radius)
        core = slice(start-lo, end-lo)
        z, nx, ny, nz, dx, dy = guides[:6, lo:hi]
        u = x + dx
        v = np.arange(lo, hi, dtype=np.float32)[:, None] - dy
        valid = ((z > 0) & (z < 1.e8) & (u >= 0) & (u < w-1) & (v >= 0) & (v < h-1))
        u = np.where(valid, u, 0)
        v = np.where(valid, v, 0)
        # Reject newly visible surfaces, inconsistent reverse motion and
        # changed normals. Do not interpolate depth across silhouettes.
        pz, px, py, pn, vx, vy = old_guides[:, (v+.5).astype(np.int32), (u+.5).astype(np.int32)]
        valid &= ((np.abs(pz-z) < .03*z + .002) & (nx*px + ny*py + nz*pn > .93)
                  & ((dx-vx)**2 + (dy-vy)**2 < 2.25))
        ix, iy = u.astype(np.int32), v.astype(np.int32)
        fx, fy = u-ix.astype(np.float32), v-iy.astype(np.float32)
        delta = np.zeros((3, hi-lo, w), dtype=np.float32)
        for oy, wy in ((0, 1-fy), (1, fy)):
            for ox, wx in ((0, 1-fx), (1, fx)):
                tap = old_rgb[iy+oy, ix+ox]
                mass = wx*wy
                for c in range(3):
                    delta[c] += tap[:, :, c]*mass
        delta -= rgb[lo:hi].transpose(2, 0, 1)
        # Discard large chromatic changes. Subtract the local change in
        # illumination so specular motion and moving shadows are preserved.
        difference = np.max(np.abs(delta), axis=0)
        weight = valid * np.clip(1-(difference/12)**2, 0, 1)
        support = box_sum(weight, radius)
        blend = .42 * weight[core] * np.clip(support[core]/32, 0, 1)
        accepted += np.count_nonzero(blend > .05)
        for c in range(3):
            local = box_sum(weight*delta[c], radius) / np.maximum(support, 1)
            change = (delta[c, core] - local[core]) * blend
            result[start:end, :, c] = np.rint(rgb[start:end, :, c] + change).clip(0, 255)
    return result, round(accepted/(w*h), 4)


class Reconstruction:
    def __init__(self, size):
        self.size = size
        self.reset()

    def reset(self):
        self.previous = self.path = self.rgb = None

    def apply(self, current, previous, old_png, target):
        if previous is None:
            self.reset()
            return None
        if previous != self.path:
            self.previous = read_guides(previous, self.size)[[0, 1, 2, 3, 6, 7]]
            self.rgb = read_rgb(old_png, self.size)
        guides = read_guides(current, self.size)
        self.rgb, accepted = reproject(read_rgb(target, self.size), guides, self.rgb, self.previous)
        self.previous = guides[[0, 1, 2, 3, 6, 7]]
        self.path = current
        write_rgb(target, self.rgb)
        return accepted
