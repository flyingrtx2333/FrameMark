"""Bake local residuals once, before Cycles evaluates the final surface and contacts."""
import contextlib
import json
import shutil
import struct
import time

import bpy
import numpy as np

from cloth_physics import wind_vector
from output import digest, write_json
from garment_motion import Fabric, Trim, norm, anchor_tree
from strand_dynamics import Strands, FibreContacts
from lock_motion import Locks
from surface_physics import binding_graph


class Stream:
    """PC2 gives Cycles random access, including subframes and repeated passes."""
    def __init__(self, obj):
        self.obj = obj
        self.size = len(obj.data.attributes['position'].data)
        self.maximum = 0.
        self.checksum = None

    def open(self, files, count):
        self.file = files.enter_context(self.path.open('wb'))
        self.file.write(struct.pack('<12siiffi', b'POINTCACHE2', 1, self.size, 0., 1., count))

    def write_bytes(self, data):
        self.file.write(data)
        if self.checksum is not None:
            self.checksum.update(data)

    def local(self, graph):
        evaluated = self.obj.evaluated_get(graph)
        positions = evaluated.data.attributes['position'].data
        if len(positions) != self.size:
            raise ValueError('网格动态需要固定顶点拓扑 · '+self.obj.name)
        xyz = np.empty(self.size*3, np.float32)
        positions.foreach_get('vector', xyz)
        return xyz

    def sample(self, graph):
        xyz = self.local(graph)
        world = np.asarray(self.obj.evaluated_get(graph).matrix_world)
        self.axes = world[:3, :3]
        self.inverse = np.linalg.inv(self.axes)
        self.world = xyz.reshape(-1, 3) @ self.axes.T + world[:3, 3]
        self.shift = np.zeros_like(self.world)

    def normals(self, graph):
        raw = np.empty(3*self.size, np.float32)
        self.obj.evaluated_get(graph).data.vertices.foreach_get('normal', raw)
        normals = raw.reshape(-1, 3) @ self.inverse
        return normals / np.maximum(norm(normals)[:, None], 1.e-9)

    def write(self):
        if not np.isfinite(self.shift).all():
            raise ValueError('网格动态出现非有限位移 · '+self.obj.name)
        self.maximum = max(self.maximum, float(norm(self.shift).max()))
        self.write_bytes(np.asarray(self.shift @ self.inverse.T, dtype='<f4').tobytes())

    def playback(self, obj, start):
        track = obj.modifiers.new('Dynamics', 'MESH_CACHE')
        track.cache_format = 'PC2'
        track.filepath = str(self.path)
        track.frame_start = start+1
        return track

    def attach(self, scene, start):
        mesh = bpy.data.meshes.new('FrameMark · Offsets')
        mesh.vertices.add(self.size)
        cache = bpy.data.objects.new(mesh.name, mesh)
        cache.hide_render = True
        scene.collection.objects.link(cache)
        track = self.playback(cache, start)
        graph, node, connect, _, _ = binding_graph('Deformation')
        source = node('GeometryNodeObjectInfo')
        source.inputs['Object'].default_value = cache
        pick = node('GeometryNodeSampleIndex')
        pick.data_type, pick.domain = 'FLOAT_VECTOR', 'POINT'
        connect(source.outputs['Geometry'], pick.inputs['Geometry'])
        connect(node('GeometryNodeInputPosition').outputs[0], pick.inputs['Value'])
        connect(node('GeometryNodeInputIndex').outputs[0], pick.inputs['Index'])
        if self.obj.type == 'CURVES':
            # Feed inertia into the attachment graph before prop and body tests.
            move = node('GeometryNodeStoreNamedAttribute')
            move.data_type, move.domain = 'FLOAT_VECTOR', 'POINT'
            move.inputs['Name'].default_value = 'fm_fibre_delta'
            connect(pick.outputs['Value'], move.inputs['Value'])
        else:
            move = node('GeometryNodeSetPosition')
            connect(pick.outputs['Value'], move.inputs['Offset'])
        connect(node('NodeGroupInput').outputs[0], move.inputs['Geometry'])
        connect(move.outputs[0], node('NodeGroupOutput').inputs[0])
        mod = self.obj.modifiers.new('FrameMark · Deformation', 'NODES')
        mod.node_group = graph
        mods = self.obj.modifiers
        before = mods.find('FrameMark · Hair' if self.obj.type == 'CURVES' else 'FrameMark · Surface physics')
        if before >= 0:
            mods.move(len(mods)-1, before)
        return mod, track


