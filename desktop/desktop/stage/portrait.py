"""Surface-bound detail for imported character meshes in Cycles."""
import math

import bpy
import numpy as np


# The amount is in fractions of the undeformed lock span. Only the
# deformation of the source mesh drives the spring, never camera motion.
_drivers = []
_bindings = []


def bind_guards(nodes, items):
    """Limit lifted strand points against deformed sibling props in local space."""
    guards = [n for n in items if n.get('hairGuard') and n['kind'] == 'model' and not n.get('hidden')]
    if not guards:
        return 0
    owners = {nodes[n['id']][0]: n for n in items}

    def belongs_to(part, prop):
        while part and part not in owners:
            part = part.parent
        return part == prop

    count = 0
    for surface, limit, mask, depth in _bindings:
        root = surface
        while root and root not in owners:
            root = root.parent
        if not root:
            continue
        actor = owners[root]
        parts = []
        for n in guards:
            if n is actor or n.get('parent') != actor.get('parent'):
                continue
            prop = nodes[n['id']][0]
            meshes = [p for p in prop.children_recursive if p.type == 'MESH'
                      and not p.hide_render and belongs_to(p, prop)]
            if meshes and depth:
                slots = {'FrameMarkSlot_' + str(f['slot']) for f in actor.get('finishes', ())
                         if f['style'] == 'skin'}
                skin = [(part, mat) for part in root.children_recursive
                        if part.type == 'MESH' and belongs_to(part, root) and not part.hide_render
                        for mat in part.data.materials if mat and mat.name.split('.')[0] in slots]
                fit_cards(surface, mask, prop, meshes, depth, skin)
            parts.extend(meshes)
        if parts:
            limit(parts)
            count += len(parts)
    return count


def bake_sway(scene, spec):
    if not _drivers or spec['delivery'].get('still'):
        return
    fps = scene.render.fps/scene.render.fps_base
    start, end = 0, spec['end']+1
    delivery = spec['delivery']
    if delivery.get('filmFilter') in ('guided', 'transport'):
        start, end = delivery.get('outputRange', [start, end])
        start, end = max(0, start-1), min(spec['end']+1, end+1)
    # Impulse response of a damped spring to base acceleration. A fixed
    # lookback makes out-of-order repairs independent of render history.
    omega, damping = 27., 15.
    time = (np.arange(math.ceil(.44*fps))+.5)/fps
    kernel = -np.exp(-damping*time)*np.sin(omega*time)*fps/omega
    history = [[] for _ in _drivers]
    peak = 0.
    original = scene.frame_current
    try:
        for frame in range(max(0, start-len(kernel)-1), end):
            scene.frame_set(frame+1)
            graph = bpy.context.evaluated_depsgraph_get()
            for (part, indices, span, amount, sockets), sequence in zip(_drivers, history):
                evaluated = part.evaluated_get(graph)
                vertices = evaluated.data.vertices
                world = np.asarray(evaluated.matrix_world)
                local = np.array([vertices[j].co[:] for j in indices])
                matrix = world[:3, :3]
                sequence.append(local @ matrix.T + world[:3, 3])
                if len(sequence) > len(kernel)+2:
                    sequence.pop(0)
                if frame < start:
                    continue
                pivot = local.mean(axis=0)
                translation, turn = np.zeros(3), np.zeros(3)
                if len(sequence) >= 3:
                    accel = np.diff(sequence, n=2, axis=0)[::-1]
                    response = np.einsum('i,ijk->jk', kernel[:len(accel)], accel)
                    response = response @ np.linalg.pinv(matrix).T
                    translation = response.mean(axis=0)
                    arm = local - pivot
                    moment = arm.T @ arm
                    inertia = np.eye(3)*moment.trace() - moment
                    turn = np.linalg.pinv(inertia) @ np.cross(arm, response-translation).sum(axis=0)
                    # Soft limits keep abrupt cuts and teleports bounded.
                    translation *= amount/(1.+np.linalg.norm(translation)/(.014*span))
                    turn *= amount/(1.+np.linalg.norm(turn)/.028)
                    peak = max(peak, np.linalg.norm(translation)/span)
                for socket, value in zip(sockets, (pivot, turn, translation)):
                    socket.default_value = tuple(value)
                    socket.keyframe_insert('default_value', frame=frame+1)
    finally:
        scene.frame_set(original)
    return round(peak*100., 4)


