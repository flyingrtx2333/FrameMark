"""Pinned garment meshes, inner-to-outer collision sets and the shared shot wind."""
import math

import bpy
from mathutils import Vector
from stage_motion import xyz

_garments = []
_blockers = []


def add_part(scene, part, slots, collide):
    if not slots:
        part.modifiers.new('Collider', 'COLLISION')
        _blockers.append(part)
        return
    settings = [rule.get('fabric') for rule in slots.values()]
    config = settings[0]
    if any(item != config for item in settings) or (config and collide):
        raise ValueError('不同布料层与身体碰撞面须使用独立网格')
    # Shared borders, non-cloth vertices and the pin group stay on the rig.
    free, fixed = set(), set()
    for polygon in part.data.polygons:
        target = free if polygon.material_index in slots else fixed
        target.update(polygon.vertices)
    free.difference_update(fixed)
    if not free:
        raise ValueError('布料网格没有可模拟的内部顶点')
    if config and config.get('pinBone'):
        group = part.vertex_groups.get(config['pinBone'])
        if not group:
            raise ValueError('缺少固定顶点组 ' + config['pinBone'])
        pinned = {i for i in free if any(g.group == group.index and g.weight >= .5
                                         for g in part.data.vertices[i].groups)}
        if not pinned:
            raise ValueError('固定顶点组没有权重达到 0.5 的布料点')
        fixed.update(pinned)
    else:
        heights = {i: (part.matrix_world @ part.data.vertices[i].co).z for i in free}
        low, high = min(heights.values()), max(heights.values())
        cutoff = high - (high-low) * max(rule['pin'] for rule in slots.values())
        fixed.update(i for i, z in heights.items() if z >= cutoff)
    if not free.difference(fixed):
        raise ValueError('固定范围覆盖了整块布料')
    pin = part.vertex_groups.new(name='FrameMark Pin')
    pin.add(list(fixed), 1., 'REPLACE')
    sim = part.modifiers.new('Fabric', 'CLOTH')
    sim.settings.vertex_group_mass = pin.name
    sim.settings.use_dynamic_mesh = True
    sim.settings.quality = 6
    sim.settings.mass = .24
    sim.settings.air_damping = 2
    sim.collision_settings.distance_min = .006
    sim.point_cache.frame_start = scene.frame_start
    sim.point_cache.frame_end = scene.frame_end
    _garments.append((part, sim, config))
    if config:
        sim.settings.mass = config['mass']
        sim.settings.bending_stiffness = config['bending']
        sim.settings.quality = config['quality']
        contact = sim.collision_settings
        contact.collision_quality = min(12, config['quality'])
        contact.distance_min = contact.self_distance_min = config['gap']
        contact.use_collision = True
        contact.use_self_collision = config['selfCollision']
        contact.self_friction = config['friction']


def wind_vector(spec, index):
    field = spec['shot'].get('windField')
    if not field:
        return Vector()
    clock = spec['time']
    t = (clock['first'] + index) * clock['ticksPerFrame'] / clock['ticksPerSecond']
    amp = 1 + field['gust']*math.sin(math.tau*field['frequency']*(t + field['phase']))
    return Vector(xyz(field['velocity'])) * amp


def assemble(scene, spec):
    if not _garments:
        return
    # Independent objects only. An outer garment observes the evaluated inner
    # surface. The inner simulation never reads its own result or a later layer.
    layers = {}
    for obj, sim, config in _garments:
        if config:
            layers.setdefault(config['layer'], []).append((obj, sim, config))
    if layers:
        # Blender's 20 mm default shell can already intersect both layers at
        # rest. Use the configured clearance even on the first simulation step.
        gap = min(c['gap'] for layer in layers.values() for _, _, c in layer)
        for obj in _blockers:
            obj.collision.thickness_outer = gap
    obstacles = list(_blockers)
    for layer in sorted(layers):
        colliders = bpy.data.collections.new('FrameMark inner ' + str(layer))
        for obj in obstacles:
            colliders.objects.link(obj)
        for obj, sim, config in layers[layer]:
            sim.collision_settings.collection = colliders
            if layer < max(layers):
                obj.modifiers.new('Inner garment', 'COLLISION')
                # Thin sheets have two sides. Imported panel normals can face in.
                obj.collision.use_culling = False
                obj.collision.thickness_outer = config['gap']
                obj.collision.cloth_friction = config['friction']
                obstacles.append(obj)
    field = spec['shot'].get('windField')
    if not field or not any(field['velocity']):
        return
    bpy.ops.object.effector_add(type='WIND', location=(0., 0., 0.))
    wind = bpy.context.object
    wind.name = 'FrameMark Wind'
    wind.rotation_euler = Vector(xyz(field['velocity'])).to_track_quat('Z', 'Y').to_euler()
    for i in range(scene.frame_end):
        wind.field.strength = wind_vector(spec, i).length
        wind.field.keyframe_insert(data_path='strength', frame=i+1)


def frame_reader(scene, spec):
    """Advance through omitted frames too, including repairs and HDR pilot passes."""
    last = 0
    simulate = any(s.get('simulate') for n in spec['shot']['nodes'] for s in n.get('finishes') or [])

    def seek(frame):
        nonlocal last
        if simulate:
            for step in range(last+1, frame):
                scene.frame_set(step)
            last = max(last, frame)
        scene.frame_set(frame)
    return seek
