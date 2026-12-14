"""Independent Cycles batches, a bounded refinement pass and one HDR composite."""
from contextlib import contextmanager
import json
import mmap
import time

import bpy
import numpy as np

import exr_blocks


@contextmanager
def planes(path, size, write=False, packed=False):
    # Cycles writes single-part, uncompressed float scanlines. Validate the
    # layout before touching pixels, including the true size of border renders.
    layout = exr_blocks.layout(path, size)
    if not layout:
        raise ValueError('方差采样需要未压缩的浮点 Cycles 分层')
    start, names, _ = layout
    w, h = size
    stride = w*len(names) + 2
    with path.open('r+b' if write else 'rb') as f:
        with mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_WRITE if write else mmap.ACCESS_READ) as buf:
            rows = np.ndarray((h, stride), '<i4', buf, start)
            if not np.array_equal(rows[:, 0], np.arange(h)) or np.any(rows[:, 1] != 4*(stride-2)):
                raise ValueError('方差采样扫描行损坏')
            names = [key.removeprefix('ViewLayer.') for key in names]
            if packed:
                yield rows, names
            else:
                pixels = rows[:, 2:].view('<f4').reshape(h, len(names), w)
                yield {key: pixels[:, i] for i, key in enumerate(names)}


def surface_edges(path, size):
    # First-hit Z and denoising depth describe different paths. Compare
    # like with like, across both sides of each discontinuity. The full
    # depth plane keeps the result independent of EXR strip boundaries.
    with planes(path, size) as layers:
        z = layers['Depth.Z']
        edges = np.zeros(z.shape, np.float32)
        for depth, mask in ((z, edges), (z.T, edges.T)):
            a, b = depth[:-1], depth[1:]
            jump = np.abs(a-b)
            jump /= .0001+.01*np.minimum(a, b)
            np.clip(jump-1., 0., 1., out=jump)
            np.maximum(mask[:-1], jump, out=mask[:-1])
            np.maximum(mask[1:], jump, out=mask[1:])
    return edges


def luminance(batch, glossy=False):
    def channel(c):
        if not glossy:
            return batch['Combined.'+c]
        return (batch['GlossDir.'+c] + batch['GlossInd.'+c])*batch['GlossCol.'+c]
    return .2126*channel('R') + .7152*channel('G') + .0722*channel('B')


def estimate(a, b, variance, risk):
    # Two independent equal-size randomized batch means A and B. Their sample
    # variance is (A-B)^2/2. The mean of both batches has half that variance.
    # Only the scheduling signal is normalized and clipped, never the EXR.
    for i in range(2):
        x, y = luminance(a, i), luminance(b, i)
        variance[i] = ((x-y)*.5)**2
        scale = .025 + np.maximum((x+y)*.5, 0)
        relative = np.minimum(variance[i]/(scale*scale), 1.)
        if i:
            np.maximum(risk, relative, out=risk)
        else:
            risk[:] = relative


