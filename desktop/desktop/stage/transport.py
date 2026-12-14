"""Cycles transport passes, HDR reconstruction and paired EXR delivery."""
from concurrent.futures import ThreadPoolExecutor
import base64
import json
import os
import shutil
import subprocess
import time
import bpy
import numpy as np
import OpenImageIO as io

from output import digest, write_json, check_exr
import linear
import exr_blocks


def configure(scene, spec, root):
    d = spec['delivery']
    guided = d.get('filmFilter') == 'guided'
    indirect = d.get('sampling') in ('indirect', 'variance', 'varianceGpu')
    history = d.get('temporalMode') == 'linear'
    if guided and (d['master'] or d.get('temporal') or scene.render.use_motion_blur):
        raise ValueError('轻量 HDR 仅支持关闭运动模糊的审片')
    layer = scene.view_layers[0]
    layer.use_pass_z = layer.use_pass_normal = layer.use_pass_vector = not guided or history
    layer.use_pass_emit = layer.use_pass_environment = True
    if indirect:
        layer.use_pass_diffuse_indirect = layer.use_pass_diffuse_color = True
    if not guided:
        for surface in ('diffuse', 'glossy', 'transmission'):
            for component in ('direct', 'indirect', 'color'):
                setattr(layer, 'use_pass_' + surface + '_' + component, True)
        layer.cycles.use_pass_volume_direct = layer.cycles.use_pass_volume_indirect = True
    layer.cycles.denoising_store_passes = layer.cycles.pass_debug_sample_count = True
    # Select once for the entire take, including temporal guides and repairs.
    # The classic distribution still samples emitters and keeps MIS enabled.
    scene.cycles.use_light_tree = spec['delivery'].get('lightSampling', 'tree') == 'tree'
    scene.cycles.sample_clamp_indirect = spec['delivery'].get('indirectClamp', 32)
    scene.cycles.use_animated_seed = False
    if spec['device'] == 'OPTIX':
        scene.render.compositor_denoise_device = 'GPU'
    fmt = scene.render.image_settings
    fmt.file_format = 'OPEN_EXR_MULTILAYER'
    fmt.color_depth = '32'
    fmt.color_mode = 'RGBA'
    fmt.exr_codec = 'NONE'
    scene.use_nodes = True
    graph = scene.node_tree
    layers = graph.nodes.get('Render Layers').outputs
    sink = graph.nodes.new('CompositorNodeOutputFile')
    sink.format.file_format = 'OPEN_EXR_MULTILAYER'
    sink.format.color_depth = '32'
    sink.format.exr_codec = 'NONE'
    sink.base_path = str(root / 'lobe-')
    sink.layer_slots.clear()

    def combine(op, a, b):
        mix = graph.nodes.new('CompositorNodeMixRGB')
        mix.blend_type = op
        mix.inputs[0].default_value = 1
        mix.use_clamp = False
        graph.links.new(a, mix.inputs[1])
        graph.links.new(b, mix.inputs[2])
        return mix.outputs[0]

    def save(name, value):
        sink.layer_slots.new(name)
        graph.links.new(value, sink.inputs[-1])

    def filter_pass(name, value):
        denoise = graph.nodes.new('CompositorNodeDenoise')
        denoise.prefilter = 'ACCURATE'
        denoise.quality = 'HIGH'
        denoise.inputs['HDR'].default_value = True
        graph.links.new(value, denoise.inputs['Image'])
        for guide in ('Normal', 'Albedo'):
            graph.links.new(layers['Denoising ' + guide], denoise.inputs[guide])
        save(name, denoise.outputs[0])

    # Preserve any energy not accounted for by the lighting passes (including
    # partially covered pixels). Direct lights and environment bypass OIDN.
    direct = combine('ADD', layers['Emit'], layers['Env'])
    base = combine('SUBTRACT', layers['Image'], direct)
    filter_pass('Joint', base)
    if spec['shot'].get('bloom'):
        node = graph.nodes.new('CompositorNodeGlare')
        node.glare_type = 'FOG_GLOW'
        node.quality = 'HIGH'
        node.inputs['Threshold'].default_value = 1.2
        node.inputs['Strength'].default_value = spec['shot']['bloom']
        graph.links.new(layers['Emit'], node.inputs[0])
        if guided:
            direct = combine('ADD', node.outputs[0], layers['Env'])
        else:
            save('Glow', combine('SUBTRACT', node.outputs[0], layers['Emit']))
    if guided:
        # One compositor output, no full Render Result or separate lobe EXR.
        # Keep all four motion channels and omit unused guides for stills.
        save('Direct', direct)
        save('Samples', layers['Debug Sample Count'])
        if indirect:
            # Keep the single OIDN evaluation and export scalar diagnostics
            # instead of the full noisy, albedo and diffuse passes.
            diffuse = combine('MULTIPLY', layers['DiffInd'], layers['DiffCol'])
            for name, value in (('Bounce', diffuse), ('Signal', base)):
                luminance = graph.nodes.new('CompositorNodeRGBToBW')
                graph.links.new(value, luminance.inputs[0])
                save(name, luminance.outputs[0])
        if history:
            for name in ('Depth', 'Normal', 'Vector', 'Denoising Albedo'):
                save(name, layers[name])
        if 'mist' in spec:
            save('Mist', layers['Mist'])
        return
    for key in (('Gloss', 'Trans', 'Diff') if indirect else ('Gloss', 'Trans')):
        illumination = layers[key+'Ind']
        if key == 'Gloss' and d.get('sampling') in ('variance', 'varianceGpu'):
            illumination = combine('ADD', illumination, layers['GlossDir'])
        value = combine('MULTIPLY', illumination, layers[key+'Col'])
        filter_pass(key, value)
        base = combine('SUBTRACT', base, value)
    filter_pass('Base', base)


def chunks(*paths):
    streams = []
    try:
        for path in paths:
            stream = io.ImageInput.open(str(path))
            if not stream:
                raise ValueError('缺少 Cycles 光照分层')
            streams.append(stream)
        raw = streams[0]
        for y in range(0, raw.spec().height, 128):
            end = min(y+128, raw.spec().height)
            values = {}
            for stream in streams:
                data = stream.read_scanlines(0, 0, y, end, 0, 0, stream.spec().nchannels, io.FLOAT)
                if data is None:
                    raise ValueError(stream.geterror())
                for i, key in enumerate(stream.spec().channelnames):
                    if not key.startswith('Composite.'):
                        values[key.removeprefix('ViewLayer.')] = data[:, :, i]
            yield slice(y, end), values, raw.spec()
    finally:
        for stream in streams:
            stream.close()