class Actor:
    def __init__(self, spec, projected, config, targets, followers, anchors, bodies, rig):
        self.spec, self.anchors = spec, anchors
        self.layers = self.locks = self.skin = None
        self.config = config
        self.streams = {}
        self.garments, self.fibres, self.trim = [], [], []
        self.setup = []
        for obj, hair, cloth in targets:
            if cloth and config.get('drape'):
                if any(m.type == 'CLOTH' for m in obj.modifiers):
                    raise ValueError('同一网格不能同时使用离线布料和网格解算')
                self.setup.append((self.stream(obj), cloth))
            if hair and config.get('fibreDynamics'):
                for item in obj.children:
                    if item.type == 'CURVES' and item.get('fm_contact_slot') in config['hair']:
                        self.fibres.append((self.stream(item), Strands(item, config['fibreDynamics'])))
        if config.get('fibreDynamics') and not self.fibres:
            raise ValueError('发丝动态需要已生成的独立发丝')
        self.fibre_contacts = FibreContacts(spec, self.fibres) if config.get('fibreCollision') else None
        self.attachments = [(self.stream(obj), mats) for obj, mats in followers]
        if config.get('lockDynamics'):
            hair = [(self.stream(o), mats) for o, mats, _ in targets if mats]
            chains = [c for c in rig['chains'] if c['kind'] == 'hair']
            self.locks = Locks(hair, chains, config['lockDynamics'], follow=rig['version']==3)
            # Mixed-material heads, shutter samples and topology modifiers
            # retain exact live Geometry Nodes contact on the render graph.
            plain = [s for s, materials in hair if len(materials) == len(s.obj.data.materials)]
            parts = [s.obj for s in plain]+[o for o, _ in bodies]
            if (plain and bodies and not spec['shot'].get('blur') and spec['device'] == 'OPTIX'
                    and (spec.get('delivery') or {}).get('requiredGpu')
                    and all(m.type in ('ARMATURE', 'COLLISION') and m.show_viewport == m.show_render
                            for ob in parts for m in ob.modifiers)):
                from gpu_contacts import Skin
                self.skin = Skin(spec, [(Stream(ob), mats) for ob, mats in bodies], plain, config)
                projected.update(s.obj for s in plain)

    def stream(self, obj):
        if obj not in self.streams:
            self.streams[obj] = Stream(obj)
        return self.streams[obj]

    def advance(self, graph, wind, dt):
        for stream in self.streams.values():
            stream.sample(graph)
        if self.setup:
            anchors = []
            for obj, materials in self.anchors:
                reference = Stream(obj)
                reference.sample(graph)
                anchors.append(anchor_tree(obj, materials, reference.world))
            for s, materials in self.setup:
                self.garments.append((s, Fabric(s.obj, materials, s.world, self.config['drape'], anchors)))
            if not any(p.free.any() for _, p in self.garments):
                raise ValueError('衣料没有可自由移动的顶点，请检查固定范围')
            for s, materials in self.attachments:
                self.trim.append((s, Trim(s.obj, materials, s.world, [p for _, p in self.garments],
                                          self.config['drape'].get('pinBones'))))
            collision = self.config['drape'].get('selfCollision')
            if collision:
                from gpu_contacts import Layers
                self.layers = Layers(self.spec, [p for _, p in self.garments],
                                     dict(collision, quality=self.config['drape']['quality']))
            self.setup.clear()
        for s, panel in self.garments:
            s.shift = panel.solve(s.world, s.normals(graph), wind, dt)
        if self.layers:
            self.layers.apply(dt)
            for s, panel in self.garments:
                s.shift[panel.active] = (panel.position-panel.target)[panel.index]
        if self.locks:
            self.locks.advance(wind, dt, self.layers)
            if self.skin:
                self.skin.apply(graph)
            self.locks.remember_shell()
        if self.trim:
            movement = np.concatenate([s.shift[p.ids] for s, p in self.garments])
            for s, trim in self.trim:
                trim.apply(s.shift, movement)
        if self.fibre_contacts:
            self.fibre_contacts.apply(self.streams, self.fibres, wind, dt)
        else:
            for s, strands in self.fibres:
                s.shift = strands.solve(s.world, wind, dt)


