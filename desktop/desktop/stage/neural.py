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


def surface_match(frame, prior, albedo, reverse, dx, dy, future):
    z, nx, ny, nz = frame[:4]
    pz, px, py, pn = prior[:4]
    vx, vy = reverse
    if future:
        vx, vy = -vx, -vy
    valid = ((np.abs(pz-z) < .03*z+.002)
             & (nx*px+ny*py+nz*pn > .94) & ((dx-vx)**2 + (dy-vy)**2 < 1.44))
    for current, old in zip(frame[8:11], albedo):
        valid &= np.abs(current-old) < .02+.10*current
    return valid


def reproject(frame, old, top, future):
    """Gather irradiance, testing each tap separately at silhouettes."""
    # Cycles XY links this sample to the previous frame, Y up. At the
    # old location ZW should match XY, with the same sign.
    # Reverse both vectors when the neighbour is the next raw frame.
    z = frame[0]
    dx, dy = -frame[4:6] if future else frame[6:8]
    h, w = z.shape
    # Subpixel roundoff on a locked camera otherwise spreads an HDR tap
    # into adjacent pixels. Snap only when BOTH axes are within 1/4096 px.
    still = (np.abs(dx) < 1/4096) & (np.abs(dy) < 1/4096)
    x = np.arange(w, dtype=np.float32)
    y = np.arange(top, top+h, dtype=np.float32)[:, None]
    u, v = x+dx, y-dy
    static = np.count_nonzero(still)
    if static:
        np.copyto(u, x, where=still)
        np.copyto(v, y, where=still)
    inside = ((frame[14] >= 0) & (z > 0) & (z < 1.e8)
              & (u >= 0) & (u < w-1) & (v >= 0) & (v < old.shape[1]-1))
    if static > z.size*.65:
        # Validate stationary receivers too. A moving occluder can reveal
        # a static wall, and the reflected lighting can still move on it.
        same = old[:, top:top+h]
        reverse = same[6:8] if future else same[4:6]
        valid = still & inside & (same[14] >= 0) & surface_match(frame, same, same[8:11], reverse, dx, dy, future)
        light = same[11:14]/(.10+same[8:11])*(.10+frame[8:11])
        light *= valid
        support = valid.astype(np.float32)
        pixels = np.nonzero(inside & ~still)
        if pixels[0].size:
            moving = (slice(None), *pixels)
            light[moving], support[pixels] = gather(
                frame[moving], old, dx[pixels], dy[pixels], u[pixels], v[pixels], True, future)
        return light, support
    return gather(frame, old, dx, dy, np.where(inside, u, 0), np.where(inside, v, 0), inside, future)


def gather(frame, old, dx, dy, u, v, inside, future):
    x, y = u.astype(np.intp), v.astype(np.intp)
    fx, fy = u-x.astype(np.float32), v-y.astype(np.float32)
    planes = old.reshape(len(old), -1)
    motion = planes[6:8] if future else planes[4:6]
    energy = np.zeros_like(frame[8:11])
    support = np.zeros_like(dx)
    base = y*old.shape[2]+x
    for oy, wy in ((0, 1-fy), (1, fy)):
        for ox, wx in ((0, 1-fx), (1, fx)):
            weight = wx*wy
            if not weight.any():
                continue
            offset = oy*old.shape[2]+ox
            index = base+offset if offset else base
            # Read only the planes used by the surface test and the light.
            prior = [plane[index] for plane in planes[:4]]
            albedo = [plane[index] for plane in planes[8:11]]
            reverse = [plane[index] for plane in motion]
            valid = surface_match(frame, prior, albedo, reverse, dx, dy, future)
            weight *= inside & (planes[14][index] >= 0) & valid
            support += weight
            for c in range(3):
                energy[c] += weight*planes[11+c][index]/(.10+albedo[c])
    energy *= (.10+frame[8:11])/np.maximum(support, .5)
    return energy, support