def regions(risk, tile=96, faces=()):
    # Keep the render count bounded even for hundreds of disconnected glints.
    # Choose a single rectangle or two disjoint strips with a shared split.
    h, w = risk.shape
    ys, xs = np.arange(0, h, tile), np.arange(0, w, tile)
    area = np.minimum(h-ys, tile)[:, None]*np.minimum(w-xs, tile)
    sums = np.add.reduceat(np.add.reduceat(risk, ys, axis=0, dtype=np.float64), xs, axis=1)
    grid = sums/area
    peak = np.unravel_index(grid.argmax(), grid.shape)
    y, x = int(ys[peak[0]]), int(xs[peak[1]])
    patch = dict(x=x, y=y, width=min(tile, w-x), height=min(tile, h-y), score=float(grid[peak]))
    threshold = max(.0036, .36*np.percentile(grid, 95), .065*grid[peak])
    hot = grid > threshold
    if faces:
        # Keep the baseline hot set and variance measurement intact.
        # Only lower the admission threshold near projected eyes and mouths.
        # Use distance to the tile, so a small face on a tile edge is covered.
        priority = np.zeros_like(grid)
        for cx, cy, radius in faces:
            r = max(8., radius*w)
            dx = np.maximum(0., np.abs(xs+tile/2-cx*w)-tile/2)/r
            dy = np.maximum(0., np.abs(ys+tile/2-cy*h-.3*r)-tile/2)/(1.3*r)
            np.maximum(priority, np.clip(1.-dx**2-dy[:, None]**2, 0., 1.), out=priority)
        extra = (grid > threshold/(1.+2.*priority)) & ~hot
        patch['faceTiles'] = int(np.count_nonzero(extra))
        hot |= extra
    if not hot.any():
        return [], patch
    rows, cols = np.nonzero(hot)
    # Give OIDN clean support outside the high-error core. Never sample any
    # pixel twice in the refinement pass, even where support bands touch.
    def bounds(r, c):
        return (max(0, int(c.min())*tile-16), max(0, int(r.min())*tile-16),
                min(w, int(c.max()+1)*tile+16), min(h, int(r.max()+1)*tile+16))

    def cost(rects):
        return sum((x1-x0)*(y1-y0) for x0, y0, x1, y1 in rects) + (len(rects)-1)*w*h*.18

    best = [bounds(rows, cols)]
    for axis, cells in enumerate((cols, rows)):
        for split in np.unique(cells)[1:]:
            left = cells < split
            a, b = list(bounds(rows[left], cols[left])), list(bounds(rows[~left], cols[~left]))
            if a[axis+2] > b[axis]:
                a[axis+2] = b[axis] = int(split)*tile
            if cost((a, b)) < cost(best):
                best = [tuple(a), tuple(b)]
    return best, patch


def merge_matte(a, b, prefix, weight):
    # Cryptomatte IDs are bit patterns. Combine coverage by ID, then retain
    # the strongest ranks. Skip the common case of identical ID ordering.
    keys = sorted((k for k in a if k.startswith(prefix) and k.endswith(('.r', '.b'))),
                  key=lambda k: (k[:-1], k.endswith('.b')))
    if not keys:
        return
    coverage = [k[:-1]+('g' if k.endswith('.r') else 'a') for k in keys]
    different = np.logical_or.reduce([a[k] != b[k] for k in keys])
    if different.any():
        w = weight[different] if np.ndim(weight) else weight
        ids = np.stack([p[k][different] for p in (a, b) for k in keys])
        weights = np.stack([p[k][different]*v for p, v in ((a, 1-w), (b, w)) for k in coverage])
        for i in range(len(ids)-1):
            matches = ids[i+1:] == ids[i]
            weights[i] += np.sum(weights[i+1:], axis=0, where=matches)
            weights[i+1:][matches] = 0
        order = np.argsort(-weights, axis=0, kind='stable')[:len(keys)]
        selected = np.take_along_axis(weights, order, 0)
        selected_ids = np.where(selected > 0, np.take_along_axis(ids, order, 0), 0)
    for i, (key, value) in enumerate(zip(keys, coverage)):
        a[value] += (b[value]-a[value])*weight
        if different.any():
            a[key][different], a[value][different] = selected_ids[i], selected[i]


def merge(a, b, weight, fraction):
    # Average radiance, not the product of two averaged demodulated passes.
    # Leave reference-surface data (motion, depth, normal) on the first hit.
    for family in ('Diff', 'Gloss', 'Trans'):
        for c in 'RGB':
            color = family+'Col.'+c
            ca, cb = a[color], b[color]
            merged = ca + (cb-ca)*weight
            for component in ('Dir', 'Ind'):
                key = family+component+'.'+c
                if key in a:
                    energy = a[key]*ca*(1-weight) + b[key]*cb*weight
                    np.divide(energy, merged, out=a[key], where=merged != 0)
                    a[key][merged == 0] = 0
            ca[:] = merged
    for key, plane in a.items():
        if key.startswith(('Combined.', 'Emit.', 'Env.', 'VolumeDir.', 'VolumeInd.',
                           'Mist.', 'Denoising Albedo.', 'Denoising Normal.', 'Denoising Depth.')):
            plane += (b[key]-plane)*weight
    for prefix in ('CryptoObject', 'CryptoMaterial'):
        merge_matte(a, b, prefix, weight)
    a['Debug Sample Count.X'][:] = fraction