def binding_graph(name):
    graph = bpy.data.node_groups.new('FrameMark · '+name, 'GeometryNodeTree')
    for direction in ('INPUT', 'OUTPUT'):
        graph.interface.new_socket(name='Geometry', in_out=direction, socket_type='NodeSocketGeometry')
    node, connect = graph.nodes.new, graph.links.new

    def info(part):
        obj = node('GeometryNodeObjectInfo')
        obj.transform_space = 'RELATIVE'
        obj.inputs['Object'].default_value = part
        return obj

    def vector(op, a, b=None):
        calc = node('ShaderNodeVectorMath')
        calc.operation = op
        connect(a, calc.inputs[0])
        if b is not None:
            connect(b, calc.inputs['Scale' if op == 'SCALE' else 1])
        return calc.outputs[0]

    return graph, node, connect, info, vector


def fit_cards(surface, mask, prop, parts, depth, skin):
    """Compress the underlying cards before evaluating curve anchors.
    The accessory pivot defines the interior. Never pull distant locks to it.
    """
    graph, node, connect, info, vector = binding_graph('Hair fit')
    geometry = node('NodeGroupInput').outputs[0]
    targets = node('GeometryNodeJoinGeometry')
    for part in parts:
        connect(info(part).outputs['Geometry'], targets.inputs[0])
    origin = info(prop).outputs['Location']
    radial = vector('SUBTRACT', node('GeometryNodeInputPosition').outputs[0], origin)
    # A continuous field avoids creases across disconnected UV islands
    # and hard on/off transitions around the rim of an ear cushion.
    proximity = node('GeometryNodeProximity')
    proximity.target_element = 'FACES'
    connect(targets.outputs[0], proximity.inputs[0])
    falloff = node('ShaderNodeMapRange')
    falloff.interpolation_type = 'SMOOTHSTEP'
    connect(proximity.outputs['Distance'], falloff.inputs[0])
    falloff.inputs['From Min'].default_value = 0.
    falloff.inputs['From Max'].default_value = 3.*depth
    falloff.inputs['To Min'].default_value = -depth
    falloff.inputs['To Max'].default_value = 0.
    travel = falloff.outputs[0]
    if skin:
        # A sphere of radius d around the vertex cannot intersect the skin
        # before d. Leave margin for interpolation between adjacent vertices.
        face = node('GeometryNodeJoinGeometry')
        for part, material in skin:
            segment = node('GeometryNodeSeparateGeometry')
            segment.domain = 'FACE'
            by_material = node('GeometryNodeMaterialSelection')
            by_material.inputs['Material'].default_value = material
            body = geometry if part == surface else info(part).outputs['Geometry']
            connect(body, segment.inputs['Geometry'])
            connect(by_material.outputs[0], segment.inputs['Selection'])
            connect(segment.outputs['Selection'], face.inputs[0])
        nearest = node('GeometryNodeProximity')
        nearest.target_element = 'FACES'
        connect(face.outputs[0], nearest.inputs[0])
        margin = node('ShaderNodeMath')
        margin.operation = 'MULTIPLY'
        connect(nearest.outputs['Distance'], margin.inputs[0])
        margin.inputs[1].default_value = -.65
        clamp = node('ShaderNodeMath')
        clamp.operation = 'MAXIMUM'
        connect(travel, clamp.inputs[0])
        connect(margin.outputs[0], clamp.inputs[1])
        travel = clamp.outputs[0]
    select = node('GeometryNodeInputNamedAttribute')
    select.data_type = 'BOOLEAN'
    select.inputs['Name'].default_value = mask
    move = node('GeometryNodeSetPosition')
    connect(geometry, move.inputs['Geometry'])
    connect(select.outputs['Attribute'], move.inputs['Selection'])
    connect(vector('SCALE', vector('NORMALIZE', radial), travel), move.inputs['Offset'])
    connect(move.outputs[0], node('NodeGroupOutput').inputs[0])
    surface.modifiers.new('FrameMark · Hair fit', 'NODES').node_group = graph


