"""Environment lighting, contact receivers and light linking."""
import math
import bpy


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


def receiver_branches(shot):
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
    receivers = {}
    individual = set()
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
        if not target or n['kind'] != 'area' or n.get('lightMode') == 'flag':
            continue
        lamp = nodes[n['id']][0]
        exclude = bool(n.get('excludeReceiver'))
        mask = receiver_roots[target, n.get('lightMode') == 'reflection', exclude]
        cache_key = (mask, exclude)
        if cache_key not in collections:
            root = nodes[target][0]
            receivers = bpy.data.collections.new('Receivers · ' + root.name)
            for part in (root, *root.children_recursive):
                if part.type in ('MESH', 'CURVE', 'CURVES', 'VOLUME') and part.visible_camera:
                    receivers.objects.link(part)
            for key in mask[1:]:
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