def window(spec):
    delivery = spec.get('delivery') or {}
    total = spec['end']+1
    first, limit = spec.get('clothLead', 0), total
    if 'stillFrame' in spec:
        first = spec['stillFrame']
        limit = first+1
    else:
        hdr = delivery.get('filmFilter') in ('transport', 'guided')
        if hdr:
            first, limit = delivery.get('outputRange', [0, total])
        only = delivery.get('only')
        if only:
            offset = delivery.get('masterRange', [first])[0] if hdr else first
            first, limit = offset+min(only), offset+max(only)+1
        if hdr and delivery.get('temporalMode') == 'linear':
            first, limit = first-1, limit+1
    # Shutter and vector passes can also evaluate a neighbouring pose.
    return max(0, first-1), min(total, limit+1)


class Sequence:
    """Resume only complete streams from the very same stage job."""
    def __init__(self, root, name, streams, spec):
        self.streams = streams
        self.first, self.limit = window(spec)
        self.count = self.limit-self.first
        self.bytes = sum(32+12*s.size*self.count for s in streams)
        self.proof = root/(name+'.json')
        self.revision = [2, digest(root/'shot.json'), bpy.app.version_string, self.first, self.limit,
                         [[s.obj.name, s.size] for s in streams]]
        for index, stream in enumerate(streams):
            stream.path = root/('%s-%04d.pc2' % (name, index))

    def restore(self):
        try:
            data = json.loads(self.proof.read_text('utf8'))
            if data['revision'] == self.revision and isinstance(data['stats'], dict) and (
                    data['sha256'] == [digest(s.path) for s in self.streams]):
                return data['stats']
        except (OSError, KeyError, ValueError, TypeError):
            pass
        return None

    @contextlib.contextmanager
    def writing(self):
        self.proof.unlink(missing_ok=True)
        stats = {}
        with contextlib.ExitStack() as files:
            for stream in self.streams:
                stream.open(files, self.count)
            yield stats
        write_json(self.proof, dict(revision=self.revision, stats=stats,
                                    sha256=[digest(s.path) for s in self.streams]))


def sample(scene, actors, spec, i):
    dt = spec['time']['ticksPerFrame']/spec['time']['ticksPerSecond']
    scene.frame_set(i+1)
    graph = bpy.context.evaluated_depsgraph_get()
    wind = np.asarray(wind_vector(spec, i))
    for actor in actors:
        actor.advance(graph, wind, dt)


