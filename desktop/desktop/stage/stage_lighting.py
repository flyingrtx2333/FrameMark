"""Environment lighting, contact receivers and light linking."""
import math
import bpy
from stage_zones import owned_parts, split_zones


def environment(scene, shot, rgba, tex):
    world = bpy.data.worlds.new('Environment')
    scene.world = world
    world.use_nodes = True
    tree = world.node_tree
    bg = tree.nodes.get('Background')
    bg.inputs[0].default_value = rgba(shot['sky'])
    bg.inputs[1].default_value = shot['ambient']
    if shot.get('environment'):
        sky = tree.nodes.new('ShaderNodeTexEnvironment')
        sky.image = tex(shot['environment'])
        if shot.get('skyYaw'):
            coord = tree.nodes.new('ShaderNodeTexCoord')
            rotate = tree.nodes.new('ShaderNodeVectorRotate')
            rotate.inputs['Angle'].default_value = -math.radians(shot['skyYaw'])
            tree.links.new(coord.outputs['Generated'], rotate.inputs['Vector'])
            tree.links.new(rotate.outputs['Vector'], sky.inputs['Vector'])
        tree.links.new(sky.outputs[0], bg.inputs[0])
    if shot.get('skyEV'):
        # Keep HDR lighting and specular reflections unchanged when exposing the backdrop.
        ray = tree.nodes.new('ShaderNodeLightPath')
        strength = tree.nodes.new('ShaderNodeMath')
        strength.operation = 'MULTIPLY_ADD'
        strength.inputs[1].default_value = shot['ambient'] * (2 ** shot['skyEV'] - 1)
        strength.inputs[2].default_value = shot['ambient']
        tree.links.new(ray.outputs['Is Camera Ray'], strength.inputs[0])
        tree.links.new(strength.outputs[0], bg.inputs['Strength'])
    return world


def receiver_branches(spec):
    shot = spec["shot"]
    zones, individual = split_zones(spec)
    children = {}
    contacts = {}
    for n in shot['nodes']:
        if n.get('parent'):
            children.setdefault(n['parent'], []).append(n['id'])
        if n.get('support') and not n.get('hidden'):
            contacts[n['id']] = n['support']

    def branch(key):
        parts = [key]
        for part in parts:
            parts.extend(children.get(part, ()))
        return parts

    # A lamp can also be linked to an individual member of a supported group.
    support_for = {part: rule['target'] for key, rule in contacts.items()
                   if rule.get('shareLight') for part in branch(key)}
    # Share the actual emitter, not a second copy that would double the
    # subject's exposure. A linked group can contain several contact pairs.
    receivers = {'zones': zones} if zones else {}
    for n in shot['nodes']:
        key = n.get('receiver')
        if n['kind'] != 'area' or not key or n.get('lightMode') == 'flag':
            continue
        # Reflection-only lights include eye glints. Keep their original
        # receiver mask even when the key and fill also illuminate the floor.
        # Exclusion never propagates to a contact surface. An environment
        # lamp can keep lighting the seat while leaving the actor to a rig.
        mask = (key, n.get('lightMode') == 'reflection', bool(n.get('excludeReceiver')))
        if mask in receivers:
            continue
        parts = branch(key)
        shared = [] if mask[1] or mask[2] else [support_for[p] for p in parts if p in support_for]
        receivers[mask] = tuple(dict.fromkeys([key, *shared]))
        individual.update(parts)
    for key, rule in contacts.items():
        individual.update(branch(key))
        individual.add(rule['target'])
    individual.update(n['id'] for n in shot['nodes'] if n.get('hairGuard'))
    return receivers, individual


def link_lights(shot, nodes, receiver_roots, fill_lamps, meshes):
    # Build once after parenting. Keep collections outside the scene tree
    # so linking does not add any render instances.
    collections = {}
    boundaries = {root for root, _ in nodes.values()}
    for n in shot['nodes']:
        target = n.get('receiver')
        zone = receiver_roots.get('zones', {}).get(n['id'])
        if not zone and (not target or n['kind'] != 'area' or n.get('lightMode') == 'flag'):
            continue
        lamp = nodes[n['id']][0]
        exclude = bool(n.get('excludeReceiver'))
        if zone:
            mask, exclude = zone
        else:
            mask = receiver_roots[target, n.get('lightMode') == 'reflection', exclude]
        cache_key = (bool(zone), mask, exclude)
        if cache_key not in collections:
            root = nodes[mask[0]][0]
            receivers = bpy.data.collections.new('Receivers · ' + root.name)
            parts = owned_parts(nodes, mask) if zone else (root, *root.children_recursive)
            for part in parts:
                if part.type in ('MESH', 'CURVE', 'CURVES', 'VOLUME') and part.visible_camera:
                    receivers.objects.link(part)
            for key in (() if zone else mask[1:]):
                for part in meshes(nodes[key][0], boundaries):
                    if part.name not in receivers.objects:
                        receivers.objects.link(part)
            if len(collections) >= 63:
                raise ValueError('含接触面的独立受光组过多')
            if exclude:
                for membership in receivers.collection_objects:
                    membership.light_linking.link_state = 'EXCLUDE'
            collections[cache_key] = receivers
        receivers = collections[cache_key]
        for emitter in (lamp, fill_lamps.get(n['id'])):
            if emitter is None:
                continue
            if receivers.objects:
                emitter.light_linking.receiver_collection = receivers
            elif not exclude:
                emitter.hide_render = True


