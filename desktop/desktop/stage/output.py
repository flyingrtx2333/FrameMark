"""Per-frame delivery. A receipt is committed only after both files are closed."""
import hashlib
import json
import os
import shutil
import struct
import time
import bpy


def windows_sha256(file):
    # Blender's bundled hashlib can dominate EXR verification on Windows.
    # Stream through the OS SHA-256 provider without mapping the entire file.
    import ctypes as ct

    cng = ct.WinDLL('bcrypt.dll', winmode=0x800)

    def check(status):
        if status != 0:
            raise OSError('BCrypt status %d' % status)

    algorithm = ct.c_void_p()
    handle = ct.c_void_p()
    check(cng.BCryptOpenAlgorithmProvider(ct.byref(algorithm), 'SHA256', None, 0))
    try:
        check(cng.BCryptCreateHash(algorithm, ct.byref(handle), None, 0, None, 0, 0))
        try:
            buffer = bytearray(1024*1024)
            pointer = (ct.c_ubyte * len(buffer)).from_buffer(buffer)
            with file.open('rb') as stream:
                while length := stream.readinto(buffer):
                    check(cng.BCryptHashData(handle, pointer, length, 0))
            digest = ct.create_string_buffer(32)
            check(cng.BCryptFinishHash(handle, digest, len(digest), 0))
            return digest.raw.hex()
        finally:
            cng.BCryptDestroyHash(handle)
    finally:
        cng.BCryptCloseAlgorithmProvider(algorithm, 0)


def digest(file):
    if os.name == 'nt':
        try:
            return windows_sha256(file)
        except OSError:
            # Provider unavailable. Always compute and verify the full digest.
            pass
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def write_json(path, value):
    temp = path.with_suffix('.part')
    temp.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
    os.replace(temp, path)


def configure(scene, settings):
    rate = settings['rate'].split('/')
    scene.render.fps = 24 if len(rate) == 2 else int(rate[0])
    scene.render.fps_base = 1.001 if len(rate) == 2 else 1
    scene.view_settings.look = 'None'
    scene.view_settings.view_transform = settings['view']
    if settings['view'] == 'AgX':
        scene.view_settings.look = 'AgX - Medium High Contrast'
    temporal = settings.get('temporal')
    if not settings['master'] and not temporal:
        return
    passes = set(settings['passes'])
    if temporal:
        passes.update(('geometry', 'motion'))
    fmt = scene.render.image_settings
    fmt.file_format = 'OPEN_EXR_MULTILAYER'
    fmt.color_depth = '32'
    fmt.color_mode = 'RGBA'
    fmt.exr_codec = 'ZIP' if settings['master'] else 'NONE'
    layer = scene.view_layers[0]
    layer.use_pass_z = layer.use_pass_normal = 'geometry' in passes
    layer.use_pass_vector = 'motion' in passes
    layer.use_pass_cryptomatte_object = layer.use_pass_cryptomatte_material = 'matte' in passes
    layer.pass_cryptomatte_depth = 4
    if settings.get('sampling') == 'neural':
        layer.use_pass_diffuse_color = True
    if 'light' in passes:
        layer.use_pass_diffuse_direct = layer.use_pass_diffuse_indirect = layer.use_pass_diffuse_color = True
        layer.use_pass_glossy_direct = layer.use_pass_glossy_indirect = layer.use_pass_glossy_color = True
        layer.use_pass_emit = True


def identities(nodes, shot):
    # Bind the renderable parts before attaching scene parents. Labels are
    # independent of display names, including repeated instances of a model.
    result = {}
    roots = {o: key for key, (o, _) in nodes.items()}
    groups = {k: [] for k in roots.values()}
    for o in bpy.data.objects:
        top = o
        while top.parent:
            top = top.parent
        key = roots.get(top)
        if key is None:
            continue
        if o.type in ('MESH', 'CURVE', 'VOLUME'):
            groups[key].append(o)
        if o.instance_collection:
            groups[key].extend(m for m in o.instance_collection.all_objects if m.type == 'MESH')
    for n in shot['nodes']:
        parts = dict.fromkeys(groups[n['id']])
        if not parts:
            continue
        tag = 'FM_' + hashlib.sha256(n['id'].encode()).hexdigest()[:24]
        materials = {}
        names = []
        for i, part in enumerate(parts):
            part.name = tag + '_o' + str(i)
            names.append(part.name)
            for slot in part.material_slots:
                mat = slot.material
                if mat and mat not in materials:
                    mat.name = tag + '_m' + str(len(materials))
                    materials[mat] = mat.name
        result[n['id']] = dict(name=n['name'], objects=names, materials=list(materials.values()))
    return result


