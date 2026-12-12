"""Two-frame reconstruction in scene-linear light, after Cycles spatial denoising."""
import time
import numpy as np
from reconstruction import box_sum, read_planes

KEYS = (['Depth.Z'] + ['Normal.' + c for c in 'XYZ'] + ['Vector.' + c for c in 'ZWXY']
        + ['DiffCol.' + c for c in 'RGB'] + ['Combined.' + c for c in 'RGB'])
RADIUS = 4


def read_frame(path, size, count_samples=False, allocate=np.empty):
    keys = KEYS + ['Debug Sample Count.X'] if count_samples else KEYS
    data = read_planes(path, size, keys, allocate)
    # Infinite depth denotes background in some EXR writers.
    if not np.isfinite(data).all():
        invalid = ~np.isfinite(data).all(axis=0)
        if not np.isfinite(data[11:, invalid]).all():
            raise ValueError('重建画面含无效数值')
        data[:11, invalid] = 0
    return data


def reproject(frame, old, top, future):
    """Gather irradiance, testing each tap separately at silhouettes."""
    # Cycles XY links this sample to the previous frame, Y up. At the
    # old location ZW should match XY, with the same sign.
    # Reverse both vectors when the neighbour is the next raw frame.
    z, nx, ny, nz = frame[:4]
    dx, dy = -frame[4:6] if future else frame[6:8]
    h, w = z.shape
    u = np.arange(w, dtype=np.float32) + dx
    v = np.arange(top, top+h, dtype=np.float32)[:, None] - dy
    inside = (z > 0) & (z < 1.e8) & (u >= 0) & (u < w-1) & (v >= 0) & (v < old.shape[1]-1)
    u = np.where(inside, u, 0)
    v = np.where(inside, v, 0)
    x, y = u.astype(np.int32), v.astype(np.int32)
    fx, fy = u-x.astype(np.float32), v-y.astype(np.float32)
    albedo = frame[8:11]
    energy = np.zeros_like(albedo)
    support = np.zeros_like(z)
    for oy, wy in ((0, 1-fy), (1, fy)):
        for ox, wx in ((0, 1-fx), (1, fx)):
            weight = wx*wy
            if not weight.any():
                continue
            tap = old[:, y+oy, x+ox]
            pz, px, py, pn = tap[:4]
            vx, vy = -tap[6:8] if future else tap[4:6]
            valid = (inside & (np.abs(pz-z) < .03*z+.002) & (nx*px+ny*py+nz*pn > .94)
                     & ((dx-vx)**2 + (dy-vy)**2 < 1.44))
            # Reject material boundaries. Regularization keeps nearly black
            # surfaces and non-diffuse parts of Combined well conditioned.
            for c in range(3):
                valid &= np.abs(albedo[c]-tap[8+c]) < .02+.10*albedo[c]
            weight *= valid
            support += weight
            for c in range(3):
                energy[c] += weight*tap[11+c]/(.10+tap[8+c])
    energy *= (.10+albedo)/np.maximum(support, .5)
    return energy, support


def features(frame, old, top, samples, future=False):
    light, support = reproject(frame, old, top, future)
    current = frame[11:14]
    scale = .02 + current*.5 + current.mean(axis=0)*.5
    delta = (light-current)/scale
    change = np.max(np.abs(delta), axis=0)
    confidence = (support >= .5)*np.clip(1-(change/.26)**2, 0, 1)
    delta *= confidence
    area = box_sum(confidence, RADIUS)
    local = np.stack([box_sum(d, RADIUS) for d in delta])/np.maximum(area, 1)
    # Estimate how much of the signal moved coherently with nearby surfaces.
    # Hard gates hold even when the network sees an out-of-distribution shot.
    high = (delta-local*confidence)*np.clip(area/20, 0, 1)
    detail = (np.stack([box_sum(c, 1) for c in current])/9-current)/scale
    rough = np.max(np.abs(detail), axis=0)
    spread = box_sum(rough.clip(0, .25), 1)/9
    detail *= np.clip(1-(rough/.13)**2, 0, 1)*confidence
    dx, dy = frame[4:6] if future else frame[6:8]
    features = np.stack([
        confidence, area/81, change*10, np.max(np.abs(local), axis=0)*16,
        np.max(np.abs(high), axis=0)*12, rough*20, spread*18,
        np.sqrt(dx**2+dy**2)*.5,
        frame[8:11].mean(axis=0)*3, current.mean(axis=0)*2,
        np.full_like(change, (16/samples)**.5),
    ])
    return features.clip(0, 3), (delta, high, detail), scale