def air_regions(spec):
    """Elide only constant camera fades. Leave the sampling policy untouched."""
    nodes = spec['shot']['nodes']
    by_id = {n['id']: n for n in nodes}
    motion = spec['motion']
    cameras = spec['cameras']
    # An inter-frame shutter or an evaluated parent can invalidate the bound.
    fixed = not spec['shot'].get('blur') and not any(
        by_id[key].get('parent') or by_id[key].get('support') for key in set(cameras))

    def pose(key, index):
        track = motion[key]
        return track[0 if len(track) == 1 else index]

    for n in nodes:
        air = n.get('air')
        if not air:
            continue
        near = air.get('clearNear')
        if not near or not fixed or n.get('parent') or n.get('support'):
            yield n['id'], air, False
            continue
        inside = outside = True
        far = near + air.get('transition', 1.)
        for i, camera in enumerate(cameras):
            eye = pose(camera, i)['p']
            volume = pose(n['id'], i)
            centre = volume['p']
            # A sphere around all eight corners also encloses a rotated ellipsoid.
            radius = .5 * math.hypot(*volume['s'])
            distance = math.dist(eye, centre)
            margin = .0001 * max(1., radius, distance, math.hypot(*eye), math.hypot(*centre))
            inside = inside and distance + radius + margin < near
            outside = outside and distance - radius - margin > far
            if not inside and not outside:
                break
        yield n['id'], dict(air, clearNear=0) if outside else air, inside


def air_density(graph, uvw, options, math_node, empty):
    new, link = graph.nodes.new, graph.links.new
    if empty:
        # Keep the boundary and heterogeneous shader classification: removing
        # either changes the random path sequence even at zero extinction.
        axis = new('ShaderNodeSeparateXYZ')
        link(uvw, axis.inputs[0])
        return math_node(graph, 'MAXIMUM', math_node(graph, 'SUBTRACT', axis.outputs[0], 2.), 0.)
    box = options.get('shape') == 'box'
    def calc(op, *values):
        return math_node(graph, op, *values)

    def smooth(value, start, end, low, high):
        fade = new('ShaderNodeMapRange')
        fade.interpolation_type = 'SMOOTHSTEP'
        fade.clamp = True
        for name, v in zip(('From Min', 'From Max', 'To Min', 'To Max'), (start, end, low, high)):
            fade.inputs[name].default_value = v
        link(value, fade.inputs['Value'])
        return fade.outputs['Result']

    if box or options.get('heightFade'):
        axis = new('ShaderNodeSeparateXYZ')
        link(uvw, axis.inputs[0])
    if box:
        x, y, z = (calc('ABSOLUTE', calc('SUBTRACT', v, .5)) for v in axis.outputs)
        radius = calc('MAXIMUM', calc('MAXIMUM', x, y), z)
    else:
        dist = new('ShaderNodeVectorMath')
        dist.operation = 'DISTANCE'
        dist.inputs[1].default_value = (.5, .5, .5)
        link(uvw, dist.inputs[0])
        radius = dist.outputs['Value']

    density = smooth(radius, .5 * (1 - options['falloff']), .5, 1 / options['distance'], 0.)
    if amount := options.get('heightFade'):
        # Stage Y maps to local Blender Z before the group's world transform.
        density = calc('MULTIPLY', density, smooth(axis.outputs['Z'], 0., 1., 1., 1. - amount))
    if amount := options.get('variation'):
        # Generated coordinates stay anchored to the volume during a camera move.
        noise = new('ShaderNodeTexNoise')
        noise.noise_dimensions = '4D'
        noise.inputs['Scale'].default_value = options.get('frequency', 4.)
        noise.inputs['Detail'].default_value = 2.
        noise.inputs['W'].default_value = options.get('seed', 0)
        link(uvw, noise.inputs['Vector'])
        weight = smooth(noise.outputs['Fac'], .25, .75, 1. - amount, 1. + amount)
        density = calc('MULTIPLY', density, weight)
    if near := options.get('clearNear'):
        distance = new('ShaderNodeCameraData').outputs['View Distance']
        fade = smooth(distance, near, near + options.get('transition', 1.), 0., 1.)
        density = calc('MULTIPLY', density, fade)
    return density


def local_air(parent, options, rgba, math_node, empty=False):
    # A bounded participating medium. The group sets the ellipsoid axes;
    # extinction is in world metres, independent of object scaling.
    box = options.get('shape') == 'box'
    if box:
        bpy.ops.mesh.primitive_cube_add(size=1.)
    else:
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=.5)
    envelope = bpy.context.object
    envelope.parent = parent
    envelope.name = parent.name + ' · Air'
    medium = bpy.data.materials.new(envelope.name)
    medium.use_nodes = True
    graph = medium.node_tree
    graph.nodes.remove(graph.nodes.get('Principled BSDF'))
    coords = graph.nodes.new('ShaderNodeTexCoord')
    density = air_density(graph, coords.outputs['Generated'], options, math_node, empty)
    scatter = graph.nodes.new('ShaderNodeVolumeScatter')
    scatter.inputs['Anisotropy'].default_value = options['anisotropy']
    absorb = graph.nodes.new('ShaderNodeVolumeAbsorption')
    volume = graph.nodes.new('ShaderNodeAddShader')
    # Scatter by albedo and absorb its complement. Changing tint therefore
    # doesn't silently change the designated extinction distance.
    for i, part in enumerate((scatter, absorb)):
        part.inputs['Color'].default_value = rgba(options['color'])
        graph.links.new(density, part.inputs['Density'])
        graph.links.new(part.outputs[0], volume.inputs[i])
    graph.links.new(volume.outputs[0], graph.nodes.get('Material Output').inputs['Volume'])
    envelope.data.materials.append(medium)