def attachment(obj, surface, sway, anchors, span, mask, depth):
    # Evaluate on the deformed mesh, including armatures and shape keys.
    # Both objects use the source's local coordinates. No frame handlers.
    graph, node, connect, info, vector = binding_graph('Surface binding')
    source = node('GeometryNodeObjectInfo')
    source.inputs['Object'].default_value = surface
    position = node('GeometryNodeInputPosition').outputs[0]

    def field(name, kind):
        read = node('GeometryNodeInputNamedAttribute')
        read.data_type = kind
        read.inputs['Name'].default_value = name
        return read.outputs['Attribute']

    def corner(i):
        pick = node('GeometryNodeSampleIndex')
        pick.data_type = 'FLOAT_VECTOR'
        pick.domain = 'POINT'
        connect(source.outputs['Geometry'], pick.inputs['Geometry'])
        connect(position, pick.inputs['Value'])
        connect(field('fm_index'+str(i), 'INT'), pick.inputs['Index'])
        return pick.outputs['Value']

    a, b, c = map(corner, range(3))
    u, v = vector('SUBTRACT', b, a), vector('SUBTRACT', c, a)
    normal = vector('NORMALIZE', vector('CROSS_PRODUCT', u, v))
    weights = node('ShaderNodeSeparateXYZ')
    connect(field('fm_anchor', 'FLOAT_VECTOR'), weights.inputs[0])
    point = a
    for axis, weight in zip((u, v), weights.outputs):
        point = vector('ADD', point, vector('SCALE', axis, weight))
    origin = point
    point = vector('ADD', origin, vector('SCALE', normal, weights.outputs[2]))
    if sway:
        # Keep the root fixed; response grows quadratically towards the tip.
        arm = node('ShaderNodeVectorMath')
        arm.operation = 'SUBTRACT'
        connect(point, arm.inputs[0])
        rotation = node('ShaderNodeVectorMath')
        rotation.operation = 'CROSS_PRODUCT'
        connect(arm.outputs[0], rotation.inputs[1])
        drift = node('ShaderNodeVectorMath')
        drift.operation = 'ADD'
        connect(rotation.outputs[0], drift.inputs[0])
        sockets = arm.inputs[1], rotation.inputs[0], drift.inputs[1]
        for socket in sockets:
            socket.default_value = (0., 0., 0.)
        _drivers.append((surface, anchors, span, sway, sockets))
        delta = vector('SCALE', drift.outputs[0], field('fm_flex', 'FLOAT'))
        point = vector('ADD', point, delta)
    move = node('GeometryNodeSetPosition')
    connect(node('NodeGroupInput').outputs[0], move.inputs['Geometry'])
    connect(point, move.inputs['Position'])
    connect(move.outputs[0], node('NodeGroupOutput').inputs[0])
    obj.modifiers.new('FrameMark · Hair', 'NODES').node_group = graph

    def limit(parts):
        targets = node('GeometryNodeJoinGeometry')
        for part in parts:
            connect(info(part).outputs['Geometry'], targets.inputs[0])
        delta = vector('SUBTRACT', point, origin)
        length = node('ShaderNodeVectorMath')
        length.operation = 'LENGTH'
        connect(delta, length.inputs[0])
        ray = node('GeometryNodeRaycast')
        connect(targets.outputs[0], ray.inputs['Target Geometry'])
        connect(origin, ray.inputs['Source Position'])
        connect(delta, ray.inputs['Ray Direction'])
        connect(length.outputs['Value'], ray.inputs['Ray Length'])
        # Stop just before the first hit. The ray is finite, so distant props
        # and hairs already lying against the card cannot shift the root.
        travel = node('ShaderNodeMath')
        travel.operation = 'SUBTRACT'
        connect(ray.outputs['Hit Distance'], travel.inputs[0])
        travel.inputs[1].default_value = .0005*span
        positive = node('ShaderNodeMath')
        positive.operation = 'MAXIMUM'
        positive.inputs[1].default_value = 0.
        connect(travel.outputs[0], positive.inputs[0])
        clipped = vector('SCALE', vector('NORMALIZE', delta), positive.outputs[0])
        switch = node('GeometryNodeSwitch')
        switch.input_type = 'VECTOR'
        connect(ray.outputs['Is Hit'], switch.inputs['Switch'])
        connect(point, switch.inputs['False'])
        connect(vector('ADD', origin, clipped), switch.inputs['True'])
        connect(switch.outputs[0], move.inputs['Position'])

    _bindings.append((surface, limit, mask, depth))