# Learned 11 -> 8 -> 3 kernel predictor. See scripts/fit-stage-reconstruction.py.
L1 = np.array([
    [-0.353649, 0.032768, -0.406981, -0.203213, -0.020122, -0.125099, 0.221370, -0.114813, 0.109995, -0.021533, -0.192428],
    [0.812957, -0.804268, 0.057120, -1.090342, -0.098855, -2.123850, -0.676587, -0.455470, 0.503171, -0.376687, 0.392937],
    [1.192896, -0.159540, 0.666274, 0.633878, -0.643356, -0.200956, -0.448506, -1.763214, -0.467182, -0.129135, 0.048753],
    [0.390112, -0.364212, 0.545805, -0.132822, 0.159179, -0.053223, -0.016931, -2.839327, 0.874890, -0.720482, -0.455902],
    [-0.269170, -0.255011, -0.225043, 0.051555, -0.066105, -0.035841, -0.008811, -0.198581, -0.192585, -0.141126, 0.225420],
    [-0.024755, 0.009332, -0.151646, 0.082422, -0.046458, 0.066459, -0.123460, -0.036394, -0.207260, -0.459515, -0.331941],
    [-0.314472, -0.454478, -0.135698, -0.299680, 0.166459, -0.003052, 0.121284, -0.330280, -0.052421, -0.120389, -0.016234],
    [1.061141, -0.717646, -0.821932, 0.939921, 0.983787, 0.154751, 0.105614, 0.595511, -0.158265, 0.398094, -0.980471],
], dtype=np.float32)
B1 = np.array([
    [-0.038925],
    [1.053123],
    [0.825913],
    [0.552527],
    [-0.018128],
    [0.010283],
    [0.067749],
    [0.388194],
], dtype=np.float32)
L2 = np.array([
    [-0.017473, 0.639993, -1.964268, -2.351293, 0.021177, 0.148485, 0.036756, -1.866766],
    [0.213033, -2.293074, 0.077298, -2.122349, -0.217010, 0.106710, 0.197553, -0.091418],
    [-0.042239, 2.020988, 0.857216, -0.151103, -0.124578, -0.291804, -0.258874, 0.088952],
], dtype=np.float32)
B2 = np.array([
    [2.044293],
    [-0.063803],
    [-1.183999],
], dtype=np.float32)


def infer(inputs):
    pixels = inputs.reshape(len(inputs), -1)
    hidden = np.maximum(L1 @ pixels + B1, 0)
    logits = L2 @ hidden + B2
    output = 1/(1+np.exp(-logits.clip(-30, 30)))
    temporal, residual, spatial = output.reshape(3, *inputs.shape[1:])
    return .5*temporal, .65*residual, spatial-.25


def reconstruct(frame, old, samples, future=False, first=None):
    h, w = frame.shape[1:]
    result = np.ones((h, w, 4), dtype=np.float32)
    accepted = 0
    # Keep a halo for both the broad illumination estimate and nested 3x3 filters.
    for start in range(0, h, 96):
        end = min(start+96, h)
        lo, hi = max(start-RADIUS, 0), min(end+RADIUS, h)
        core = slice(start-lo, end-lo)
        inputs, candidates, scale = features(frame[:, lo:hi], old, lo, samples, future)
        a, b, c = infer(inputs[:, core])
        current = frame[11:14, start:end]
        # Keep bright specular peaks local to the current camera sample.
        protect = np.clip(2-np.max(current, axis=0), 0, 1)
        accepted += np.count_nonzero(protect*(a+b)*inputs[0, core] > .05)
        full, high, detail = candidates
        # Combined history weight never exceeds 55%. Bound the final correction
        # as well as the input luminance to avoid a runaway HDR contribution.
        factor = .55/np.maximum(.55, a+b)
        correction = (a*full[:, core]+b*high[:, core])*factor + c*detail[:, core]
        cap = scale[:, core]*protect
        offset = cap*np.clip(correction, -.085, .085)
        if first is not None:
            # Two independent predictions share the current frame. Keep at
            # least 28.5% current weight, and retain the HDR bound after fusion.
            past = first[start:end, :, :3].transpose(2, 0, 1)-current
            offset = np.clip(.65*(past+offset), -.085*cap, .085*cap)
        color = current + offset
        np.maximum(color, np.minimum(current, 0), out=color)
        result[start:end, :, :3] = color.transpose(1, 2, 0)
    return result, round(accepted/(w*h), 4)