def integrate(target, source, size, rect, samples, cap, pilot=None):
    x0, y0, x1, y1 = rect
    with planes(target, size, True) as base, planes(source, (x1-x0, y1-y0)) as extra:
        if base.keys() != extra.keys():
            raise ValueError('补算光照分层不匹配')
        for y in range(y0, y1, 96):
            end = min(y+96, y1)
            a = {k: v[y:end, x0:x1] for k, v in base.items()}
            b = {k: v[y-y0:end-y0] for k, v in extra.items()}
            if pilot is not None:
                variance, risk = pilot
                estimate(a, b, variance[:, y:end], risk[y:end])
                merge(a, b, .5, 2*samples/cap)
            else:
                # Cycles reports counts relative to this pass's budget.
                # Normalize to the requested frame ceiling only after merging.
                taken = np.rint(b['Debug Sample Count.X']*samples)
                if not np.all((taken > 0) & (taken <= samples)):
                    raise ValueError('补算样本计数异常')
                total = (cap-samples) + taken
                merge(a, b, taken/total, total/cap)


def composite(scene, path):
    # An image-only compositor graph lets Blender run its existing GPU OIDN
    # and glare exactly once, on the full linear frame, without retracing it.
    graph = scene.node_tree
    source = graph.nodes.get('Render Layers')
    links = [(link.from_socket.name, link.to_socket) for link in graph.links if link.from_node == source]
    image = bpy.data.images.load(str(path), check_existing=False)
    node = graph.nodes.new('CompositorNodeImage')
    try:
        node.image = image
        for name, target in links:
            graph.links.new(node.outputs['Combined' if name == 'Image' else name], target)
        graph.nodes.remove(source)
        scene.render.use_compositing = True
        bpy.ops.render.render(write_still=False)
    finally:
        graph.nodes.remove(node)
        bpy.data.images.remove(image)
        source = graph.nodes.get('Render Layers') or graph.nodes.new('CompositorNodeRLayers')
        for name, target in links:
            graph.links.new(source.outputs[name], target)