def compress_paint(tree, socket, amount):
    # Soft shoulder for painted streaks on dark hair, in scene-linear RGB.
    # Preserve hue and the separate specular lobes. Skip untextured colours.
    if not amount or not socket.is_linked:
        return
    node, link = tree.nodes.new, tree.links.new
    color = socket.links[0].from_socket
    luminance = node('ShaderNodeRGBToBW')
    link(color, luminance.inputs[0])
    shoulder = node('ShaderNodeMath')
    shoulder.operation = 'MULTIPLY_ADD'
    link(luminance.outputs[0], shoulder.inputs[0])
    shoulder.inputs[1].default_value = 9.
    shoulder.inputs[2].default_value = .55
    gain = node('ShaderNodeMath')
    gain.operation = 'DIVIDE'
    gain.use_clamp = True
    gain.inputs[0].default_value = 1.
    link(shoulder.outputs[0], gain.inputs[1])
    mix = node('ShaderNodeMixRGB')
    mix.blend_type = 'MULTIPLY'
    mix.inputs[0].default_value = amount
    link(color, mix.inputs[1])
    link(gain.outputs[0], mix.inputs[2])
    link(mix.outputs[0], socket)


def fibre_material(bsdf, pigment_strength):
    mat = bpy.data.materials.new('FrameMark · Strands')
    mat.use_nodes = True
    tree = mat.node_tree
    node, connect = tree.nodes.new, tree.links.new
    hair = node('ShaderNodeBsdfHairPrincipled')
    hair.parametrization = 'COLOR'
    hair.inputs['Roughness'].default_value = .39
    base = bsdf.inputs['Base Color']
    hair.inputs['Color'].default_value = base.default_value
    # Follow the colour branch only. Normal and packed maps are not pigment.
    def pigment(socket):
        if not socket.is_linked:
            return None
        src = socket.links[0].from_node
        if src.type == 'TEX_IMAGE':
            return src.image
        for inp in src.inputs:
            if inp.type == 'RGBA' and inp.is_linked:
                image = pigment(inp)
                if image:
                    return image
        return None

    image = pigment(base)
    if image:
        uv = node('ShaderNodeAttribute')
        uv.attribute_name = 'fm_uv'
        sample = node('ShaderNodeTexImage')
        sample.image = image
        connect(uv.outputs['Vector'], sample.inputs['Vector'])
        connect(sample.outputs['Color'], hair.inputs['Color'])
    compress_paint(tree, hair.inputs['Color'], pigment_strength)
    connect(hair.outputs[0], tree.get_output_node('CYCLES').inputs['Surface'])
    return mat


