"""Shot-wide path sampling and bidirectional reconstruction in scene-linear light."""
import sys
import time
from pathlib import Path
import numpy as np
from reconstruction import box_sum, read_planes

KEYS = (['Depth.Z'] + ['Normal.' + c for c in 'XYZ'] + ['Vector.' + c for c in 'ZWXY']
        + ['DiffCol.' + c for c in 'RGB'] + ['Combined.' + c for c in 'RGB'])
RADIUS = 4


def specular_depth(materials):
    """Number of interfaces worth crossing before probabilistic termination."""
    depth = 0
    for material in materials:
        if not material.users or not material.use_nodes:
            continue
        for node in material.node_tree.nodes:
            if node.type not in ('BSDF_GLASS', 'BSDF_REFRACTION', 'BSDF_PRINCIPLED'):
                continue
            if node.mute or not node.outputs[0].is_linked:
                continue
            if node.type != 'BSDF_PRINCIPLED':
                return 2
            transmission = node.inputs['Transmission Weight']
            if transmission.is_linked or transmission.default_value > 0:
                return 2
            for key in ('Metallic', 'Coat Weight'):
                value = node.inputs[key]
                if value.is_linked or value.default_value >= .5:
                    depth = 1
    return depth


def configure_paths(scene, spec, materials):
    """Choose one policy for the take, including resumed frames and cuts."""
    delivery, shot = spec['delivery'], spec['shot']
    cycles = scene.cycles
    if (spec.get('profile') == 'draft' or spec['samples'] < 32 or not cycles.use_adaptive_sampling
            or delivery.get('filmFilter') in ('raw', 'transport')
            or scene.render.use_motion_blur or shot.get('volume')
            or any(n['kind'] == 'smoke' or
                   (n['kind'] == 'camera' and any(p.get('aperture') for p in spec['motion'][n['id']]))
                   for n in shot['nodes'])):
        return
    depth = specular_depth(materials)
    cycles.min_light_bounces = max(cycles.min_light_bounces, depth)
    # A transmitted path needs both entry and exit. With less roulette noise,
    # let already converged pixels in review renders release their budget early.
    if (depth == 2 and not delivery['master'] and spec['samples'] >= 64
            and delivery.get('filmFilter') == 'detail' and shot.get('exposure', 0) <= 0):
        cycles.adaptive_threshold = max(cycles.adaptive_threshold, .016)


def noise_guide(planes):
    """Relative spatial denoiser residual. Negative marks a camera-visible light."""
    raw = None
    if 'ViewLayer.Noisy Image.R' in planes:
        raw, clean = 'ViewLayer.Noisy Image.', 'ViewLayer.Combined.'
    elif 'Composite.Combined.R' in planes and 'ViewLayer.Denoising Albedo.R' in planes:
        raw, clean = 'ViewLayer.Combined.', 'Composite.Combined.'
    if raw:
        energy = sum(np.abs(planes[clean+c]) for c in 'RGB')
        error = sum(np.abs(planes[raw+c]-planes[clean+c]) for c in 'RGB')
        residual = np.minimum(error/(.06+energy), 1.)
    else:
        residual = np.zeros_like(planes['ViewLayer.Depth.Z'])
    for layer in ('ViewLayer.Emit.', 'ViewLayer.Env.'):
        if layer+'R' in planes:
            for c in 'RGB':
                residual[planes[layer+c] > 0] = -1
    return residual