def rgb(block, name):
    return np.stack([block[name+'.'+c] for c in 'RGB'])


def source_chunks(paths, size, fast, counts=None):
    if len(paths) == 3:
        import variance
        return variance.blocks(source_chunks(paths[:2], size, fast), paths[2], counts)
    sources = exr_blocks.layouts(paths, size) if fast else None
    if sources:
        return exr_blocks.chunks(paths, size, sources)
    return chunks(*paths)


def luma(rgb):
    return .2126*rgb[0] + .7152*rgb[1] + .0722*rgb[2]


def measure_light(totals, rows, samples, light, bounce, raw):
    # Sample Count is normalized to the ceiling. Measure the non-emissive
    # lighting in scene-linear space. The two regions can overlap.
    signal = luma(light)
    lit = signal > .0001
    totals['pixels'] += samples.size
    totals['capped'] += int(np.count_nonzero(samples >= .9999))
    dark = lit & (signal < .06)
    for name, mask in (('dark', dark), ('bounce', lit & (bounce >= signal*.5))):
        totals[name] += int(np.count_nonzero(mask))
        totals[name+'Sum'] += float(np.sum(samples, where=mask, dtype=np.float64))
    if 'variance' in totals:
        totals['patch'] = totals['variance']['patch']
        return

    # Rank 128px patches for inspection, not as a variance estimate. A tiny
    # highlight or a cropped edge must not outrank a large noisy shadow.
    residual = np.minimum(np.abs(raw-signal)/(.01 + np.maximum(signal, 0)), 1)
    height, width = samples.shape
    columns = np.sum(residual*samples, axis=0, where=dark, dtype=np.float64)
    scores = np.add.reduceat(columns, np.arange(0, width, 128))/(128*128)
    index = int(scores.argmax())
    if scores[index] > totals.get('patch', {}).get('score', .0001):
        x = index*128
        totals['patch'] = dict(x=x, y=rows.start, width=min(128, width-x), height=height,
                               score=float(scores[index]))


def sampling_summary(receipts, cycles, first, rate):
    # Weight by actual pixels, including resumed frames and excluding guides.
    def total(key):
        return sum(f['lightCounts'][key] for f in receipts)

    result = dict(threshold=round(cycles.adaptive_threshold, 5), minimum=cycles.adaptive_min_samples,
                  minimumBounces=cycles.min_light_bounces, ceiling=cycles.samples,
                  cappedPercent=round(100*total('capped')/total('pixels'), 2))
    for name in ('dark', 'bounce'):
        pixels = total(name)
        if pixels:
            result[name+'Samples'] = round(cycles.samples*total(name+'Sum')/pixels, 2)
            result[name+'Percent'] = round(100*pixels/total('pixels'), 2)
    peak = max(receipts, key=lambda f: f['lightCounts'].get('patch', {}).get('score', 0))
    if 'variance' in peak['lightCounts']:
        batches = [f['lightCounts']['variance'] for f in receipts]
        if any('faceTiles' in b['patch'] for b in batches):
            result['faceTiles'] = sum(b['patch'].get('faceTiles', 0) for b in batches)
        result.update(minimum=batches[0]['batchSamples']*2,
                      refinedPercent=round(100*sum(b['refinedPixels'] for b in batches)/total('pixels'), 2),
                      lightVariance=sum(b['lightVariance'] for b in batches)/len(batches),
                      glossyVariance=sum(b['glossyVariance'] for b in batches)/len(batches),
                      regions=peak['lightCounts']['variance']['regions'])
        for key in ('pilotSeconds', 'planSeconds', 'refinementSeconds', 'filterSeconds'):
            result[key] = round(float(np.median([b[key] for b in batches])), 3)
        if 'matchedPixels' in batches[0]:
            if 'reflectionWeight' in batches[0]:
                result['reflectionWeight'] = sum(b['reflectionWeight'] for b in batches)/len(batches)
            eligible = [b for b in batches if b['history']]
            result.update(device=batches[0]['device'], historyFrames=len(eligible),
                          matchedPercent=round(100*sum(b['matchedPixels'] for b in eligible) /
                                               (max(1, len(eligible))*receipts[0]['lightCounts']['pixels']), 2),
                          protectedPercent=round(100*sum(b['protectedPixels'] for b in batches)/total('pixels'), 2),
                          residentFrames=sum(b['resident'] for b in batches),
                          transferBytes=sum(b['transferBytes'] for b in batches),
                          accumulateSeconds=round(float(np.median([b['accumulateSeconds'] for b in batches])), 4))
    if 'patch' in peak['lightCounts']:
        numerator, _, denominator = rate.partition('/')
        offset = peak['sourceIndex'] - first
        result['patch'] = dict(peak['lightCounts']['patch'], frame=offset,
                               seconds=(offset+.5)*int(denominator or 1)/int(numerator))
    return result


