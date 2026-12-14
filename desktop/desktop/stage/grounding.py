"""Optional Cycles contact constraints. All distances are world metres."""
import json
import time

import bpy
import numpy as np
from mathutils import Matrix, Vector


def meshes(root, boundaries=None):
    # A seat can be the parent of its passenger. Only the seat's own
    # imported geometry may receive the support ray, never the passenger.
    def belongs(part):
        if boundaries is None:
            return True
        while part is not None and part not in boundaries:
            part = part.parent
        return part == root

    return [o for o in (root, *root.children_recursive)
            if o.type == 'MESH' and not o.hide_render and o.visible_camera and belongs(o)]


def coordinates(part, graph, cache):
    # Keep only immutable, undeformed input positions across frames.
    rigid = not part.modifiers and not part.data.shape_keys
    obj = part.evaluated_get(graph)
    points = cache.get(part.data) if rigid else None
    if points is None:
        points = np.empty((len(obj.data.vertices), 3), dtype=np.float32)
        obj.data.vertices.foreach_get('co', points.ravel())
        if rigid:
            cache[part.data] = points
    matrix = np.asarray(obj.matrix_world)
    return points @ matrix[:3, :3].T + matrix[:3, 3]


def flat_surface(points, inverse, height):
    # Intersect world verticals with the finite local top face. The local
    # direction includes the full parent chain, including nonuniform scale.
    if inverse[2, 2] <= 1e-8:
        return None
    local = points @ inverse[:3, :3].T + inverse[:3, 3]
    delta = (height - local[:, 2]) / inverse[2, 2]
    inside = np.all(np.abs(local[:, :2] + delta[:, None] * inverse[:2, 2]) <= .500001, axis=1)
    return delta[inside].max() if inside.any() else None


def footprint(points):
    # Bound mesh queries independently of tessellation. Keep the lowest
    # vertex per occupied cell, including narrow heels and individual tyres.
    if len(points) <= 100:
        return points
    xy = points[:, :2]
    cells = np.floor((xy - xy.min(axis=0)) * (9.999 / np.maximum(np.ptp(xy, axis=0), 1e-8))).astype(np.int32)
    ids = cells[:, 0] + 10 * cells[:, 1]
    bottom = np.full(100, np.inf)
    np.minimum.at(bottom, ids, points[:, 2])
    candidates = np.flatnonzero(points[:, 2] == bottom[ids])
    return points[candidates[np.unique(ids[candidates], return_index=True)[1]]]


def mesh_surface(points, targets, reach, axis=None):
    highest = None
    for obj, inverse, up in targets:
        if axis is not None:
            up = inverse.to_3x3() @ axis
        length = up.length
        if length < 1e-8:
            continue
        for vertex in points:
            start = inverse @ Vector(vertex) + up * reach
            hit, location, normal, _ = obj.ray_cast(start, -up, distance=2 * reach * length)
            if hit and normal.dot(up) > 0:
                delta = reach - (location - start).length / length
                highest = delta if highest is None else max(highest, delta)
    return highest


def release(distance, reach):
    # Smooth release over the outer quarter of the capture range. Stateless
    # so cuts, high poses and isolated repairs never inherit a previous hit.
    if distance >= reach:
        return 0.
    u = max(0., 4 * distance / reach - 3)
    return 1 - u * u * (3 - 2 * u)


def local_point(p):
    return Vector((p[0], -p[2], p[1]))


def rigid_surface(parts, target, graph):
    # Compose only the GLB hierarchy. Inverting two world matrices here
    # would make a cached hit depend on the first frame of a repair.
    for part in parts:
        inverse = Matrix.Identity(4)
        node = part
        while node != target:
            inverse @= (node.matrix_parent_inverse @ node.matrix_basis).inverted_safe()
            node = node.parent
        yield part.evaluated_get(graph), inverse, inverse.to_3x3().col[2].copy()


def pin_correction(root, target, surface, rule, cache, graph):
    # Probe in the support's frame. The contact follows translation, bank
    # and pitch, even with independent parent transforms on the two sides.
    pin = local_point(rule['pin'])
    anchor = root.matrix_world @ local_point(rule['anchor'])
    world = target.matrix_world
    axis = world.to_3x3().col[2].copy()
    scale = axis.length
    if scale < 1e-8:
        return Vector()
    axis.normalize()
    reach, gap = rule['reach'], rule.get('gap', 0)
    if isinstance(surface, tuple):
        if max(abs(pin.x), abs(pin.y)) > .500001:
            return Vector()
        pin.z = surface[1]
    elif cache is not None:
        # Ignore sub-micron scale noise from animated rotations. Use the
        # same local interval on a cold lookup and on a cache hit.
        radius = float(format((reach + gap) / scale, '.6g'))
        if cache.get('radius') != radius:
            hit = mesh_surface([pin], rigid_surface(cache['parts'], target, graph), radius)
            cache.update(radius=radius, hit=hit, queries=cache['queries'] + 1)
        else:
            cache['reused'] += 1
        if cache['hit'] is None:
            return Vector()
        pin.z += cache['hit']
    else:
        distance = mesh_surface([world @ pin], surface, reach + gap, axis)
        if distance is None:
            return Vector()
        pin.z += distance / scale
    delta = world @ pin + axis * gap - anchor
    return delta * release(delta.length, reach)