def shared_array(shape, dtype=np.float32):
    # Metal's no-copy buffers require page-aligned, page-sized mappings.
    import mmap
    size = int(np.prod(shape))*np.dtype(dtype).itemsize
    pages = (size+mmap.PAGESIZE-1)//mmap.PAGESIZE
    return np.ndarray(shape, dtype=dtype, buffer=mmap.mmap(-1, pages*mmap.PAGESIZE))


def metal_kernel(library):
    if not library:
        return None
    import ctypes
    try:
        run = ctypes.CDLL(library).FMReconstructV1
    except (OSError, AttributeError):
        return None
    array = np.ctypeslib.ndpointer(dtype=np.float32, flags='C_CONTIGUOUS')
    run.argtypes = [ctypes.c_uint]*3 + [array]*4 + [ctypes.c_uint, ctypes.c_void_p]
    run.restype = ctypes.c_int
    params = np.concatenate([x.ravel() for x in (L1, B1, L2, B2)])
    if params.size != 123:
        return None

    def apply(frame, old, samples, future=False, first=None):
        if frame.shape != old.shape or frame.shape[0] != 14:
            return None
        h, w = frame.shape[1:]
        pixels = shared_array((h, w, 4))
        accepted = run(w, h, samples, frame, old, params, pixels, future,
                       first.ctypes.data if first is not None else None)
        if accepted < 0:
            return None
        return pixels, round(accepted/(w*h), 4)
    return apply


def save(scene, target, rgba):
    import bpy
    h, w = rgba.shape[:2]
    image = bpy.data.images.new('FM linear', width=w, height=h, float_buffer=True, alpha=True)
    try:
        image.pixels.foreach_set(np.ascontiguousarray(rgba[::-1]).ravel())
        image.save_render(str(target), scene=scene)
    finally:
        bpy.data.images.remove(image)


class NeuralReconstruction:
    def __init__(self, size, samples, library=None):
        self.size = size
        self.samples = samples
        self.gpu = metal_kernel(library)
        self.reset()

    def reset(self):
        self.previous = self.path = self.prediction = None

    def load(self, path, count_samples=False):
        if self.gpu:
            try:
                return read_frame(path, self.size, count_samples, shared_array)
            except (MemoryError, OSError):
                self.gpu = None
        return read_frame(path, self.size, count_samples)

    def predict(self, frame, neighbour, info, future=False, first=None):
        if neighbour is None or np.array_equal(frame[11:14], neighbour[11:14]):
            return first
        start = time.monotonic()
        result = None
        if self.gpu:
            try:
                result = self.gpu(frame, neighbour, self.samples, future, first)
            except (MemoryError, OSError):
                pass
            if result is None:
                self.gpu = None
        if result is None:
            result = reconstruct(frame, neighbour, self.samples, future, first)
        pixels, fraction = result
        info['futureFraction' if future else 'historyFraction'] = fraction
        info['reconstruction'] = 'METAL' if self.gpu else 'CPU'
        elapsed = (time.monotonic()-start)*1000
        info['reconstructionMs'] = round(info.get('reconstructionMs', 0)+elapsed, 2)
        return pixels

    def stage(self, path, data, history, info):
        # Only raw neighbours are inputs. No accumulated colour is ever
        # fed back, so an interrupted take can resume from one verified EXR.
        if history is None:
            self.reset()
        elif self.path != history:
            self.previous = self.load(history)
        frame = data[:-1]
        info['meanSamples'] = round(float(data[-1].mean())*self.samples, 2)
        self.prediction = self.predict(frame, self.previous, info)
        self.previous, self.path = frame, path

    def finish(self, following, scene, target, info):
        pixels = self.predict(self.previous, following, info, True, self.prediction)
        if pixels is None:
            pixels = np.ones((*self.previous.shape[1:], 4), dtype=np.float32)
            pixels[:, :, :3] = self.previous[11:14].transpose(1, 2, 0)
        self.prediction = None
        save(scene, target, pixels)