def eye_window(scene, size):
    # Measure the deformed optical surfaces at this frame, not a static
    # head box. The same projection is used after a cut or a range restart.
    graph = bpy.context.evaluated_depsgraph_get()
    camera = scene.camera.evaluated_get(graph)
    w, h = size
    project = np.asarray(camera.calc_matrix_camera(graph, x=w, y=h) @ camera.matrix_world.normalized().inverted())
    bounds = []
    for obj in scene.objects:
        if obj.type != 'MESH' or obj.hide_render or not obj.visible_camera:
            continue
        slots = set()
        for i, slot in enumerate(obj.material_slots):
            if not slot.material:
                continue
            name = slot.material.name.split('.')
            if name[0] == 'FrameMark · Optical dome' or (
                    name[0].startswith('FrameMarkSlot_') and name[1:2] == ['OpticalDome']):
                slots.add(i)
        if not slots:
            continue
        current = obj.evaluated_get(graph)
        mesh = current.data
        # Gather only vertices used by optical faces, even on a joined head.
        verts = {v for face in mesh.polygons if face.material_index in slots for v in face.vertices}
        if not verts:
            continue
        xyz = np.array([mesh.vertices[i].co[:] for i in verts])
        transform = project @ np.asarray(current.matrix_world)
        clip = xyz @ transform[:, :3].T + transform[:, 3]
        if np.any(clip[:, 3] < 1e-6):
            return None
        screen = (clip[:, :2] / clip[:, 3:] + 1.) * (.5*w, .5*h)
        lo, hi = screen.min(axis=0), screen.max(axis=0)
        if hi[0] > 0 and hi[1] > 0 and lo[0] < w and lo[1] < h:
            bounds.extend((lo, hi))
    if not bounds:
        return None
    # OIDN needs context outside the final feather. Use raster coordinates
    # (origin bottom left) and quantize to avoid border jitter.
    lo = np.maximum(0, np.floor((np.min(bounds, axis=0)-32)/16)*16)
    hi = np.minimum(size, np.ceil((np.max(bounds, axis=0)+32)/16)*16)
    if np.prod(hi-lo) >= .5*w*h:
        return None
    return tuple(map(int, (*lo, *hi)))