def correction(root, parts, surface, rule, graph, cache):
    reach = rule['reach']
    gap = rule.get('gap', 0)
    if 'anchor' in rule:
        samples = [np.asarray([root.matrix_world @ local_point(rule['anchor'])])]
    else:
        samples = (coordinates(part, graph, cache) for part in parts)
    maximum = None
    for points in samples:
        if not len(points):
            continue
        if isinstance(surface, tuple):
            delta = flat_surface(points, *surface)
        else:
            delta = mesh_surface(footprint(points), surface, reach + gap)
        if delta is not None:
            maximum = delta if maximum is None else max(maximum, delta)
    if maximum is None:
        return 0.
    delta = maximum + gap
    return float(delta * release(abs(delta), reach))


def static_mesh(part, relative_to=None):
    if part.modifiers or part.data.shape_keys or part.data.animation_data:
        return False
    while part and part != relative_to:
        if part.animation_data or part.constraints or part.parent_type != 'OBJECT':
            return False
        part = part.parent
    return True


def ground(scene, spec, nodes):
    start = time.monotonic()
    source = {n['id']: n for n in spec['shot']['nodes'] if not n.get('hidden')}
    boundaries = {root for root, _ in nodes.values()}
    jobs, targets, tracks, pins = {}, {}, {}, {}
    for n in source.values():
        rule = n.get('support')
        if not rule or rule['target'] not in source:
            continue
        root = nodes[n['id']][0]
        target = rule['target']
        parts = meshes(root)
        if not parts:
            continue
        if target not in targets:
            targets[target] = meshes(nodes[target][0], boundaries)
        fixed = all(static_mesh(part) for part in (*parts, *targets[target]))
        if ('pin' in rule and source[target]['kind'] in ('model', 'terrain')
                and all(static_mesh(part, nodes[target][0]) for part in targets[target])):
            pins[n['id']] = dict(parts=targets[target], queries=0, reused=0)
        jobs[n['id']] = (root, parts, rule, fixed)
        tracks[root] = n['id']
    if not jobs:
        return
    def support_root(key):
        while key in source:
            if key in jobs:
                return key
            key = source[key].get('parent')

    # The follow rig was baked before the evaluated contact was known.
    # Parent-mounted rigs already inherit the correction.
    for n in source.values():
        if n.get('lightRig') and n.get('follow') and not support_root(n.get('parent')):
            key = support_root(n.get('track'))
            if key:
                tracks[nodes[n['id']][0]] = key

    first, last = scene.frame_start, scene.frame_end
    delivery = spec.get('delivery') or {}
    if (delivery.get('outputRange') and not delivery.get('still') and not scene.render.use_motion_blur
            and not any(f.get('simulate') for n in source.values() for f in (n.get('finishes') or []))):
        start_index, stop_index = delivery['outputRange']
        pad = int(delivery.get('temporalMode') == 'linear')
        first = max(first, start_index + 1 - pad)
        last = min(last, stop_index + pad)
    cache, offsets, fixed_offsets = {}, [], {}
    curves = {root: [] for root in tracks}
    # A stationary pair only needs one solve even if the camera moves.
    if all(job[3] for job in jobs.values()) and len(tracks) == len(jobs):
        last = first
    for frame in range(first, last + 1):
        scene.frame_set(frame)
        graph = bpy.context.evaluated_depsgraph_get()
        surfaces = {}
        active = {rule['target'] for key, (_, _, rule, _) in jobs.items()
                  if key not in fixed_offsets and key not in pins}
        for key in active:
            parts = targets[key]
            kind = source[key]['kind']
            if kind in ('plane', 'box'):
                surfaces[key] = (np.asarray(nodes[key][0].matrix_world.inverted_safe()), .5 if kind == 'box' else 0.)
            else:
                surfaces[key] = []
                for part in parts:
                    obj = part.evaluated_get(graph)
                    inverse = obj.matrix_world.inverted_safe()
                    surfaces[key].append((obj, inverse, inverse.to_3x3().col[2].copy()))
        values = fixed_offsets.copy()
        for key, (root, parts, rule, fixed) in jobs.items():
            if key in values:
                continue
            if 'pin' in rule:
                delta = pin_correction(root, nodes[rule['target']][0], surfaces.get(rule['target']),
                                       rule, pins.get(key), graph)
            else:
                delta = Vector((0, 0, correction(root, parts, surfaces[rule['target']], rule, graph, cache)))
            offsets.append(delta)
            values[key] = delta
            if fixed:
                fixed_offsets[key] = delta
        for root, key in tracks.items():
            local = values[key]
            if root.parent:
                local = root.parent.matrix_world.inverted_safe().to_3x3() @ local
            curves[root].append(local)
    # Write a separate translation channel only after all poses were read.
    # This avoids feedback and keeps authored motion and rigs intact.
    for root, track in curves.items():
        if all(v == track[0] for v in track):
            root.delta_location = track[0]
            continue
        for i, value in enumerate(track, first):
            root.delta_location = value
            root.keyframe_insert('delta_location', frame=i)
    scene.frame_set(scene.frame_start)
    print('FM_STATS ' + json.dumps(dict(contactSubjects=len(jobs), contactSamples=len(offsets),
          contactAdjusted=sum(d.length > 1e-6 for d in offsets), contactMinMm=round(1000 * min(d.z for d in offsets), 3),
          contactMaxMm=round(1000 * max(d.z for d in offsets), 3),
          contactLateralMm=round(1000 * max(d.xy.length for d in offsets), 3),
          contactPinQueries=sum(p['queries'] for p in pins.values()),
          contactPinReused=sum(p['reused'] for p in pins.values()),
          contactMs=round(1000 * (time.monotonic() - start)))), flush=True)