def outline_guides(xyz, uv, normal, tangent, main, span, budget, taper, slot):
    """Place clustered fibres along an open border or the fold of a solid lock."""
    if budget < 1 or not taper:
        return [], {}
    # Detect geometric neighbours even on separate UV islands. A UV seam
    # in the middle of a smooth bang must not sprout an extra silhouette.
    edges = {}
    for f, points in enumerate((xyz/span).round(6).tolist()):
        points = list(map(tuple, points))
        for i in range(3):
            edge = tuple(sorted((points[i-2], points[i-1])))
            edges.setdefault(edge, []).append((f, i))
    axis = main/max(1e-9, np.linalg.norm(main))
    candidates = []
    for pair in edges.values():
        if len(pair) > 2 or (len(pair) == 2 and normal[pair[0][0]] @ normal[pair[1][0]] > .52):
            continue
        best, weight = None, 0.
        for f, i in pair:
            a, b = xyz[f, i-2], xyz[f, i-1]
            width = np.linalg.norm(b-a)
            if width < 1e-6*span:
                continue
            across = (b-a)/width
            out = np.cross(across, normal[f])
            height = (a-xyz[f, i]) @ out
            if height < 1e-5*span:
                continue
            flow = tangent[f]
            if np.linalg.norm(main) > .45:
                flow = .35*flow + .65*axis
            if flow @ out < .22:
                continue
            along = min(.8, max(-.8, flow @ across))
            score = width*(flow @ out)
            if score > weight:
                weight = score
                best = f, i, width, height, across, along
        if best:
            candidates.append((weight, best))
    if not candidates:
        return [], {}
    rng = np.random.default_rng(65011+slot)
    total = sum(w for w, _ in candidates)
    paths, masks = [], {}
    phase = rng.random()
    for weight, (f, i, width, height, across, along) in candidates:
        phase += budget*weight/total
        n = int(phase)
        phase -= n
        if n == 0:
            continue
        # Interpolate the inset and the overhang in the triangle's local
        # basis. Clamp the UV to the card even for a point beyond its edge.
        edge = np.eye(3)[i-1] - np.eye(3)[i-2]
        foot = (xyz[f, i]-xyz[f, i-2]) @ across / width
        outward = np.eye(3)[i-2] + foot*edge - np.eye(3)[i]
        if along**2 < .46:
            masks[f] = max(masks.get(f, (0., 0)), (weight, i))
        curl, freq = rng.uniform(0, 6.28), max(1., width/(span*.007))
        for j in range(n):
            s = (j+rng.random())/n
            cluster = math.sin(s*freq*math.pi+curl)
            base = np.eye(3)[i-2]+s*edge
            inset = min(.78*height, .018*span)
            reach = min(1.45*height, span*taper*(.006+.003*cluster)*rng.uniform(.36, 1.6))
            sweep = along + .22*cluster + rng.normal(0., .055)
            radius = span*rng.uniform(.00013, .00032)
            for t in (0., .19, .36, .5, .68, .86, 1.):
                travel = (2*t-1)*(inset if t < .5 else reach)
                bary = base+travel/height*outward+travel*sweep/width*edge
                if t < .5:
                    bary = np.maximum(bary, 0.)
                    bary /= bary.sum()
                shade = bary if t < .5 else base
                lift = (.00046*span*(1.+.45*cluster)*math.sin(2.2*t)
                        + reach*.14*t*t - radius*.45)
                paths.append((f, bary[1], bary[2], lift, radius*(1-.97*t**2), *(shade @ uv[f])))
    return paths, masks


def feather_edges(mesh, loops, masks, taper, xyz, span):
    # Compute a continuous rest-space field on the welded outline. A single
    # isolated triangle mask creates notches wherever its diagonal terminates.
    points, indices = np.unique((xyz.reshape(-1, 3)/span).round(6), axis=0, return_inverse=True)
    indices = indices.reshape(-1, 3)
    edge = np.zeros(len(points), bool)
    for f, (_, i) in masks.items():
        edge[indices[f, [i-2, i-1]]] = True
    src, dst = indices.ravel(), indices[:, [1, 2, 0]].ravel()
    distance = np.linalg.norm(points[src]-points[dst], axis=1)
    limit = .006*taper
    falloff = np.full(len(points), np.inf)
    falloff[edge] = 0.
    for _ in range(3):
        np.minimum.at(falloff, dst, falloff[src]+distance)
        np.minimum.at(falloff, src, falloff[dst]+distance)
    # Negative values push the fade up to the border of large polygons.
    weight = np.maximum(-20., 1.-falloff/limit)
    attr = mesh.attributes.get('fm_fringe') or mesh.attributes.new('fm_fringe', 'FLOAT', 'CORNER')
    values = np.empty(len(mesh.loops), np.float32)
    attr.data.foreach_get('value', values)
    values[loops] = weight[indices]
    attr.data.foreach_set('value', values)