def eye_render(scene, path, size, maximum):
    box = eye_window(scene, size)
    render, cycles = scene.render, scene.cycles
    # Two disjoint sample sets. Never exceed the configured per-pixel cap.
    base = min(32, max(12, maximum//8))
    old = cycles.samples, cycles.use_adaptive_sampling, cycles.seed
    try:
        cycles.use_adaptive_sampling = False
        cycles.samples = base if box else maximum
        bpy.ops.render.render(write_still=False)
        if not box:
            return None
        x0, y0, x1, y1 = box
        w, h = size
        full = path.with_suffix('.full.exr')
        path.replace(full)
        render.use_border = render.use_crop_to_border = True
        render.border_min_x, render.border_max_x = (x0+.125)/w, min(1., (x1+.125)/w)
        render.border_min_y, render.border_max_y = (y0+.125)/h, min(1., (y1+.125)/h)
        cycles.samples = maximum-base
        cycles.seed = old[2] ^ 0x43af
        bpy.ops.render.render(write_still=False)
        crop = path.with_suffix('.eyes.exr')
        path.replace(crop)
        full.replace(path)
        return crop, box, base, maximum
    finally:
        cycles.samples, cycles.use_adaptive_sampling, cycles.seed = old
        render.use_border = render.use_crop_to_border = False
        render.border_min_x = render.border_min_y = 0.
        render.border_max_x = render.border_max_y = 1.


def blend_eyes(state, size):
    path, (x0, y0, x1, y1), base, maximum = state
    stream = io.ImageInput.open(str(path))
    if not stream:
        raise ValueError('眼部采样缺失')
    try:
        fmt = stream.spec()
        w, h = x1-x0, y1-y0
        if (fmt.width, fmt.height) != (w, h):
            raise ValueError(f'眼区尺寸异常 {fmt.width}x{fmt.height} / {w}x{h}')
        channels = [fmt.channelnames.index('Joint.'+c) for c in 'RGB']
        data = stream.read_image(format=io.FLOAT)
        if data is None:
            raise ValueError(stream.geterror())
        detail = data[:, :, channels].transpose(2, 0, 1)
    finally:
        stream.close()
        path.unlink(missing_ok=True)
    # Only replace the joint lighting estimate. Keep full-frame glare,
    # primary emission, fog and reprojection guides on the original raster.
    y, x = np.ogrid[:h, :w]
    # A region touching the frame has no internal seam along that side.
    edge = np.minimum(np.minimum(x if x0 else 24, w-1-x if x1 < size[0] else 24),
                      np.minimum(y if y1 < size[1] else 24, h-1-y if y0 else 24))
    edge = np.broadcast_to(edge, (h, w))
    a = np.clip((edge-8)/16, 0., 1.).astype(np.float32)
    alpha = a*a*(3-2*a)*((maximum-base)/maximum)
    return x0, size[1]-y1, detail, alpha


def prepare_guided(paths, size, history, mist, counts=None, eyes=None):
    if eyes:
        x0, y0, detail, alpha = blend_eyes(eyes, size)
    w, h = size
    frame = np.empty((h, w, 3), np.float32)
    fog = np.empty((h, w, 1), np.float32) if mist else None
    # Use the existing linear reprojection contract. Only the joint lighting
    # estimate moves. The direct emission, glare and sky stay at this frame.
    ray = np.empty((h, w, 14), np.float32) if history else None
    count = 0.
    for rows, data, _ in source_chunks(paths, size, True):
        count += float(data['Samples.V'].sum(dtype=np.float64))
        light = rgb(data, 'Joint')
        if eyes:
            top, bottom = max(rows.start, y0), min(rows.stop, y0+alpha.shape[0])
            if bottom > top:
                region = light[:, top-rows.start:bottom-rows.start, x0:x0+alpha.shape[1]]
                band = slice(top-y0, bottom-y0)
                region += (detail[:, band]-region)*alpha[band]
        if counts is not None:
            measure_light(counts, rows, data['Samples.V'], light, data['Bounce.V'], data['Signal.V'])
        frame[rows] = (light + rgb(data, 'Direct')).transpose(1, 2, 0)
        if history:
            guides = [data['Depth.V'], *(data['Normal.'+c] for c in 'XYZ'),
                      *(data['Vector.'+c] for c in 'XYZW'), *(data['Denoising Albedo.'+c] for c in 'RGB')]
            ray[rows] = np.stack([*guides, *light], 1).transpose(0, 2, 1)
        if mist:
            fog[rows, :, 0] = data['Mist.V']*.68
    if not np.isfinite(frame).all() or (mist and not np.isfinite(fog).all()):
        raise ValueError('场景线性数据异常')
    if eyes:
        count = (eyes[2]*w*h + (eyes[3]-eyes[2])*alpha.size)/eyes[3]
    return ray, frame, fog, count/(w*h)


def reflection_weight(pilot):
    # Both values estimate variance of the same batch mean. A narrow
    # specular edge alone is poor evidence for stronger denoising.
    ratio = pilot['glossyVariance'] / max(1e-12, pilot['lightVariance'])
    t = min(1., max(0., (ratio-.05)/.20))
    return t*t*(3.-2.*t)


def prepare(paths, size, fast=False, counts=None, accumulator=None):
    w, h = size
    power, weight = None, 0.
    guard = scarce = 0.
    ray = np.empty((h, w, 23), np.float32)
    frame = np.empty((h, w, 3), np.float32)
    emit = np.empty_like(frame)
    count = 0.
    for rows, data, _ in source_chunks(paths, size, fast, counts):
        # The sidecar header is available with the first strip. Size the
        # guides once per frame, including when restoring cached passes.
        if power is None and len(paths) == 3:
            if accumulator is not None and accumulator.resolve:
                pilot = counts['variance']
                weight = pilot['reflectionWeight'] = reflection_weight(pilot)
                if accumulator.guard_shadows and weight:
                    # Two short pilots cannot reliably distinguish a bright
                    # noisy sample from a stable reflection boundary.
                    t = min(1., max(0., (pilot['batchSamples']-8)/16))
                    guard = weight*t*t*(3.-2.*t)
                    scarce = weight-guard
                    if guard:
                        from variance import surface_edges
                        edges = surface_edges(paths[0], size)
            power = np.empty((h, w, 4) if weight else (h, w), np.float32)
        # Keep RGB planes contiguous for the component math and reductions.
        # Interleave once, just before the history pass samples whole pixels.
        count += float(data['Debug Sample Count.X'].sum(dtype=np.float64))
        emit[rows] = rgb(data, 'Glow').transpose(1, 2, 0) if 'Glow.R' in data else 0
        raw = rgb(data, 'Combined')
        base = raw - (rgb(data, 'Emit')+rgb(data, 'Env'))
        light = rgb(data, 'Joint')
        joint = light - base
        if counts is not None:
            diffuse = rgb(data, 'DiffInd') * rgb(data, 'DiffCol')
            measure_light(counts, rows, data['Debug Sample Count.X'], light, luma(diffuse), luma(base))
        result = raw.copy()
        # As coverage tends to zero, avoid filtering across transparent edges.
        opacity = np.clip(data['Combined.A']*4, 0, 1)
        lobes = []
        for name, amount in (('Gloss', .98), ('Trans', 1.)):
            illumination = rgb(data, name+'Ind')
            if name == 'Gloss' and 'PilotGlossVariance.Y' in data:
                illumination += rgb(data, 'GlossDir')
                # Use more of the original reflection when the independent
                # pilots agree. Unstable highlights get the full guided fit.
                noise = data['PilotGlossVariance.Y']
                variance = noise * np.clip(data['Combined.A'], 0, 1)
                if weight:
                    power[rows, :, 0] = variance
                    power[rows, :, 2] = luma(rgb(data, 'GlossCol'))
                else:
                    power[rows] = variance
                scale = .004 + .08*np.maximum(luma(light), 0)
                amount = 1 - (.035*(1-guard))*scale**2/(noise + scale**2)
            noisy = illumination * rgb(data, name+'Col')
            base -= noisy
            clean = rgb(data, name)
            adjustment = (clean-noisy) * (amount*opacity)
            result += adjustment
            lobes.extend(noisy + adjustment)
        if counts is not None:
            base -= diffuse
            bounce = diffuse + (rgb(data, 'Diff')-diffuse)*opacity
            result += bounce-diffuse
        adjustment = (rgb(data, 'Base')-base) * ((.995+.005*guard)*opacity)
        if counts is not None:
            # Restore this lobe once after fitting the residual. The history
            # buffer still represents the entire diffuse path.
            base += bounce
        # At partially covered boundaries or where the individual fits
        # disagree, the jointly guided estimate preserves the silhouette.
        separated = result + adjustment - raw
        error = np.abs(separated-joint).max(0)
        energy = np.maximum(raw+joint, 0).mean(0)
        confidence = .65 / (1+(error/(.001+.13*energy))**2)
        if weight:
            level = np.maximum(luma(light), 0)
            glossy_share = luma(lobes[:3]) / (.005+level)
        if guard:
            # Prefer separate light estimates on bright reflective
            # surfaces. Retain the joint fit near silhouettes, coherent
            # texture, indirect diffuse illumination and deep shadows.
            specular = np.clip((glossy_share-.25)*1.6, 0, 1)
            indirect = np.clip(luma(bounce)/(.005+level), 0, 1)
            lit = np.clip(7*level-.25, 0, 1)
            support = (1-edges[rows])*(1-data['PilotDetail.Y'])
            confidence += (1-confidence)*specular*support*lit*(1-indirect)*guard*opacity
        correction = (joint*opacity-separated)*(1-confidence)
        if accumulator is not None:
            # Restrict flux across verified fine texture without injecting
            # a noisy Combined residual into the denoised estimate.
            texture = data['PilotDetail.Y']*opacity
            if weight:
                # Use the denoised lobe, not raw highlights, to decide
                # whether reflection dominates the visible surface.
                power[rows, :, 0] *= (1-texture)**2
                power[rows, :, 1] = glossy_share
                power[rows, :, 3] = (1-texture)*opacity
            else:
                power[rows] *= (1-texture)**2
        frame[rows] = (raw + separated + correction).transpose(1, 2, 0)
        volume = rgb(data, 'VolumeDir') + rgb(data, 'VolumeInd')
        residual = base + adjustment + correction - volume
        guides = [data['Depth.Z'], *(data['Normal.'+c] for c in 'XYZ'),
                  *(data['Vector.'+c] for c in 'XYZW'), *(data['Denoising Albedo.'+c] for c in 'RGB')]
        ray[rows] = np.stack([*guides, *residual, *lobes, *volume], 1).transpose(0, 2, 1)
    if accumulator is not None:
        accumulator.stabilize(frame, ray, power, weight, guard, scarce)
    elif power is not None:
        import variance
        variance.stabilize_gloss(frame, ray, power)
    if not np.isfinite(frame).all():
        raise ValueError('场景线性数据异常')
    return ray, frame, emit, count/(w*h)


def master_layers(blocks, results):
    for rows, values, src in blocks:
        main, aux = {}, {}
        for key, plane in values.items():
            name, component = key.rsplit('.', 1)
            if name in ('Base', 'Gloss', 'Trans', 'Diff', 'Joint', 'Glow'):
                if component != 'A':
                    aux['Filtered.'+key] = plane
            elif name in ('Combined', 'DiffDir', 'DiffInd', 'GlossDir', 'GlossInd', 'TransDir', 'TransInd', 'Emit', 'Env'):
                main['ViewLayer.'+key] = plane
            else:
                aux['ViewLayer.'+key] = plane
        for i, c in enumerate('RGB'):
            main['ViewLayer.Volume.'+c] = values['VolumeDir.'+c] + values['VolumeInd.'+c]
            for name, image in results.items():
                main[name+'.Combined.'+c] = image[rows, :, i]
        main['Composite.Combined.A'] = values['Combined.A']
        if len(main) != 41:
            raise ValueError('母版通道数量不匹配')
        yield rows, (main, aux), src


def object_ids(metadata, mapping):
    """Map Cryptomatte bit patterns to stage nodes, ignoring ambiguous IDs."""
    if isinstance(metadata, dict):
        attrs = {key: value for key, (_, value) in metadata.items()}
    else:
        attrs = {a.name.encode(): str(a.value).encode() for a in metadata.extra_attribs
                 if a.name.startswith('cryptomatte/')}
    for key, value in attrs.items():
        if key.endswith(b'/name') and value == b'ViewLayer.CryptoObject':
            try:
                names = json.loads(attrs[key[:-4]+b'manifest'])
                ids = {}
                for node, item in mapping.items():
                    for name in item['objects']:
                        if name not in names:
                            continue
                        code = int(names[name], 16)
                        if ((code >> 23) & 255) in (0, 255):
                            code ^= 1 << 23
                        if ids.setdefault(code, node) != node:
                            ids[code] = None
                return ids
            except (KeyError, TypeError, ValueError):
                return {}
    return {}


def measure_sampling(blocks, mapping, maximum, info):
    # Attribute a pixel once, to its highest coverage object. This measures
    # samples on visible regions, not the cost of paths through each material.
    ids = None
    total = capped = 0
    groups = {}
    for rows, data, metadata in blocks:
        if ids is None:
            ids = object_ids(metadata, mapping)
        if ids and 'CryptoObject00.r' in data and 'CryptoObject00.g' in data:
            samples = np.rint(data['Debug Sample Count.X'].ravel()*maximum)
            at_limit = samples >= maximum
            total += int(samples.sum(dtype=np.float64))
            capped += int(at_limit.sum())
            labels = np.where(data['CryptoObject00.g'] > 0, data['CryptoObject00.r'].view(np.uint32), 0)
            codes, inverse, pixels = np.unique(labels, return_inverse=True, return_counts=True)
            sums = np.bincount(inverse.ravel(), weights=samples)
            hits = np.bincount(inverse.ravel(), weights=at_limit)
            for code, count, used, limited in zip(codes, pixels, sums, hits):
                node = ids.get(int(code))
                if node is not None:
                    entry = groups.setdefault(node, dict(id=node, pixels=0, samples=0, capped=0))
                    entry['pixels'] += int(count)
                    entry['samples'] += int(used)
                    entry['capped'] += int(limited)
        yield rows, data, metadata
    if total and groups:
        # Keep the denominator global even when only the largest regions are retained.
        info['sampleUsage'] = dict(samples=total, capped=capped, maximum=maximum,
                                   objects=sorted(groups.values(), key=lambda o: -o['samples'])[:8])


def write_oiio(temp, size, fingerprint, frame, blocks):
    streams, keys = [], []
    w, h = size
    try:
        for rows, layers, src in blocks:
            for j, planes in enumerate(layers):
                if rows.start == 0:
                    fmt = io.ImageSpec(w, h, len(planes), io.FLOAT)
                    keys.append(tuple(planes))
                    fmt.channelnames = keys[j]
                    fmt.attribute('compression', 'zip')
                    fmt.attribute('oiio:ColorSpace', 'Linear Rec.709')
                    fmt.attribute('FrameMark:fingerprint', fingerprint)
                    fmt.attribute('FrameMark:frame', frame+1)
                    if j:
                        for attr in src.extra_attribs:
                            if 'cryptomatte/' in attr.name:
                                fmt.attribute(attr.name, attr.value)
                    out = io.ImageOutput.create(str(temp[j]))
                    if not out or not out.open(str(temp[j]), fmt):
                        raise ValueError(io.geterror() if not out else out.geterror())
                    streams.append(out)
                # Keep strided channel copies cache-local rather than visiting
                # the full 41/62-channel block once for each output channel.
                pixels = np.empty((rows.stop-rows.start, w, len(keys[j])), np.float32)
                step = max(1, (1024*1024)//(4*w*len(keys[j])))
                for y in range(0, len(pixels), step):
                    region = slice(y, y+step)
                    for channel, key in enumerate(keys[j]):
                        pixels[region, :, channel] = planes[key][region]
                if not streams[j].write_scanlines(rows.start, rows.stop, 0, pixels):
                    raise ValueError(streams[j].geterror())
    finally:
        for out in streams:
            out.close()


def store(paths, targets, results, spec, frame, info, pack=None, mapping=None):
    size = spec['resolution']
    d = spec['delivery']
    temp = [p.with_suffix('.partial.exr') for p in targets]
    start = time.monotonic()
    inputs = paths[:2]
    sources = exr_blocks.layouts(inputs, size) if d.get('archiveVersion') in (2, 3) else None
    blocks = exr_blocks.chunks(inputs, size, sources, exr_blocks.ZIP_ROWS) if sources else chunks(*inputs)
    if len(paths) == 3:
        import variance
        blocks = variance.blocks(blocks, paths[2], None)
    if d.get('archiveVersion') == 3 and mapping:
        blocks = measure_sampling(blocks, mapping, spec['samples'], info)
    layers = master_layers(blocks, results)
    if sources:
        info['zipBackend'] = 'OpenEXR Core' if pack else 'zlib'
        info['zipWorkers'] = exr_blocks.write_pair(temp, size, d['fingerprint'], frame, layers, pack)
    else:
        write_oiio(temp, size, d['fingerprint'], frame, layers)
    written = time.monotonic()
    info['archiveWriteSeconds'] = round(written-start, 3)
    for j, path in enumerate(temp):
        check_exr(path, size, ['geometry', 'motion'] if j else ['light'], auxiliary=bool(j))

    def verify(path):
        return dict(bytes=path.stat().st_size, sha256=digest(path))

    if pack and sources:
        # Both streams are closed. Keep the pair unpublished until both
        # independent full-file digests have completed.
        with ThreadPoolExecutor(max_workers=2) as pool:
            proof = list(pool.map(verify, temp))
    else:
        proof = [verify(path) for path in temp]
    for src, dest in zip(temp, targets):
        os.replace(src, dest)
    info['archiveCheckSeconds'] = round(time.monotonic()-written, 3)
    return proof


def review(scene, image, pixels, path):
    # Save the floating point composition through Blender's selected OCIO
    # view exactly once. Both encoders use this 16-bit intermediate.
    rgba = np.ones((*pixels.shape[:2], 4), np.float32)
    rgba[:, :, :3] = pixels[::-1]
    image.pixels.foreach_set(rgba.ravel())
    fmt = scene.render.image_settings
    fmt.file_format, fmt.color_mode, fmt.color_depth = 'PNG', 'RGB', '16'
    pending = path.with_suffix('.pending.png')
    image.save_render(str(pending), scene=scene)
    os.replace(pending, path)
    fmt.file_format, fmt.color_mode, fmt.color_depth = 'OPEN_EXR_MULTILAYER', 'RGBA', '32'
    fmt.exr_codec = 'NONE'


def open_linear(size, guided=False):
    started = time.monotonic()
    try:
        from reconstruct_gpu import LinearOpenCL
        gpu = LinearOpenCL(size, guided)
    except (ImportError, AttributeError, OSError) as error:
        print('FM_LINEAR', error, flush=True)
        gpu = None
    return gpu, round(time.monotonic()-started, 3)


def deliver(root, scene, spec, mapping):
    d = spec['delivery']
    refine = d.get('sampling') in ('variance', 'varianceGpu')
    indirect = d.get('sampling') == 'indirect' or refine
    guided = d.get('filmFilter') == 'guided'
    dest = root / 'exr'
    dest.mkdir(exist_ok=True)
    still = d.get('still')
    first, limit = (0, 1) if still else d.get('outputRange', [0, spec['end']+1])
    keep, stop = d.get('masterRange', [first, limit]) if d['master'] else (0, 0)
    requested = [keep+i for i in d['only']] if d.get('only') else range(first, limit)
    revision = [d['fingerprint'], bpy.app.version_string, spec['device']]
    size = spec['resolution']
    image = bpy.data.images.new('FrameMark HDR', *size, alpha=False, float_buffer=True)
    accumulator = None
    primed = 0
    if d.get('sampling') == 'varianceGpu':
        from sampling_gpu import Accumulator
        accumulator = Accumulator(size, d['requiredGpu'], d.get('reflectionRevision') or 1)
    paths = {}
    cache = {}
    receipts = []
    completed = []
    use_history = d.get('temporalMode') == 'linear'
    linear_revision = d.get('linearRevision', 2)
    enable_gpu = use_history and linear_revision == 2 and d.get('linearGpu') and spec['device'] == 'OPTIX'
    startup = gpu = None
    setup_seconds = None
    cameras = spec['cameras']
    peak = 0
    frame_updates = []
    archive_passes = True
    fast = d.get('archiveVersion') in (2, 3)
    pack = exr_blocks.core_zip(bpy.app.binary_path) if d['master'] and d.get('archiveVersion') == 3 else None
    pass_cache = None
    restored = {}
    traced = 0
    # The base pass alone cannot reproduce the separately traced eye region.
    if d.get('pathRevision') and d.get('sampling') != 'eyes':
        from pass_cache import PassCache, domain
        rigs = {n['asset']: digest(root / n['asset']) for n in spec['shot']['nodes']
                if (n.get('asset') or '').startswith('rig-')}
        build = [bpy.app.version_string, bpy.app.build_hash.hex(), spec['device'], rigs]
        pass_cache = PassCache(root.parent / 'cache' / 'paths-v1', domain(spec, build), digest)
    # Only count waits on the submission thread. Background work overlapped
    # with Cycles does not add its full duration to the output interval.
    waits = {'composition': 0., 'archive': 0.}

    def collect(job, stage):
        start = time.monotonic()
        value = job.result()
        waits[stage] += time.monotonic()-start
        return value

    def pair(i):
        return [dest / ('%s-%06d.exr' % (key, i-keep+1)) for key in ('frame', 'aux')]

    def read_passes(i, full, inputs, render_seconds, eyes):
        started = time.monotonic()
        counts = dict(pixels=0, capped=0, dark=0, darkSum=0., bounce=0, bounceSum=0.) if indirect else None
        data = (prepare_guided(inputs, size, use_history, 'mist' in spec, counts, eyes) if guided
                else prepare(inputs, size, fast, counts, accumulator))
        if pass_cache and i not in restored:
            pass_cache.save(i, full, inputs)
        return (*data, render_seconds, time.monotonic()-started, counts)

    def render(i, current):
        nonlocal peak, archive_passes, traced, primed
        if i in cache:
            return
        reserve = size[0]*size[1]*(320 if guided else 850) + 256*1024**2
        if refine:
            reserve += size[0]*size[1]*384
        if shutil.disk_usage(root).free < reserve:
            if pass_cache:
                pass_cache.trim()
            if shutil.disk_usage(root).free < reserve:
                raise OSError('渲染盘空间不足，有效帧已保留')
        start = time.monotonic()
        # A frame can enter the cache as a future guide before we deliver it.
        # Use its absolute index, never the frame currently being composed.
        retain = keep <= i < stop
        if d.get('prunePasses') and retain != archive_passes:
            layer = scene.view_layers[0]
            layer.use_pass_diffuse_direct = retain
            layer.use_pass_diffuse_indirect = layer.use_pass_diffuse_color = retain or indirect
            layer.use_pass_glossy_direct = retain or refine
            layer.use_pass_transmission_direct = retain
            if 'matte' in d['passes']:
                layer.use_pass_cryptomatte_object = layer.use_pass_cryptomatte_material = retain
            archive_passes = retain
        frame = spec.get('stillFrame', 0) if still else i
        scene.frame_set(frame+1)
        frame_updates.append(time.monotonic()-start)
        paths[i] = [root/('lobe-%04d.exr' % (frame+1))]
        if not guided:
            paths[i].insert(0, root/('raw-%06d.exr' % i))
        if refine:
            paths[i].append(root/('variance-%06d.npz' % i))
        # Interrupted jobs may still have hard links to immutable passes.
        # Always unlink before rendering, including after a partial restore.
        for path in paths[i]:
            path.unlink(missing_ok=True)
        eyes = None
        if pass_cache and pass_cache.restore(i, archive_passes, paths[i]):
            if accumulator is not None:
                accumulator.restore(i, paths[i][2])
            restored[i] = time.monotonic()-start
        else:
            if not guided:
                scene.render.filepath = str(paths[i][0])
            if refine:
                import variance
                if accumulator is not None:
                    adjacent = not still and i > 0 and cameras[i-1] == cameras[i]
                    if adjacent and accumulator.index != i-1:
                        # A cropped range, resumed receipt or non-contiguous
                        # repair needs exactly one preceding pilot pair. The
                        # guide never contains estimates inherited from i-2.
                        accumulator.begin(i-1, False)
                        scene.frame_set(i)
                        try:
                            variance.render(scene, (root/'prime.exr', None, None), size, accumulator, prime=True)
                        finally:
                            scene.frame_set(frame+1)
                        primed += 1
                    accumulator.begin(i, adjacent)
                faces = spec['faceRegions'][frame] if spec.get('faceRegions') else ()
                variance.render(scene, paths[i], size, accumulator, faces=faces)
            elif guided and d.get('sampling') == 'eyes':
                eyes = eye_render(scene, paths[i][0], size, spec['samples'])
            else:
                bpy.ops.render.render(write_still=not guided)
            traced += 1
        if i not in restored and spec['device'] == 'OPTIX' and (not peak or i % 12 == 0):
            try:
                used = subprocess.check_output(['nvidia-smi', '--query-gpu=memory.used', '--format=csv,noheader,nounits'],
                                               timeout=3).splitlines()
                peak = max(peak, int(used[0]))
            except (OSError, ValueError, subprocess.SubprocessError):
                pass
        cost = 0. if i in restored else time.monotonic()-start
        # Blender is done with these files. Collect the previous composite
        # before allocating another set of guides (three frames maximum).
        finish()
        release(current-1)
        cache[i] = processor.submit(read_passes, i, archive_passes, paths[i], cost, eyes)

    def release(before):
        for i in list(cache):
            if i < before:
                del cache[i]
                for path in paths.pop(i):
                    path.unlink(missing_ok=True)

    # Only the main thread touches Blender. At most one composition and
    # one archive can overlap the next Cycles render.
    active = pending = None
    last_commit = None

    def announce(info):
        aux = info.get('aux')
        if aux:
            # The archive fingerprint and creation time live at the front of
            # the file. The receiver can reuse the rest only on a full SHA match.
            prefixes = []
            if fast and not d.get('only') and not still:
                for path in pair(info['sourceIndex']):
                    with path.open('rb') as stream:
                        prefixes.append(base64.b64encode(stream.read(256)).decode('ascii'))
            print('FM_PAIR', info['index'], info['bytes'], info['sha256'], aux['bytes'], aux['sha256'],
                  *prefixes, flush=True)

    def commit(info, proof, inputs, targets, results):
        nonlocal last_commit
        started = time.monotonic()
        if targets:
            primary, auxiliary = store(inputs, targets, results, spec, info['sourceIndex'], info, pack, mapping)
            info.update(**primary, aux=auxiliary)
        now = time.monotonic()
        info['archiveSeconds'] = round(now-started, 3)
        info['seconds'] = round(info['seconds']+now-started, 3)
        if last_commit is not None:
            info['intervalSeconds'] = round(now-last_commit, 3)
        last_commit = now
        write_json(proof, info)
        announce(info)
        return info

    def record(info, cached):
        receipts.append(info)
        if cached:
            announce(info)
        else:
            completed.append(info)
        print('FM_FRAME', len(receipts), len(requested), 'cached' if cached else 'rendered',
              info['historyFraction'], info['meanSamples'], info['futureFraction'], '-', 0, flush=True)

    def drain():
        nonlocal pending
        if pending is not None:
            record(collect(pending, 'archive'), False)
            pending = None

    def compose(i, near, retain, inputs):
        nonlocal startup, gpu, setup_seconds
        ray, spatial, optical, samples, trace, prepare_seconds, counts = inputs[i].result()
        start = time.monotonic()
        info = {'lightCounts': counts} if counts is not None else {}
        combined, fractions = spatial, [0., 0.]
        if use_history and any(k is not None for k in near):
            neighbours = [inputs[k].result()[0] if k is not None else None for k in near]
            if startup is not None:
                gpu, setup_seconds = startup.result()
                startup = None
            before = time.monotonic()
            history = None
            if gpu is not None:
                try:
                    history = gpu((ray, spatial), neighbours)
                except OSError as error:
                    print('FM_LINEAR', error, flush=True)
                    gpu = None
            # Unsupported windows or driver failures use the reference math
            # on this same render node. Never drop a neighbour or skip a pass.
            info['linearBackend'] = 'OPENCL' if history is not None else 'CPU'
            combined, fractions = history or linear.reconstruct((ray, spatial), neighbours, linear_revision)
            if not np.isfinite(combined).all():
                raise ValueError('线性时域重建数据异常')
            info['linearSeconds'] = round(time.monotonic()-before, 3)
        final = combined if guided else combined + optical
        if guided and optical is not None:
            final = combined + (np.asarray(spec['mist'], dtype=np.float32) - combined)*optical
        elif 'mist' in spec:
            final = final.copy()
            for rows, block, _ in source_chunks(paths[i], size, fast):
                mist = block['Mist.Z'][:, :, None]*.68
                final[rows] += (np.asarray(spec['mist']) - final[rows])*mist
        info.update(index=i-keep if retain else i-first, sourceIndex=i, revision=revision,
                    camera=cameras[i], meanSamples=round(samples*spec['samples'], 2),
                    historyFraction=fractions[0], futureFraction=fractions[1])
        if i in restored:
            info['passRestoreSeconds'] = round(restored[i], 3)
        elapsed = time.monotonic()-start
        info.update(renderSeconds=round(trace, 3), prepareSeconds=round(prepare_seconds, 3),
                    compositeSeconds=round(elapsed, 3), seconds=trace+restored.get(i, 0)+prepare_seconds+elapsed,
                    intermediateBytes=sum(p.stat().st_size for p in paths[i]))
        return info, dict(Spatial=spatial, Temporal=combined, Composite=final)

    def finish():
        nonlocal active, pending
        if active is None:
            return
        job, png, proof, retain = active
        info, layers = collect(job, 'composition')
        active = None
        i = info['sourceIndex']
        start = time.monotonic()
        # Only stills travel over the network as 16-bit PNGs. Losslessly
        # compress them, leaving the local video intermediate unchanged.
        if still and d.get('requiredGpu'):
            scene.render.image_settings.compression = 55
        review(scene, image, layers['Composite'], png)
        info.update(png=digest(png), pngBytes=png.stat().st_size)
        elapsed = time.monotonic()-start
        info.update(reviewSeconds=round(elapsed, 3), seconds=round(info['seconds']+elapsed, 3))
        drain()
        if retain:
            pending = writer.submit(commit, info, proof, paths[i], pair(i), layers)
        else:
            record(commit(info, proof, None, None, None), False)

    def cached_frame(i, png, proof, retain):
        valid = False
        if proof.is_file():
            try:
                info = json.loads(proof.read_text('utf8'))
                valid = (info['revision'] == revision and info['sourceIndex'] == i and digest(png) == info['png']
                         and (not retain or (digest(pair(i)[0]) == info['sha256']
                                             and digest(pair(i)[1]) == info['aux']['sha256'])))
            except (OSError, KeyError, ValueError):
                pass
        return info if valid else None

    with ThreadPoolExecutor(max_workers=1) as writer, ThreadPoolExecutor(max_workers=1) as processor:
        previous = None
        for i in requested:
            retain = keep <= i < stop
            png = root / ('frame-%06d.png' % (i-first+1))
            proof = root / ('receipt-%06d.json' % i)
            cached = cached_frame(i, png, proof, retain)
            # The adjacent frame stays in the motion cache. At gaps, cuts in
            # the repair list or a cache hit, drain before deleting raw files.
            if cached or previous != i-1:
                finish()
                drain()
                release(i-1)
                last_commit = None
            if cached:
                record(cached, True)
            else:
                near = [k if use_history and 0 <= k < len(cameras) and cameras[k] == cameras[i] else None
                        for k in (i-1, i+1)]
                # The archive thread is idle until the first composite. Hide
                # cold OpenCL compilation behind Cycles and pass preparation.
                if enable_gpu and any(k is not None for k in near):
                    startup = writer.submit(open_linear, size, guided)
                    enable_gpu = False
                for k in (near[0], i, near[1]):
                    if k is not None:
                        render(k, i)
                finish()
                release(i-1)
                active = (processor.submit(compose, i, near, retain, cache.copy()), png, proof, retain)
            previous = i
        finish()
        drain()
    release(len(cameras)+1)
    times = np.array([f['seconds'] for f in completed] or [0.])
    stats = dict(firstSeconds=float(times[0]), stableSeconds=float(np.median(times[1:] if len(times)>1 else times)),
                 p95Seconds=round(float(np.percentile(times, 95)), 3), gpuObservedMiB=peak,
                 scratchBytes=sum(f['intermediateBytes'] for f in receipts),
                 outputBytes=sum(f.get('bytes', 0)+f.get('aux', {}).get('bytes', 0)+f['pngBytes'] for f in receipts))
    intervals = [f['intervalSeconds'] for f in completed if 'intervalSeconds' in f]
    if indirect and receipts:
        stats['lightSamplingStats'] = sampling_summary(receipts, scene.cycles, first, d['rate'])
        if accumulator is not None:
            stats.update(accumulatorSetupSeconds=accumulator.setup, varianceGuideFrames=primed)
    if pass_cache:
        stats.update(tracedFrames=traced, restoredFrames=len(restored), invalidPasses=pass_cache.invalid,
                     passRestoreSeconds=round(sum(restored.values()), 3))
    if any(f.get('zipWorkers') for f in completed):
        stats['zipWorkers'] = max(f.get('zipWorkers', 0) for f in completed)
        stats['zipBackend'] = 'OpenEXR Core' if pack else 'zlib'
    if setup_seconds is not None:
        stats['linearSetupSeconds'] = setup_seconds
    if any('linearBackend' in f for f in completed):
        stats['linearGpuFrames'] = sum(f.get('linearBackend') == 'OPENCL' for f in completed)
        stats['linearCpuFrames'] = sum(f.get('linearBackend') == 'CPU' for f in completed)
    for key in ('renderSeconds', 'prepareSeconds', 'linearSeconds', 'compositeSeconds', 'reviewSeconds', 'archiveSeconds',
                'archiveWriteSeconds', 'archiveCheckSeconds'):
        values = [f[key] for f in completed if key in f and (key != 'archiveSeconds' or 'aux' in f)
                  and (key != 'renderSeconds' or 'passRestoreSeconds' not in f)]
        if values:
            stats[key] = round(float(np.median(values)), 3)
    if intervals:
        stats['medianIntervalSeconds'] = round(float(np.median(intervals)), 3)
        stats['p95IntervalSeconds'] = round(float(np.percentile(intervals, 95)), 3)
    if frame_updates:
        stats['frameUpdateSeconds'] = round(float(np.median(frame_updates)), 3)
        stats['waitSeconds'] = {k: round(v, 3) for k, v in waits.items()}
    print('FM_STATS', json.dumps(stats), flush=True)
    if d['master']:
        items = [f for f in receipts if keep <= f['sourceIndex'] < stop]
        main, aux = pair(items[0]['sourceIndex'])
        write_json(dest/'manifest.json', dict(frames=items, channels=check_exr(main, size, ['light']),
                   auxiliary=check_exr(aux, size, ['geometry', 'motion'], auxiliary=True), objects=mapping,
                   blender=bpy.app.version_string, device=spec['device'], color='Linear Rec.709', stats=stats,
                   view=scene.view_settings.view_transform, look=scene.view_settings.look,
                   exposure=scene.view_settings.exposure, resolution=size, delivery=d))