def check_exr(path, resolution, passes, film_filter='default', auxiliary=False):
    # Check layer layout, data window and the ZIP scanline offset table before
    # accepting an output. No EXR pixel buffers are copied into the job JSON.
    keys = {'ViewLayer.Depth.Z'} if auxiliary else {'ViewLayer.Combined.R'}
    if film_filter == 'detail':
        keys.update(('Composite.Combined.R', 'ViewLayer.Emit.R', 'ViewLayer.Env.R'))
    if 'geometry' in passes:
        keys.update(('ViewLayer.Depth.Z', 'ViewLayer.Normal.X'))
    if 'motion' in passes:
        keys.add('ViewLayer.Vector.X')
    if 'light' in passes:
        keys.update(('ViewLayer.GlossDir.R', 'ViewLayer.DiffInd.R', 'ViewLayer.Emit.R'))
    if 'matte' in passes:
        keys.update(('ViewLayer.CryptoObject00.r', 'ViewLayer.CryptoMaterial00.r'))
    with path.open('rb') as stream:
        def word():
            value = bytearray()
            while len(value) < 256:
                ch = stream.read(1)
                if ch == b'\0':
                    return value.decode()
                if not ch:
                    break
                value.extend(ch)
            raise ValueError('EXR attribute')
        if stream.read(4) != b'\x76\x2f\x31\x01':
            raise ValueError('EXR signature')
        stream.read(4)
        attrs = {}
        while key := word():
            word()
            length, = struct.unpack('<I', stream.read(4))
            attrs[key] = stream.read(length)
        w, h = resolution
        if struct.unpack('<4i', attrs['dataWindow']) != (0, 0, w - 1, h - 1):
            raise ValueError('EXR resolution')
        data = attrs['channels']
        names = []
        while data[0]:
            name, _, rest = data.partition(b'\0')
            names.append(name.decode())
            data = rest[16:]
        if not keys.issubset(names):
            raise ValueError('Missing EXR channels: ' + str(keys.difference(names)))
        if attrs['compression'] != b'\x03':
            raise ValueError('Expected ZIP')
        size = path.stat().st_size
        for _ in range((h + 15) // 16):
            offset, = struct.unpack('<Q', stream.read(8))
            if not offset or offset + 8 > size:
                raise ValueError('Incomplete EXR')
        return names


def measured_samples(path, channels, maximum):
    # Cycles' sample-count pass is normalized to the user-selected ceiling.
    import OpenImageIO as oiio
    index = channels.index('ViewLayer.Debug Sample Count.X')
    image = oiio.ImageInput.open(str(path))
    if not image:
        raise ValueError('无法读取采样通道')
    try:
        counts = image.read_image(0, 0, index, index+1, oiio.FLOAT)
        if counts is None:
            raise ValueError('采样通道不完整')
        return round(float(counts.mean())*maximum, 2)
    finally:
        image.close()


def hold_tracks(scene, spec, source_animation, cloth):
    """Only reuse plain review frames whose complete baked state matches."""
    settings = spec['delivery']
    feedback = settings.get('temporal') and settings.get('sampling') != 'neural'
    if (source_animation or cloth or settings['master'] or feedback
            or settings.get('still') or scene.cycles.use_animated_seed):
        return None
    tracks = [poses for poses in spec['motion'].values() if len(poses) > 1]
    # A shutter samples adjacent poses, including those outside a hold.
    if scene.render.use_motion_blur and (tracks or len(set(spec['cameras'])) > 1):
        return None
    return tracks


def copy_frame(source, dest):
    temp = dest.with_suffix('.part')
    temp.unlink(missing_ok=True)
    try:
        os.link(source, temp)
    except OSError:
        shutil.copyfile(source, temp)
    os.replace(temp, dest)


def deliver(root, scene, spec, mapping, source_animation, library=None, deferred=None):
    settings = spec['delivery']
    master = settings['master']
    dest = root / 'exr'
    dest.mkdir(exist_ok=True)
    receipts = root / 'verified'
    receipts.mkdir(exist_ok=True)
    revision = settings['fingerprint'] + '/' + bpy.app.version_string + '/' + spec['device']
    still_frame = spec.get('stillFrame', spec['end'] if spec['preroll'] else None)
    lead = spec.get('clothLead', 0)
    total = 1 if still_frame is not None else spec['end'] + 1 - lead
    selected = set(settings.get('only') or range(total))
    cloth = any(s.get('simulate') for n in spec['shot']['nodes'] for s in n.get('finishes') or [])
    tracks = hold_tracks(scene, spec, source_animation, cloth)
    temporal = None
    neural = settings.get('sampling') == 'neural'
    if neural and not settings.get('only'):
        from neural import NeuralReconstruction
        temporal = NeuralReconstruction(spec['resolution'], spec['samples'], library)
    elif settings.get('temporal') and not settings.get('only'):
        from reconstruction import Reconstruction
        temporal = Reconstruction(spec['resolution'])
    frames = []
    measured = []
    fmt = scene.render.image_settings
    channels = None
    pending = None
    # A neural job may have one raw frame waiting for the next neighbour.
    # Keep the last committed guide until the waiting frame has a receipt.
    slots = 3 if neural else 2

    def guide(index):
        if master:
            return dest / ('frame-%06d.exr' % (index+1))
        return root / ('guide-%d.exr' % (index % slots))

    def trusted(item):
        path = guide(item['index'])
        if temporal.path == path or (path.is_file() and digest(path) == item.get('sha256' if master else 'guide')):
            return path
        return None

    def report(item, mode):
        frames.append(item)
        if mode == 'rendered' and 'seconds' in item:
            measured.append(item['seconds'])
        print('FM_FRAME', len(frames), len(selected), mode, item.get('historyFraction', -1),
              item.get('meanSamples', -1), item.get('futureFraction', -1), item.get('reconstruction', '-'),
              item.get('reconstructionMs', 0), flush=True)

    def commit(stage, png, proof, info, start, elapsed=0):
        with stage.open('rb') as source:
            if source.read(8) != b'\x89PNG\r\n\x1a\n':
                raise ValueError('Invalid proxy')
            source.seek(-8, 2)
            if source.read(4) != b'IEND':
                raise ValueError('Incomplete proxy')
        os.replace(stage, png)
        info.update(png=digest(png), seconds=round(elapsed+time.monotonic()-start, 3))
        write_json(proof, info)
        report(info, 'rendered')

    def png_format():
        fmt.file_format = 'PNG'
        fmt.color_mode = 'RGB'
        fmt.color_depth = '16' if settings.get('still') and spec.get('profile') == 'feature' else '8'

    def finish(following=None):
        nonlocal pending
        if pending is None:
            return
        info, png, proof, elapsed = pending
        start = time.monotonic()
        png_format()
        stage = root / 'pending.png'
        temporal.finish(following, scene, stage, info)
        configure(scene, settings)
        commit(stage, png, proof, info, start, elapsed)
        pending = None

    for f in range(scene.frame_start, scene.frame_end + 1):
        if deferred and f > scene.frame_start:
            update = deferred[0](f)
            if update:
                print('FM_STATS ' + json.dumps(update), flush=True)
        if cloth:
            scene.frame_set(f)
        if still_frame is not None and f != still_frame + 1:
            continue
        i = 0 if still_frame is not None else f - 1 - lead
        if i not in selected:
            continue
        name = 'frame-%06d' % (i + 1)
        png = root / (name + '.png')
        exr = dest / (name + '.exr')
        proof = receipts / (name + '.json')
        valid = False
        if proof.exists():
            try:
                info = json.loads(proof.read_text('utf8'))
                valid = (info['revision'] == revision and info['index'] == i and digest(png) == info['png']
                         and (not master or digest(exr) == info['sha256']))
            except (OSError, ValueError, KeyError, TypeError):
                valid = False
        mode = 'cached'
        camera = spec['cameras'][f - 1]
        last = pending[0] if pending else (frames[-1] if frames and frames[-1]['index'] == i-1 else None)
        same_camera = last and last['camera'] == camera
        held = (not valid and tracks is not None and same_camera
                and all(track[i] == track[i-1] for track in tracks))
        if pending and (valid or held or not same_camera):
            # A cached successor is only usable if its own guide still matches.
            path = trusted(info) if valid and same_camera and not info.get('held') else None
            finish(temporal.load(path) if path else None)
        if held:
            # The preceding PNG either just finished or passed its receipt check.
            copy_frame(root / ('frame-%06d.png' % i), png)
            info = dict(index=i, revision=revision, camera=camera, png=last['png'], seconds=0, held=True)
            write_json(proof, info)
            mode = 'held'
        elif not valid:
            mode = 'rendered'
            if not cloth:
                scene.frame_set(f)
            if master or temporal:
                pixels = spec['resolution'][0] * spec['resolution'][1]
                reserve = max(256 * 1024**2, pixels * 240)
                if shutil.disk_usage(root).free < reserve:
                    raise RuntimeError('渲染磁盘空间不足，已保留校验通过的帧')
            start = time.monotonic()
            stage = root / ('pending.exr' if master or temporal else 'pending.png')
            scene.render.filepath = str(stage)
            bpy.ops.render.render(write_still=True)
            info = dict(index=i, revision=revision, camera=camera)
            if master:
                channels = check_exr(stage, spec['resolution'], settings['passes'], settings.get('filmFilter'))
                if scene.view_layers[0].cycles.pass_debug_sample_count and not (neural and temporal):
                    info['meanSamples'] = measured_samples(stage, channels, spec['samples'])
                info.update(sha256=digest(stage), bytes=stage.stat().st_size)
                os.replace(stage, exr)
            if master or temporal:
                current = guide(i)
                if not master:
                    os.replace(stage, current)
                    info['guide'] = digest(current)
                history = trusted(last) if temporal and same_camera and not last.get('held') else None
                if neural and temporal:
                    data = temporal.load(current, count_samples=True)
                    elapsed = time.monotonic()-start
                    # Both predictions use raw frames. The previous receipt is
                    # committed before the current frame becomes pending.
                    finish(data[:-1])
                    start = time.monotonic()
                    temporal.stage(current, data, history, info)
                    pending = (info, png, proof, elapsed+time.monotonic()-start)
                    del data
                    continue
                png_format()
                stage = root / 'pending.png'
                bpy.data.images['Render Result'].save_render(str(stage), scene=scene)
                if temporal:
                    prior_png = root / ('frame-%06d.png' % i)
                    accepted = temporal.apply(current, history, prior_png, stage)
                    if accepted is not None:
                        info['historyFraction'] = accepted
                configure(scene, settings)
            commit(stage, png, proof, info, start)
            continue
        elif master and channels is None:
            channels = check_exr(exr, spec['resolution'], settings['passes'], settings.get('filmFilter'))
        if temporal and (valid or mode == 'held'):
            # Alternating guide names may now refer to a later frame.
            temporal.reset()
        report(info, mode)
    finish()
    if measured and any(n.get('air') for n in spec['shot']['nodes']):
        warm = sorted(measured[1:] or measured)
        print('FM_STATS ' + json.dumps({'firstFrameSeconds': measured[0],
                                       'p95Seconds': warm[(95 * len(warm) - 1) // 100],
                                       'renderSeconds': round(sum(measured), 3)}), flush=True)
    if master:
        write_json(dest / 'manifest.json', dict(frames=frames, channels=channels, objects=mapping,
                   blender=bpy.app.version_string, device=spec['device'], color='Linear Rec.709',
                   view=scene.view_settings.view_transform, look=scene.view_settings.look,
                   exposure=scene.view_settings.exposure, resolution=spec['resolution'], delivery=settings))