def read_frame(path, size, count_samples=False, allocate=np.empty):
    keys = KEYS + [noise_guide]
    if count_samples:
        keys.append('Debug Sample Count.X')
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
            valid = (inside & (tap[14] >= 0) & (np.abs(pz-z) < .03*z+.002) & (nx*px+ny*py+nz*pn > .94)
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
    scale = .02 + np.maximum(current*.5 + current.mean(axis=0)*.5, 0)
    noise = box_sum(np.maximum(frame[14], 0), 1)/9
    count = np.clip(frame[15]*samples, 1, samples) if len(frame) == 16 else np.full_like(noise, samples)
    delta = (light-current)/scale
    change = np.max(np.abs(delta), axis=0)
    # A large difference in a clean region is likely to be motion. Estimate
    # noise independently of the motion vectors before accepting more history.
    limit = .24 + np.minimum(2*noise, .85)
    confidence = (frame[14] >= 0)*(support >= .5)*np.clip(1-(change/limit)**2, 0, 1)
    detail = (np.stack([box_sum(c, 1) for c in current])/9-current)/scale
    agreement = np.max(np.abs(delta-detail), axis=0)
    delta *= confidence
    area = box_sum(confidence, RADIUS)
    local = np.stack([box_sum(d, RADIUS) for d in delta])/np.maximum(area, 1)
    # Estimate how much of the signal moved coherently with nearby surfaces.
    # Hard gates hold even when the network sees an out-of-distribution shot.
    high = (delta-local*confidence)*np.clip(area/20, 0, 1)
    rough = np.max(np.abs(detail), axis=0)
    spread = box_sum(rough.clip(0, .25), 1)/9
    detail *= np.clip(1-(rough/(.12+.18*noise))**2, 0, 1)*confidence
    dx, dy = frame[4:6] if future else frame[6:8]
    features = np.stack([
        confidence, area/81, change*6, np.max(np.abs(local), axis=0)*16,
        np.max(np.abs(high), axis=0)*8, rough*12, spread*12,
        np.sqrt(dx**2+dy**2)*.5,
        frame[8:11].mean(axis=0)*3, current.mean(axis=0)*2,
        np.sqrt(16/count), noise*4, agreement*8,
    ])
    return features.clip(0, 3), (delta, high, detail), scale


# Learned 13 -> 12 -> 3 kernel predictor. See scripts/fit-stage-reconstruction.py.
L1 = np.array([
    [0.104470, -0.120192, -0.378802, 0.021358, -0.321208, -0.198641, -0.417700, -0.099809, -0.145860, -0.105939, -0.264262, -0.021815, 0.267199],
    [-0.338185, 0.897212, 0.285704, -1.051596, -0.041715, -0.695904, -0.075450, -0.738396, 1.052619, -0.740860, 1.208646, 0.627367, 0.276615],
    [0.628987, -0.229909, 0.381029, 0.142634, 0.779123, 0.076532, -3.674896, 0.006916, -0.630365, -0.067369, -0.540260, 0.520336, -0.294027],
    [-0.070308, -1.634992, -0.401066, 0.227767, 0.549890, -0.022733, -0.880244, 1.089899, -0.180998, 0.629850, -0.102765, -0.283869, 0.467338],
    [-0.248727, -0.144484, -0.116634, -0.400064, -0.290705, -0.053008, -0.050024, -0.124924, -0.017466, -0.317698, 0.161073, 0.170449, -0.319807],
    [-0.027401, -0.217551, -0.548248, 0.010384, 0.083975, 0.022778, -0.141530, -0.333732, 0.006842, -0.332917, -0.158616, -0.028493, -0.129386],
    [0.195038, 0.192079, 0.362075, -1.026121, 0.175021, 0.080098, -0.202038, -2.312660, 0.117670, -1.140625, 0.885069, 0.014384, -0.275209],
    [0.366826, 0.408830, 0.333741, 0.971635, -0.177277, 0.161037, -0.293526, -1.273917, 0.068987, 0.425839, -0.532719, -2.849049, 0.126734],
    [0.063431, -0.536500, 0.646069, -0.267124, 0.153368, -0.185091, -0.231395, -3.452975, 1.092828, -3.633425, -0.066222, 0.422056, 0.213134],
    [1.014498, -0.694396, -1.445716, 0.227981, 0.348169, 0.600983, 0.777544, 0.270116, 0.505469, -0.229806, -0.575543, 0.236450, 0.324266],
    [-0.166096, -0.476895, -0.074824, -0.405412, 0.103546, -0.123445, 0.002777, -0.074890, -0.290820, -0.249476, 0.119325, 0.007174, 0.151399],
    [1.285162, -1.033633, 0.786245, 0.211889, -0.435612, -0.725575, -0.368667, -1.330751, 0.229725, 0.123785, 0.059966, -0.314611, -0.067804],
], dtype=np.float32)
B1 = np.array([
    [0.016627],
    [0.162818],
    [0.838246],
    [-0.479039],
    [-0.076318],
    [0.007643],
    [0.458646],
    [0.484961],
    [0.689795],
    [0.048887],
    [-0.030904],
    [1.424686],
], dtype=np.float32)
L2 = np.array([
    [-0.046837, 1.128100, 0.127050, -1.452825, -0.034174, -0.024755, -1.810270, -1.721306, -1.970850, 0.189651, 0.217624, -0.870718],
    [0.153672, -0.883736, -1.017712, -0.285650, 0.071919, -0.013237, 0.623848, -0.055018, -2.832704, -0.808874, 0.020763, -0.679067],
    [0.015028, -0.082958, 3.485280, 0.512287, -0.227784, 0.053930, 0.220732, -0.023189, -0.361559, -0.156220, 0.212026, 0.772309],
], dtype=np.float32)
B2 = np.array([
    [-0.176306],
    [0.805084],
    [-0.980000],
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
    # The 9x9 confidence sum depends on a further 3x3 noise neighbourhood.
    halo = RADIUS+1
    for start in range(0, h, 96):
        end = min(start+96, h)
        lo, hi = max(start-halo, 0), min(end+halo, h)
        core = slice(start-lo, end-lo)
        inputs, candidates, scale = features(frame[:, lo:hi], old, lo, samples, future)
        a, b, c = infer(inputs[:, core])
        current = frame[11:14, start:end]
        # Keep bright specular peaks local to the current camera sample.
        protect = np.clip(2-np.max(current, axis=0), 0, 1)
        full, high, detail = candidates
        # Combined history weight never exceeds 55%. Bound the final correction
        # as well as the input luminance to avoid a runaway HDR contribution.
        factor = .55/np.maximum(.55, a+b)
        # A light sweep can change the whole neighbourhood coherently.
        # Compare both direction and amplitude, ignoring tiny differences.
        signal, residual = full[:, core], high[:, core]
        mean = signal-residual
        alignment = 2*np.sum(mean*signal, axis=0)/(.000144+np.sum(mean*mean+signal*signal, axis=0))
        # Favour strong, smooth changes. Detail and weak fluctuations still
        # benefit from temporal denoising even when the colours line up.
        shift = np.clip((np.max(np.abs(mean), axis=0)-.008)/.027, 0, 1)
        smooth = np.clip(1-2*inputs[6, core], 0, 1)
        coherent = shift*smooth*np.clip(2*alignment-.5, 0, 1)*np.minimum(inputs[1, core]*(81/40), 1)
        accepted += np.count_nonzero(protect*(1-coherent)*(a+b)*inputs[0, core] > .05)
        correction = ((a*signal+b*residual)*factor + c*detail[:, core])*(1-coherent)
        cap = scale[:, core]*protect
        offset = cap*np.clip(correction, -.16, .16)
        if first is not None:
            # Two independent predictions share the current frame. Keep at
            # least 28.5% current weight, and retain the HDR bound after fusion.
            past = first[start:end, :, :3].transpose(2, 0, 1)-current
            offset = np.clip(.65*(past+offset), -.16*cap, .16*cap)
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


def metal_kernel(library, source, params):
    import ctypes
    run = ctypes.CDLL(library).FMReconstructV2
    array = np.ctypeslib.ndpointer(dtype=np.float32, flags='C_CONTIGUOUS')
    run.argtypes = [ctypes.c_uint]*3 + [array]*4 + [ctypes.c_uint, ctypes.c_void_p, ctypes.c_char_p]
    run.restype = ctypes.c_int

    def apply(frame, old, samples, future=False, first=None):
        if len(frame) != 16 or len(old) < 15 or old.shape[1:] != frame.shape[1:]:
            return None
        h, w = frame.shape[1:]
        if first is not None and (first.shape != (h, w, 4) or first.dtype != np.float32
                                  or not first.flags.c_contiguous):
            return None
        pixels = shared_array((h, w, 4))
        accepted = run(w, h, samples, frame, old, params, pixels, future,
                       first.ctypes.data if first is not None else None, source)
        if accepted < 0:
            raise OSError('Metal reconstruction failed')
        return pixels, round(accepted/(w*h), 4)
    return apply


def accelerator(library, size):
    """Only load the shader bundled with this renderer revision."""
    if not library and sys.platform != 'win32':
        return None, None
    params = np.concatenate([x.ravel() for x in (L1, B1, L2, B2)])
    if params.size != 207:
        return None, None
    try:
        source = Path(__file__).with_name('reconstruct.cl').read_bytes()
        if library:
            return metal_kernel(library, source, params), 'METAL'
        from reconstruct_gpu import OpenCL
        return OpenCL(size, source, params), 'OPENCL'
    except (ImportError, OSError, MemoryError, AttributeError) as exc:
        print('FrameMark reconstruction:', exc, flush=True)
        return None, None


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
        # Wait for a real pair before compiling OpenCL or reserving VRAM.
        # Metal needs page-aligned storage from the first EXR read.
        self.opencl_pending = not library and sys.platform == 'win32'
        self.gpu, self.backend = accelerator(library, size) if library else (None, None)
        self.reset()

    def reset(self):
        self.previous = self.path = self.prediction = None

    def load(self, path, count_samples=False):
        if self.gpu and self.backend == 'METAL':
            try:
                return read_frame(path, self.size, count_samples, shared_array)
            except (MemoryError, OSError):
                self.gpu = None
        return read_frame(path, self.size, count_samples)

    def predict(self, frame, neighbour, info, future=False, first=None):
        if neighbour is None or np.array_equal(frame[11:14], neighbour[11:14]):
            return first
        start = time.perf_counter()
        if self.opencl_pending:
            self.opencl_pending = False
            self.gpu, self.backend = accelerator(None, self.size)
        result = None
        if self.gpu:
            try:
                result = self.gpu(frame, neighbour, self.samples, future, first)
            except (MemoryError, OSError) as exc:
                print('FrameMark reconstruction:', exc, flush=True)
                self.gpu = None
        backend = self.backend
        if result is None:
            backend = 'CPU'
            result = reconstruct(frame, neighbour, self.samples, future, first)
        pixels, fraction = result
        info['futureFraction' if future else 'historyFraction'] = fraction
        if info.get('reconstruction') != 'CPU':
            info['reconstruction'] = backend
        elapsed = (time.perf_counter()-start)*1000
        info['reconstructionMs'] = round(info.get('reconstructionMs', 0)+elapsed, 2)
        return pixels

    def stage(self, path, data, history, info):
        # Only raw neighbours are inputs. No accumulated colour is ever
        # fed back, so an interrupted take can resume from one verified EXR.
        if history is None:
            self.reset()
        elif self.path != history:
            self.previous = self.load(history)
        info['meanSamples'] = round(float(data[-1].mean())*self.samples, 2)
        self.prediction = self.predict(data, self.previous, info)
        self.previous, self.path = data, path

    def finish(self, following, scene, target, info):
        pixels = self.predict(self.previous, following, info, True, self.prediction)
        if pixels is None:
            pixels = np.ones((*self.previous.shape[1:], 4), dtype=np.float32)
            pixels[:, :, :3] = self.previous[11:14].transpose(1, 2, 0)
        self.prediction = None
        save(scene, target, pixels)