def metrics(actors):
    stats = {}
    layers = [a.layers for a in actors if a.layers]
    locks = [a.locks for a in actors if a.locks]
    fine = [a.fibre_contacts for a in actors if a.fibre_contacts]
    if fine:
        stats.update(fibreSegmentContacts=sum(c.hits for c in fine), fibreOverlapBefore=sum(c.before for c in fine),
                     fibreOverlapAfter=sum(c.after for c in fine))
    if layers:
        stats.update(edgeContacts=sum(c.edges for c in layers), seamPoints=sum(c.pins for c in layers),
                     selfContacts=sum(c.same for c in layers), layerContacts=sum(c.cross for c in layers),
                     clothOverlapBefore=sum(c.before for c in layers), clothOverlapAfter=sum(c.after for c in layers))
    if locks:
        stats.update(lockGuides=sum(len(g.current) for g in locks), lockContacts=sum(g.contacts.count for g in locks),
                     shellContacts=sum(g.shell_hits for g in locks),
                     lockClothContacts=sum(g.cloth_hits for g in locks),
                     lockTwistDeg=round(float(np.degrees(max(g.twist_peak for g in locks))), 3),
                     lockLayerMm=round(1000*max((g.layers.peak for g in locks if g.layers), default=0.), 4),
                     lockPeakMm=round(1000*max(g.peak for g in locks), 4),
                     lockOverlapBefore=sum(g.contacts.before for g in locks),
                     lockOverlapAfter=sum(g.contacts.after for g in locks),
                     gpuSkinPoints=sum(a.skin.corrected for a in actors if a.skin))
    stats.update(
        clothPanels=sum(p.panels for a in actors for _, p in a.garments),
        clothVertices=sum(len(p.active) for a in actors for _, p in a.garments),
        movingVertices=sum(np.count_nonzero(p.free[p.index]) for a in actors for _, p in a.garments),
        trimVertices=sum(len(t.ids) for a in actors for _, t in a.trim),
        simulatedStrands=sum(s.size//7 for a in actors for s, _ in a.fibres),
        drapePeakMm=round(1000*max((s.maximum for a in actors for s, _ in a.garments), default=0.), 4),
        fibrePeakMm=round(1000*max((s.maximum for a in actors for s, _ in a.fibres), default=0.), 4))
    return stats


def solve(scene, actors, cache, spec):
    with cache.writing() as stats:
        for i in range(cache.limit):
            sample(scene, actors, spec, i)
            if i >= cache.first:
                for stream in cache.streams:
                    stream.write()
        stats.update(metrics(actors))
    return stats


def bake(scene, spec, root, actors):
    streams = [s for actor in actors for s in actor.streams.values()]
    if not streams:
        return {}
    start = time.monotonic()
    cache = Sequence(root, 'motion', streams, spec)
    original = scene.frame_current
    try:
        stats = cache.restore()
        restored = stats is not None
        if not restored:
            if shutil.disk_usage(root).free < cache.bytes+256*1024**2:
                raise OSError('模拟缓存空间不足，请释放磁盘空间')
            stats = solve(scene, actors, cache, spec)
        for stream in streams:
            stream.attach(scene, cache.first)
    finally:
        scene.frame_set(original)
    stats.update(simulationSeconds=round(time.monotonic()-start, 3), simulationBytes=cache.bytes,
                 simulationResumed=restored)
    return stats


def cache_contacts(scene, spec, root, objects):
    """Freeze exact integer-frame mesh corrections, never curve or shutter samples."""
    if scene.render.use_motion_blur or 'stillFrame' in spec or (spec.get('delivery') or {}).get('only'):
        return {}
    streams = [Stream(ob) for ob in objects]
    cache = Sequence(root, 'contacts', streams, spec)
    if not streams or cache.count < 2 or cache.bytes > 1024**3:
        return {}
    original = scene.frame_current
    start = time.monotonic()
    restored = cache.restore() is not None
    if not restored and cache.bytes > shutil.disk_usage(root).free-512*1024**2:
        return {}
    try:
        for s in streams:
            s.contact = s.obj.modifiers[-1]
            s.contact.show_viewport = not restored
        if not restored:
            with cache.writing():
                for i in range(cache.first, cache.limit):
                    scene.frame_set(i+1)
                    graph = bpy.context.evaluated_depsgraph_get()
                    for s in streams:
                        s.file.write(s.local(graph).astype('<f4', copy=False).tobytes())
        for s in streams:
            s.obj.modifiers.remove(s.contact)
            s.playback(s.obj, cache.first)
    finally:
        scene.frame_set(original)
    return dict(contactSeconds=round(time.monotonic()-start, 3), contactBytes=cache.bytes,
                contactResumed=restored, cachedMeshes=len(streams))