def guidance(frame, luma=None):
    color = frame[11:14]
    if luma is None:
        luma = color.mean(axis=0)
    scale = .02 + np.maximum((color + luma)*.5, 0)
    noise = box_sum(np.maximum(frame[14], 0), 1)/9
    return scale, noise


def project(frame, old, top, future, scale, noise):
    light, support = reproject(frame, old, top, future)
    valid = (frame[14] >= 0) & (support >= .5)
    delta = (light - frame[11:14])/scale
    delta *= valid  # Invalid taps cannot vote for a local bright or dark outlier.
    limit = .24 + np.minimum(2*noise, .85)
    confidence = valid*np.maximum(0, 1-(np.max(np.abs(delta), axis=0)/limit)**2)
    return delta, confidence


def band_rows(width):
    # On narrow frames the extra halo passes and matrix setup can cost
    # more than the filter. Pack up to 128K pixels in 32-row multiples,
    # retaining the original 96 rows for wider frames.
    return max(96, (128*1024//width//32)*32)


def project_history(frame, old):
    """Cache one reprojected observation, never a displayable prediction."""
    h, w = frame.shape[1:]
    result = np.empty((h, w, 4), dtype=np.float32)
    rows = band_rows(w)
    for start in range(0, h, rows):
        end = min(start+rows, h)
        lo, hi = max(start-1, 0), min(end+1, h)
        band = frame[:, lo:hi]
        d, weight = project(band, old, lo, False, *guidance(band))
        crop = slice(start-lo, end-lo)
        result[start:end, :, :3] = d[:, crop].transpose(1, 2, 0)
        result[start:end, :, 3] = weight[crop]
    return result, round(np.count_nonzero(result[:, :, 3] > .1)/(w*h), 4)


def features(frame, old, top, samples, future=False):
    """Single-neighbour training inputs for fit-stage-reconstruction.py."""
    inputs, terms, scale, _ = resolve_features(frame, old, top, samples, future, None)
    return inputs, terms[:3], scale


def reflection_motion(luma, slope, noise):
    """Squared residual displacement along the brightness gradient, capped at one pixel."""
    field = np.pad(luma, 1, mode='edge')
    gx = .5*(field[1:-1, 2:]-field[1:-1, :-2])
    gy = .5*(field[2:, 1:-1]-field[:-2, 1:-1])
    # Normal flow after geometric reprojection. Regularize the aperture
    # problem in flat regions and avoid treating path noise as motion.
    norm = gx*gx + gy*gy
    floor = .02 + (.08+.3*noise)*np.maximum(luma, 0)
    velocity = np.clip(slope, -1, 1)/(norm+floor*floor)
    return np.minimum(1, norm*velocity*velocity)


def resolve_features(frame, old, top, samples, future, history):
    current = frame[11:14]
    luma = current.mean(axis=0)
    scale, noise = guidance(frame, luma)
    count = np.clip(frame[15]*samples, 1, samples) if len(frame) == 16 else np.full_like(noise, samples)
    detail = (np.stack([box_sum(c, 1) for c in current])/9-current)/scale
    rough = np.max(np.abs(detail), axis=0)
    if old is None:
        direction, confidence = history[:, :, :3].transpose(2, 0, 1), history[:, :, 3]
    else:
        direction, confidence = project(frame, old, top, future, scale, noise)
    next_weight = confidence
    common = None
    if old is not None and history is not None:
        prior, weight = history[:, :, :3].transpose(2, 0, 1), history[:, :, 3]
        # Median of [previous, current, next] relative to current. A missing
        # projection or a monotonic lighting change gives zero correction.
        lower = np.minimum(np.maximum(direction, prior), 0)
        boost = np.maximum(np.minimum(direction, prior), 0)
        neg = np.minimum(np.maximum(lower, detail), 0)
        pos = np.maximum(np.minimum(boost, detail), 0)
        # Two bilinear taps can soften the same real glint. Require noise
        # and favour independent fluctuations over this repeatable bias.
        difference = direction-prior
        variation = np.max(np.abs(difference), axis=0)
        noisy = np.minimum(1, noise*5)
        gate = np.minimum(1, .12 + variation*1.65)*noisy
        gate *= np.clip(1.7-rough, 0, 1)
        delta = .5*(direction*confidence + prior*weight)
        # Limit unsupported positive spill into midtones. A saturated glint
        # or a brightening supported on both sides bypasses this limiter.
        level = np.clip(np.max(current, axis=0), 0, 1)
        delta -= 2*level*(1-level)*np.maximum(delta-boost, 0)
        confidence = .5*(confidence + weight)
        common = (neg+pos)*gate*(1-confidence)
        slope = .5*np.mean(difference*scale, axis=0)
        motion = reflection_motion(luma, slope, noise)
        # Reserve the extra median for distinct subpixel samples within
        # the spatial support. Fast crossings can hide a true one-frame
        # reflection from both neighbours even when the surface matches.
        travel = np.max(np.abs(frame[4:8]), axis=0)
        overlap = np.minimum(1, 4*travel)*np.clip(2-travel/RADIUS, 0, 1)
        stable = (1-motion)*np.maximum(1-rough, 0)*np.minimum(1, 2*confidence)
        common += .42*(lower+boost)*noisy*stable*overlap*np.minimum(1, 4*variation)
        direction = delta/np.maximum(confidence, 1.e-8)
    else:
        delta = direction*confidence
    change = np.max(np.abs(direction), axis=0)
    agreement = np.max(np.abs(direction-detail), axis=0)
    area = box_sum(confidence, RADIUS)
    local = np.stack([box_sum(d, RADIUS) for d in delta])/np.maximum(area, 1)
    high = (delta-local*confidence)*np.clip(area/20, 0, 1)
    spread = box_sum(rough.clip(0, .25), 1)/9
    detail *= np.clip(1-(rough/(.12+.18*noise))**2, 0, 1)*confidence
    dx, dy = frame[4:6] if future and old is not None else frame[6:8]
    features = np.stack([
        confidence, area/81, change*6, np.max(np.abs(local), axis=0)*16,
        np.max(np.abs(high), axis=0)*8, rough*12, spread*12,
        np.sqrt(dx**2+dy**2)*.5,
        frame[8:11].mean(axis=0)*3, luma*2,
        np.sqrt(16/count), noise*4, agreement*8,
    ])
    return features.clip(0, 3), (delta, high, detail, common), scale, next_weight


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
    rows = band_rows(w)
    for start in range(0, h, rows):
        end = min(start+rows, h)
        lo, hi = max(start-halo, 0), min(end+halo, h)
        core = slice(start-lo, end-lo)
        history = None if first is None else first[lo:hi]
        inputs, candidates, scale, next_weight = resolve_features(
            frame[:, lo:hi], old, lo, samples, future, history)
        a, b, c = infer(inputs[:, core])
        current = frame[11:14, start:end]
        # Keep saturated specular peaks local to the current camera sample.
        protect = np.clip(2-np.max(current, axis=0), 0, 1)
        full, high, detail, common = candidates
        # The neural branch gets at most .55 of the signal, scaled by 1.3
        # with two observations. The extremum term uses the unused confidence
        # and shares the same HDR correction bound.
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
        accepted += np.count_nonzero(next_weight[core] > .1)
        correction = ((a*signal+b*residual)*factor + c*detail[:, core])*(1-coherent)
        cap = scale[:, core]*protect
        if common is not None:
            correction = 1.30*correction + .65*common[:, core]*(1-coherent)
        offset = cap*np.clip(correction, -.16, .16)
        color = current + offset
        np.maximum(color, np.minimum(current, 0), out=color)
        result[start:end, :, :3] = color.transpose(1, 2, 0)
    return result, round(accepted/(w*h), 4)


def metal_kernel(library, source, params):
    import ctypes as ct
    import weakref
    lib = ct.CDLL(library)
    run = lib.FMReconstructV4
    run.argtypes = [ct.c_uint]*3 + [ct.c_void_p]*4 + [ct.c_uint, ct.c_void_p, ct.c_char_p]
    run.restype = ct.c_int
    create, release = lib.FMAllocateShared, lib.FMReleaseShared
    create.argtypes = [ct.c_size_t, ct.POINTER(ct.c_void_p)]
    create.restype = ct.c_void_p
    release.argtypes, release.restype = [ct.c_void_p], None

    def allocate(shape, dtype=np.float32):
        size = int(np.prod(shape))*np.dtype(dtype).itemsize
        addr = ct.c_void_p()
        handle = create(size, ct.byref(addr))
        if not handle:
            raise MemoryError('Metal shared allocation failed')
        try:
            storage = (ct.c_ubyte*size).from_address(addr.value)
            storage.metal = handle
            weakref.finalize(storage, release, handle)
        except BaseException:
            release(handle)
            raise
        return np.ndarray(shape, dtype=dtype, buffer=storage)

    def buffer(array):
        # Successors arrive as a prefix view without the sample count.
        if array.dtype != np.float32 or not array.flags.c_contiguous:
            return None
        owner = array
        while isinstance(owner, np.ndarray):
            owner = owner.base
        if not isinstance(owner, ct.Array) or array.ctypes.data != ct.addressof(owner):
            return None
        return getattr(owner, 'metal', None)

    def apply(frame, old, samples, future=False, first=None):
        # 0 projects history, 1 resolves using the successor, 2 flushes a cut.
        mode = 2 if old is None else int(future)
        if old is None:
            if first is None:
                return None
            old = frame
        if len(frame) != 16 or len(old) < 15 or old.shape[1:] != frame.shape[1:]:
            return None
        h, w = frame.shape[1:]
        now, other = buffer(frame), buffer(old)
        prior = buffer(first) if first is not None else None
        if not now or not other or (first is not None and (not prior or first.shape != (h, w, 4))):
            return None
        pixels = allocate((h, w, 4))
        accepted = run(w, h, samples, now, other, params.ctypes.data, buffer(pixels), mode, prior, source)
        if accepted < 0:
            raise OSError('Metal reconstruction failed')
        return pixels, round(accepted/(w*h), 4)
    apply.allocate = allocate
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
        # Metal uses its own shared storage from the first EXR read.
        self.opencl_pending = not library and sys.platform == 'win32'
        self.gpu, self.backend = accelerator(library, size) if library else (None, None)
        self.reset()

    def reset(self):
        self.previous = self.path = self.projection = None

    def load(self, path, count_samples=False):
        if self.gpu and self.backend == 'METAL':
            try:
                return read_frame(path, self.size, count_samples, self.gpu.allocate)
            except (MemoryError, OSError):
                self.gpu = None
        return read_frame(path, self.size, count_samples)

    def predict(self, frame, neighbour, info, future=False, first=None):
        # Reject unequal images cheaply before comparing every RGB value.
        if (neighbour is not None and np.array_equal(frame[11, ::32, ::32], neighbour[11, ::32, ::32])
                and np.array_equal(frame[11:14], neighbour[11:14])):
            neighbour = None
        if neighbour is None and first is None:
            return None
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
            result = (reconstruct(frame, neighbour, self.samples, future, first) if future
                      else project_history(frame, neighbour))
        pixels, fraction = result
        # Per-direction coverage at the projection gate, before the shared
        # neural pass. A history-only flush must not claim future samples.
        if neighbour is not None:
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
        self.projection = self.predict(data, self.previous, info)
        self.previous, self.path = data, path

    def finish(self, following, scene, target, info):
        pixels = self.predict(self.previous, following, info, True, self.projection)
        if pixels is None:
            pixels = np.ones((*self.previous.shape[1:], 4), dtype=np.float32)
            pixels[:, :, :3] = self.previous[11:14].transpose(1, 2, 0)
        self.projection = None
        save(scene, target, pixels)