def soften_cards(bsdf, signal, taper):
    graph = bsdf.id_data
    node, link = graph.nodes.new, graph.links.new
    field = node('ShaderNodeAttribute')
    field.attribute_name = 'fm_fringe'
    def op(name, first, second):
        n = node('ShaderNodeMath')
        n.operation = name
        link(first, n.inputs[0])
        if isinstance(second, float):
            n.inputs[1].default_value = second
        else:
            link(second, n.inputs[1])
        return n.outputs[0]

    noise = op('MULTIPLY', op('SUBTRACT', signal, .5), 1.7) if signal else 0.
    rim = op('MAXIMUM', field.outputs['Fac'], 0.)
    cut = op('MULTIPLY', op('ADD', rim, noise), op('MINIMUM', op('MULTIPLY', rim, 5.), 1.))
    alpha = bsdf.inputs['Alpha']
    coverage = op('SUBTRACT', op('MULTIPLY', cut, -.46*taper), -1.)
    coverage.node.use_clamp = True
    original = alpha.links[0].from_socket if alpha.is_linked else float(alpha.default_value)
    link(op('MULTIPLY', coverage, original), alpha)


def grow(part, slot, bsdf, controls, count):
    mesh = part.data
    if not count or not mesh.uv_layers:
        return 0
    # Parameterize each triangle independently. Weld only matching UV and
    # spatial edges, since GLB can have three separate vertices per face.
    faces = [f for f in mesh.loop_triangles if f.material_index == slot and f.area > 0]
    if not faces:
        return 0
    ids = np.array([f.vertices[:] for f in faces], dtype=np.int32)
    coords = np.empty(len(mesh.vertices)*3, np.float32)
    mesh.vertices.foreach_get('co', coords)
    xyz = coords.reshape(-1, 3)[ids].astype(float)
    uv = np.empty(len(mesh.loops)*2, np.float32)
    mesh.uv_layers[0].data.foreach_get('uv', uv)
    uv = uv.reshape(-1, 2)[[f.loops[:] for f in faces]].astype(float)
    basis = (uv[:, 1:] - uv[:, :1]).transpose(0, 2, 1)
    valid = np.abs(np.linalg.det(basis)) > 1e-12
    if not np.any(valid):
        return 0
    xyz, uv, ids = xyz[valid], uv[valid], ids[valid]
    inverse = np.linalg.inv(basis[valid])
    sides = xyz[:, 1:] - xyz[:, :1]
    normal = np.cross(sides[:, 0], sides[:, 1])
    area = np.linalg.norm(normal, axis=1)
    normal /= area[:, None]
    span = np.ptp(xyz.reshape(-1, 3), axis=0).max()
    keys = np.concatenate([xyz/span, uv], axis=2).round(6).tolist()
    edges, adjacent = {}, {}
    for f, points in enumerate(keys):
        points = list(map(tuple, points))
        for i in range(3):
            pair = (points[i-2], points[i-1])
            other = edges.get(pair[::-1])
            if other is not None and normal[f] @ normal[other[0]] > .4:
                adjacent[f, i] = other
                adjacent[other] = (f, i)
            else:
                edges[pair] = (f, i)

    rng = np.random.default_rng(7193 + slot)
    paths = []
    direction = math.radians(controls['flow'])
    # Atlas islands can be rotated relative to their neighbours. For a
    # coherent groom only, suppress transverse tufts that would cross it.
    slope = inverse @ np.array([-math.cos(direction), -math.sin(direction)])
    tangent = (sides * slope[:, :, None]).sum(axis=1)
    tangent /= np.maximum(1e-12, np.linalg.norm(tangent, axis=1, keepdims=True))
    main = np.average(tangent, weights=area, axis=0)
    coherence = np.linalg.norm(main)
    alignment = (tangent @ main)/coherence if coherence > .45 else np.ones(len(ids))
    taper = controls.get('taper', 0.)
    if taper:
        paths, masks = outline_guides(xyz, uv, normal, tangent, main, span, int(.48*count), taper, slot)
        if masks:
            loops = np.array([f.loops[:] for f in faces])[valid]
            feather_edges(mesh, loops, masks, taper, xyz, span)
    for face in rng.choice(len(ids), count-len(paths)//7, p=area/area.sum()):
        # Follow a continuous UV streamline across the original triangles.
        angle = direction + rng.normal(0, .045)
        ray = np.array([-math.cos(angle), -math.sin(angle)])
        w = rng.dirichlet((1, 1, 1))
        guide = [(face, w, 0.)]
        length = 0.
        goal = span * rng.uniform(.035, .136)
        for _ in range(32):
            if alignment[face] < .55:
                break
            du, dv = inverse[face] @ ray
            velocity = np.array([-du-dv, du, dv])
            speed = np.linalg.norm(velocity @ xyz[face])
            if speed < 1e-10:
                break
            step = np.divide(-w, velocity, where=velocity < -1e-10, out=np.full(3, np.inf))
            i = int(step.argmin())
            distance = min(goal-length, step[i]*speed)
            if distance <= 1e-8*span:
                break
            length += distance
            end = w + velocity*(distance/speed)
            guide.append((face, end, length))
            if length >= goal-1e-8*span or (face, i) not in adjacent:
                break
            face, j = adjacent[face, i]
            w = np.zeros(3)
            w[j-1], w[j-2] = end[i-2], end[i-1]
            guide.append((face, w, length))
        if length < .009*span:
            continue
        # Small tapered overhang at open edges; keep pigment inside the UV
        # island even when the very last control point leaves the mesh.
        overhang = min(length*.16, span*rng.uniform(.002, .012), goal-length)
        # Keep the root embedded. Only a small minority lift off the card.
        lift = min(.12*length, span*controls.get('lift', 1.05)*.01*rng.uniform(.18, 1.)**2)
        radius = span*.00024*rng.uniform(.55, 1.1)
        k = 0
        for t in (0., .14, .31, .5, .69, .86, 1.):
            while k+3 < len(guide) and guide[k+1][2] < t*length:
                k += 2
            f, start, low = guide[k]
            _, end, high = guide[k+1]
            bary = start + (end-start)*((t*length-low)/(high-low))
            offset = lift*math.sin(t*2.43) + radius*(min(1., t*9)-.4)
            colour = bary @ uv[f]
            if t == 1. and overhang > 0:
                bary += (end-start)*min(1., overhang/(high-low))
            paths.append((f, bary[1], bary[2], offset, radius*(1-.96*t*t), *colour))
    if not paths:
        return 0
    values = np.asarray(paths, dtype=np.float32)
    hair = bpy.data.hair_curves.new('FrameMark · Flyaways')
    hair.add_curves([7]*(len(values)//7))

    def attribute(name, kind, data):
        field = hair.attributes.get(name) or hair.attributes.new(name, kind, 'POINT')
        field.data.foreach_set('vector' if kind == 'FLOAT_VECTOR' else 'value', data.flatten())

    corners = ids[values[:, 0].astype(int)]
    for i in range(3):
        attribute('fm_index'+str(i), 'INT', corners[:, i])
    attribute('fm_anchor', 'FLOAT_VECTOR', values[:, 1:4])
    attribute('fm_uv', 'FLOAT_VECTOR', np.pad(values[:, 5:7], ((0, 0), (0, 1))))
    attribute('radius', 'FLOAT', values[:, 4])
    hair.materials.append(fibre_material(bsdf, controls.get('pigment', 0.)))
    obj = bpy.data.objects.new(hair.name, hair)
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = part
    sway = controls.get('sway', 0.)
    if sway:
        ramp = np.square(np.linspace(0., 1., 7))
        roots = corners[::7, 0]
        flex = np.random.default_rng(1357+slot).uniform(.38, 1., len(roots))
        attribute('fm_flex', 'FLOAT', np.outer(flex, ramp).astype(np.float32))
    anchors = np.unique(corners[::7, 0])
    indices = np.linspace(0, len(anchors)-1, min(48, len(anchors)), dtype=int)
    depth = span * controls.get('fit', 0.) * .01
    mask = None
    if depth:
        selected = np.zeros(len(mesh.vertices), dtype=bool)
        selected[ids.ravel()] = True
        other = [v for f in mesh.polygons if f.material_index != slot for v in f.vertices]
        selected[other] = False
        attr = mesh.attributes.new('fm_fit', 'BOOLEAN', 'POINT')
        attr.data.foreach_set('value', selected)
        mask = attr.name
    attachment(obj, part, sway, anchors[indices].tolist(), span, mask, depth)
    return len(values)//7


def skin_mask(mesh, slot):
    """Smoothed changes of surface normal in rest space, welded across UV seams."""
    faces = [f.vertices[:] for f in mesh.loop_triangles if f.material_index == slot and f.area > 0]
    if not faces:
        return
    coords = np.empty(len(mesh.vertices)*3, np.float32)
    mesh.vertices.foreach_get('co', coords)
    vertices, original = np.unique(np.asarray(faces), return_inverse=True)
    xyz, weld = np.unique(coords.reshape(-1, 3)[vertices], axis=0, return_inverse=True)
    weld = weld.ravel()
    tri = weld[original].reshape(-1, 3)
    a, b, c = xyz[tri].transpose(1, 0, 2)
    normal = np.cross(b-a, c-a)
    normal /= np.maximum(1e-16, np.linalg.norm(normal, axis=1, keepdims=True))
    sums = np.zeros_like(xyz)
    for column in tri.T:
        np.add.at(sums, column, normal)
    sums /= np.maximum(1e-12, np.linalg.norm(sums, axis=1, keepdims=True))
    src = tri.ravel()
    dst = tri[:, [1, 2, 0]].ravel()
    weight = np.bincount(src)
    delta = np.minimum(.6, np.linalg.norm(sums[src]-sums[dst], axis=1))
    value = np.bincount(src, delta)/weight
    for _ in range(4):
        value = .5*value + .25*(np.bincount(src, value[dst])+np.bincount(dst, value[src]))/weight
    # Keep broad planar regions neutral. Avoid emphasizing tiny mesh seams.
    values = np.clip((value-.045)/.27, 0., 1.)
    attribute = mesh.attributes.get('fm_skin') or mesh.attributes.new('fm_skin', 'FLOAT', 'POINT')
    mask = np.empty(len(mesh.vertices), np.float32)
    attribute.data.foreach_get('value', mask)
    mask[vertices] = values[weld]
    attribute.data.foreach_set('value', mask)


def skin_response(bsdf, rule, uv):
    graph = bsdf.id_data
    node, link = graph.nodes.new, graph.links.new
    region = node('ShaderNodeAttribute')
    region.attribute_name = 'fm_skin'
    grain = node('ShaderNodeTexNoise')
    link(uv, grain.inputs['Vector'])
    grain.inputs['Scale'].default_value = 62.
    grain.inputs['Detail'].default_value = 2.

    def remap(value, scale, bias):
        op = node('ShaderNodeMath')
        op.operation = 'MULTIPLY_ADD'
        link(value, op.inputs[0])
        op.inputs[1].default_value = scale
        op.inputs[2].default_value = bias
        return op.outputs[0]

    strength = rule['portrait']['zones']
    mask = remap(region.outputs['Fac'], strength, 0.)
    for name, scale, bias in (('Subsurface Scale', .85, 1.), ('Coat Weight', .8, 1.),
                              ('Coat Roughness', -.22, 1.)):
        socket = bsdf.inputs[name]
        if not socket.is_linked:
            link(remap(mask, scale*socket.default_value, bias*socket.default_value), socket)
    colour = bsdf.inputs['Base Color']
    for factor, tint in ((mask, (1.095, .78, .73, 1.)),
                         (remap(grain.outputs['Fac'], strength, -.5*strength), (1.09, .91, .89, 1.))):
        mix = node('ShaderNodeMixRGB')
        mix.blend_type = 'MULTIPLY'
        link(factor, mix.inputs[0])
        mix.inputs[2].default_value = tint
        if colour.is_linked:
            link(colour.links[0].from_socket, mix.inputs[1])
        else:
            mix.inputs[1].default_value = colour.default_value
        link(mix.outputs[0], colour)