def render(scene, paths, size, gpu=None, prime=False, faces=()):
    raw, lobe, report = paths
    render, cycles = scene.render, scene.cycles
    w, h = size
    full = (0, 0, w, h)
    cap, adaptive, seed = cycles.samples, cycles.use_adaptive_sampling, cycles.seed
    pilot = cap//4
    remainder = cap-2*pilot
    extra = raw.with_suffix('.batch.exr')
    accumulate = gpu.integrate if gpu is not None else integrate
    variance = np.empty((2, h, w), dtype=np.float32)
    risk = np.empty((h, w), dtype=np.float32)
    started = time.monotonic()

    def trace(path, rect, n, scramble):
        path.unlink(missing_ok=True)
        render.use_border = render.use_crop_to_border = rect != full
        x0, y0, x1, y1 = rect
        # EXR rows start at the top, Blender's border starts at the bottom.
        render.border_min_x = (x0+.125)/w if x0 else 0.
        render.border_max_x = min(1., (x1+.125)/w)
        render.border_min_y = (h-y1+.125)/h if y1 < h else 0.
        render.border_max_y = min(1., (h-y0+.125)/h)
        cycles.seed = seed ^ scramble
        cycles.samples = n
        render.filepath = str(path)
        bpy.ops.render.render(write_still=True)

    try:
        render.use_compositing = cycles.use_adaptive_sampling = False
        trace(raw, full, pilot, 0x127bc3)
        trace(extra, full, pilot, 0x6d2b79)
        sampled = time.monotonic()
        accumulate(raw, extra, size, full, pilot, cap, (variance, risk))
        if not np.isfinite(variance).all() or not np.isfinite(risk).all():
            raise ValueError('光照样本方差异常')
        if prime:
            return
        rects, peak = regions(risk, faces=faces)
        planned = time.monotonic()
        cycles.use_adaptive_sampling = True
        for rect in rects:
            trace(extra, rect, remainder, 0)
            accumulate(raw, extra, size, rect, remainder, cap)
        if gpu is not None:
            gpu.finish(raw)
    finally:
        extra.unlink(missing_ok=True)
        if prime:
            raw.unlink(missing_ok=True)
        cycles.samples, cycles.use_adaptive_sampling, cycles.seed = cap, adaptive, seed
        render.use_border = render.use_crop_to_border = False
        render.border_min_x = render.border_min_y = 0.
        render.border_max_x = render.border_max_y = 1.
        render.filepath = str(raw)
        render.use_compositing = True

    combined = time.monotonic()
    composite(scene, raw)
    if not lobe.is_file():
        raise ValueError('方差采样合成未生效')
    metadata = dict(batchSamples=pilot, extraSamples=remainder, regions=rects, patch=peak,
                    refinedPixels=sum((x1-x0)*(y1-y0) for x0, y0, x1, y1 in rects),
                    lightVariance=float(variance[0].mean(dtype=np.float64)),
                    glossyVariance=float(variance[1].mean(dtype=np.float64)),
                    pilotSeconds=round(sampled-started, 3), planSeconds=round(planned-sampled, 3),
                    refinementSeconds=round(combined-planned, 3), filterSeconds=round(time.monotonic()-combined, 3))
    if gpu is not None:
        metadata.update(gpu.stats())
        np.savez(report, variance=variance, metadata=json.dumps(metadata), detail=gpu.detail, guide=gpu.guide)
    else:
        np.savez(report, variance=variance, metadata=json.dumps(metadata))


def blocks(source, report, counts):
    with np.load(report, allow_pickle=False) as saved:
        values = saved['variance']
        detail = saved['detail'] if 'detail' in saved.files else None
        if counts is not None:
            counts['variance'] = json.loads(str(saved['metadata']))
    for rows, data, spec in source:
        data['PilotVariance.Y'] = values[0, rows]
        data['PilotGlossVariance.Y'] = values[1, rows]
        if detail is not None:
            data['PilotDetail.Y'] = detail[rows]
        yield rows, data, spec


def stabilize_gloss(frame, ray, power):
    # One conservative diffusion step. Each undirected edge transfers equal
    # and opposite linear RGB, preserving the energy of isolated glints.
    # Do not move signal across depth, normal or albedo discontinuities.
    glossy = ray[:, :, 14:17]
    delta = np.zeros_like(glossy)
    light = .2126*glossy[:, :, 0] + .7152*glossy[:, :, 1] + .0722*glossy[:, :, 2]
    for axis in (0, 1):
        a, b = [slice(None)]*2, [slice(None)]*2
        a[axis], b[axis] = slice(None, -1), slice(1, None)
        a, b = tuple(a), tuple(b)
        noise = power[a]+power[b]
        # Skip the majority of pixels on matte objects.
        signal = light[a]+light[b]
        active = (signal > .02) & (noise > (.004 + .06*signal)**2) & (power[a] > 0) & (power[b] > 0)
        if not active.any():
            continue
        y, x = np.nonzero(active)
        u, v = y+(axis == 0), x+(axis == 1)
        first, second = ray[y, x, :11], ray[u, v, :11]
        same = np.abs(first[:, 0]-second[:, 0]) < .01*np.minimum(first[:, 0], second[:, 0])
        same &= np.sum((first[:, 1:4]-second[:, 1:4])**2, axis=1) < .12
        same &= np.sum((first[:, 8:11]-second[:, 8:11])**2, axis=1) < .035
        strength = noise[y, x]
        difference = (light[y, x]-light[u, v])**2
        weight = .16*same*strength/(strength + difference + 1e-9)
        flux = (glossy[u, v]-glossy[y, x])*weight[:, None]
        delta[y, x] += flux
        delta[u, v] -= flux
    glossy += delta
    frame += delta
