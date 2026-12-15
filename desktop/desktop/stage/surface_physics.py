"""Post-deformation contact fields. All distances in the graph are metres."""
import bpy
import numpy as np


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


class Field:
    """Build fields on an evaluated mesh or on its already attached curves."""
    def __init__(self, obj):
        self.obj = obj
        self.graph, self.node, self.link, self.info, self.vec = binding_graph('Surface physics')
        self.geometry = self.node('NodeGroupInput').outputs[0]
        self.position = self.node('GeometryNodeInputPosition').outputs[0]
        self.normal = self.node('GeometryNodeInputNormal').outputs[0]
        # The body uses relative coordinates. Scale both sides into the same
        # metric basis, including animated scale inherited from the stage root.
        own = self.node('GeometryNodeObjectInfo')
        self.link(self.node('GeometryNodeSelfObject').outputs[0], own.inputs['Object'])
        self.scale = self.vec('ABSOLUTE', own.outputs['Scale'])
        self.metric = self.vec('MULTIPLY', self.position, self.scale)

    def feed(self, value, socket):
        if isinstance(value, bpy.types.NodeSocket):
            self.link(value, socket)
        else:
            socket.default_value = value

    def math(self, op, a, b=None):
        calc = self.node('ShaderNodeMath')
        calc.operation = op
        self.feed(a, calc.inputs[0])
        if b is not None:
            self.feed(b, calc.inputs[1])
        return calc.outputs[0]

    def measure(self, op, a, b=None):
        calc = self.node('ShaderNodeVectorMath')
        calc.operation = op
        self.link(a, calc.inputs[0])
        if b is not None:
            self.link(b, calc.inputs[1])
        return calc.outputs['Value']

    def ramp(self, value, start, end):
        n = self.node('ShaderNodeMapRange')
        n.interpolation_type = 'SMOOTHSTEP'
        self.link(value, n.inputs['Value'])
        n.inputs['From Min'].default_value = start
        n.inputs['From Max'].default_value = end
        return n.outputs[0]

    def read(self, name, kind):
        attr = self.node('GeometryNodeInputNamedAttribute')
        attr.data_type = kind
        attr.inputs['Name'].default_value = name
        return attr.outputs['Attribute']

    def on(self, field, domain, kind='FLOAT'):
        convert = self.node('GeometryNodeFieldOnDomain')
        convert.data_type, convert.domain = kind, domain
        self.link(field, convert.inputs['Value'])
        return convert.outputs[0]

    def point_at(self, field, index):
        pick = self.node('GeometryNodeFieldAtIndex')
        pick.data_type, pick.domain = 'FLOAT_VECTOR', 'POINT'
        self.link(index, pick.inputs['Index'])
        self.link(field, pick.inputs['Value'])
        return pick.outputs['Value']

    def materials(self, materials):
        selected = None
        for mat in materials:
            node = self.node('GeometryNodeMaterialSelection')
            node.inputs['Material'].default_value = mat
            hit = node.outputs[0]
            if selected is not None:
                either = self.node('FunctionNodeBooleanMath')
                either.operation = 'OR'
                self.link(selected, either.inputs[0])
                self.link(hit, either.inputs[1])
                hit = either.outputs[0]
            selected = hit
        return selected

    def mask(self, materials):
        # A shared boundary belongs to the original, unmodified geometry.
        if len(materials) == len(self.obj.data.materials):
            return 1
        fraction = self.on(self.on(self.materials(materials), 'FACE'), 'POINT')
        return self.math('GREATER_THAN', fraction, .9999)

    def obstacles(self, parts):
        join = self.node('GeometryNodeJoinGeometry')
        for part, materials in parts:
            geo = self.geometry if part == self.obj else self.info(part).outputs['Geometry']
            if len(materials) != len(part.data.materials):
                subset = self.node('GeometryNodeSeparateGeometry')
                subset.domain = 'FACE'
                self.link(geo, subset.inputs['Geometry'])
                self.link(self.materials(materials), subset.inputs['Selection'])
                geo = subset.outputs['Selection']
            self.link(geo, join.inputs[0])
        scaled = self.node('GeometryNodeTransform')
        self.link(join.outputs[0], scaled.inputs['Geometry'])
        self.link(self.scale, scaled.inputs['Scale'])
        return scaled.outputs[0]

    def contact(self, point, body, gap, reach):
        # Proximity alone is unsigned. Sample an outward surface normal at
        # the closest triangle to distinguish penetrations from free space.
        close = self.node('GeometryNodeProximity')
        close.target_element = 'FACES'
        self.link(body, close.inputs['Geometry'])
        self.link(point, close.inputs['Sample Position'])
        sample = self.node('GeometryNodeSampleNearestSurface')
        sample.data_type = 'FLOAT_VECTOR'
        self.link(body, sample.inputs['Mesh'])
        self.link(self.normal, sample.inputs['Value'])
        # Start the normal lookup on the nearest triangle. Searching again
        # from a distant point would traverse large parts of the same BVH.
        self.link(close.outputs['Position'], sample.inputs['Sample Position'])
        normal = self.vec('NORMALIZE', sample.outputs['Value'])
        signed = self.measure('DOT_PRODUCT', self.vec('SUBTRACT', point, close.outputs['Position']), normal)
        correction = self.math('MAXIMUM', 0., self.math('SUBTRACT', gap, signed))
        # Preserve the entire requested clearance band, then fade out on
        # the far side. A hard cut at the limit can pop on a moving rig.
        weight = self.ramp(close.outputs['Distance'], 1.5*reach, reach)
        distance = self.math('MULTIPLY', weight, self.math('MINIMUM', correction, reach))
        self.contact_normal = normal
        self.contact_slack = self.math('MAXIMUM', 0., self.math('SUBTRACT', self.math('ADD', signed, distance), gap))
        return self.vec('ADD', point, self.vec('SCALE', normal, distance))

    def segment(self, point, body, gap):
        # Check *along* the spline as well as its control points. A chord can
        # cut through a thin obstacle even if both endpoints are outside.
        previous = self.node('GeometryNodeOffsetPointInCurve')
        self.link(self.node('GeometryNodeInputIndex').outputs[0], previous.inputs['Point Index'])
        previous.inputs['Offset'].default_value = -1
        start = self.point_at(point, previous.outputs['Point Index'])
        delta = self.vec('SUBTRACT', point, start)
        ray = self.node('GeometryNodeRaycast')
        self.link(body, ray.inputs['Target Geometry'])
        self.link(start, ray.inputs['Source Position'])
        self.link(delta, ray.inputs['Ray Direction'])
        self.link(self.measure('LENGTH', delta), ray.inputs['Ray Length'])
        hit = self.node('FunctionNodeBooleanMath')
        hit.operation = 'AND'
        self.link(previous.outputs['Is Valid Offset'], hit.inputs[0])
        self.link(ray.outputs['Is Hit'], hit.inputs[1])
        # Retain tangential travel. Only remove motion into the contact plane.
        normal = ray.outputs['Hit Normal']
        remainder = self.vec('SUBTRACT', point, ray.outputs['Hit Position'])
        along = self.measure('DOT_PRODUCT', remainder, normal)
        travel = self.math('MAXIMUM', 0., self.math('SUBTRACT', gap, along))
        projected = self.vec('ADD', point, self.vec('SCALE', normal, travel))
        switch = self.node('GeometryNodeSwitch')
        switch.input_type = 'VECTOR'
        self.link(hit.outputs[0], switch.inputs['Switch'])
        self.link(point, switch.inputs['False'])
        self.link(projected, switch.inputs['True'])
        # The first control point stays locked to the corrected source card.
        root = self.node('GeometryNodeSwitch')
        root.input_type = 'VECTOR'
        self.link(previous.outputs['Is Valid Offset'], root.inputs['Switch'])
        self.link(self.metric, root.inputs['False'])
        self.link(switch.outputs[0], root.inputs['True'])
        return root.outputs[0]

    def wrinkle(self, config):
        """Convert directional edge shortening to rest-locked, band-limited folds."""
        mesh = self.obj.data
        rest = mesh.attributes.new('fm_cloth_rest', 'FLOAT_VECTOR', 'POINT')
        coords = np.empty(3*len(mesh.vertices), dtype=np.float32)
        mesh.vertices.foreach_get('co', coords)
        rest.data.foreach_set('vector', coords)
        origin = self.vec('MULTIPLY', self.read(rest.name, 'FLOAT_VECTOR'), self.scale)
        edge = self.node('GeometryNodeInputMeshEdgeVertices')
        ids = [edge.outputs['Vertex Index '+str(i)] for i in (1, 2)]
        a, b = [self.point_at(origin, i) for i in ids]
        edge_vector = self.vec('SUBTRACT', a, b)
        length = self.measure('LENGTH', edge_vector)
        current = self.measure('DISTANCE', *[self.point_at(self.metric, i) for i in ids])
        rest_length = self.math('MAXIMUM', 1e-7, length)
        compress = self.math('DIVIDE', self.math('SUBTRACT', length, current), rest_length)
        wave = config['wavelength']*.001
        # No displacement on a rigid transformation, stretched edges, or a
        # mesh too coarse to resolve the requested wavelength.
        amount = self.math('MULTIPLY', self.ramp(compress, .003, .18), self.ramp(length, .46*wave, .19*wave))
        axis = self.vec('NORMALIZE', edge_vector)
        weight = self.vec('SCALE', self.vec('MULTIPLY', axis, axis), amount)
        smooth = self.node('GeometryNodeBlurAttribute')
        smooth.data_type = 'FLOAT_VECTOR'
        self.link(self.on(weight, 'EDGE', 'FLOAT_VECTOR'), smooth.inputs['Value'])
        smooth.inputs['Iterations'].default_value = 2
        phase = self.vec('SCALE', origin, self.constant(6.28318530718/wave))
        signal = self.measure('DOT_PRODUCT', self.vec('SINE', phase), smooth.outputs['Value'])
        offset = self.math('MULTIPLY', config['wrinkle']*.12*wave, signal)
        normal = self.vec('NORMALIZE', self.vec('DIVIDE', self.normal, self.scale))
        return self.vec('SCALE', normal, offset)

    def relieve(self, point, attr, cap):
        # Preserve the same support zone throughout the shot. Relax only
        # tangled vertices and saturate the displacement in physical units.
        if hasattr(self, 'contact_normal'):
            # Blur requests its input on every neighbour. Materialize all three
            # fields together so the body BVH is queried once per point.
            cache = self.node('GeometryNodeCaptureAttribute')
            cache.domain = 'POINT'
            self.link(self.geometry, cache.inputs['Geometry'])
            for name, kind, value in [('Corrected', 'VECTOR', point),
                                      ('Axis', 'VECTOR', self.contact_normal),
                                      ('Slack', 'FLOAT', self.contact_slack)]:
                cache.capture_items.new(kind, name)
                self.link(value, cache.inputs[name])
            self.geometry = cache.outputs['Geometry']
            point = cache.outputs['Corrected']
            self.contact_normal, self.contact_slack = cache.outputs['Axis'], cache.outputs['Slack']
        smooth = self.node('GeometryNodeBlurAttribute')
        smooth.data_type = 'FLOAT_VECTOR'
        self.link(point, smooth.inputs['Value'])
        smooth.inputs['Iterations'].default_value = 3
        delta = self.vec('SUBTRACT', smooth.outputs['Value'], point)
        d2 = self.measure('DOT_PRODUCT', delta, delta)
        length = self.math('SQRT', self.math('ADD', d2, cap*cap))
        scale = self.math('MULTIPLY', self.read(attr, 'FLOAT'), self.math('DIVIDE', cap, length))
        move = self.vec('SCALE', delta, scale)
        if hasattr(self, 'contact_normal'):
            inward = self.measure('DOT_PRODUCT', move, self.contact_normal)
            loss = self.math('MINIMUM', 0., self.math('ADD', inward, self.contact_slack))
            move = self.vec('SUBTRACT', move, self.vec('SCALE', self.contact_normal, loss))
        return self.vec('ADD', point, move)

    def constant(self, value):
        n = self.node('ShaderNodeValue')
        n.outputs[0].default_value = value
        return n.outputs[0]

    def commit(self, metric, mask=None):
        move = self.node('GeometryNodeSetPosition')
        self.link(self.geometry, move.inputs['Geometry'])
        if mask is not None:
            self.feed(mask, move.inputs['Selection'])
        self.link(self.vec('DIVIDE', metric, self.scale), move.inputs['Position'])
        self.link(move.outputs[0], self.node('NodeGroupOutput').inputs[0])
        modifier = self.obj.modifiers.new('FrameMark · Surface physics', 'NODES')
        modifier.node_group = self.graph
        # Collision and wrinkle fields are final output corrections. The
        # dependency graph used for pre-roll must not evaluate them again.
        modifier.show_viewport = False
        modifier.show_render = True


_pending = []
_dynamics = []


def register(objects, config, rig=None):
    roles = {'FrameMarkSlot_'+str(i): key for key in ('skin', 'hair', 'cloth') for i in config[key]}
    for role in ('follow', 'anchors'):
        roles.update({'FrameMarkSlot_'+str(i): role for i in config.get('drape', {}).get(role, [])})
    found, bodies, targets, followers, anchors = set(), [], [], [], []
    for obj in sorted(objects, key=lambda ob: ob.name):
        if obj.type != 'MESH':
            continue
        sets = {key: [] for key in ('skin', 'hair', 'cloth', 'follow', 'anchors')}
        for material in obj.data.materials:
            if not material:
                continue
            name = material.name.split('.')[0]
            if name in roles:
                found.add(name)
                sets[roles[name]].append(material)
        if sets['skin']:
            bodies.append((obj, sets['skin']))
        if sets['hair'] or sets['cloth']:
            targets.append((obj, sets['hair'], sets['cloth']))
        if sets['follow']:
            followers.append((obj, sets['follow']))
        if sets['anchors']:
            anchors.append((obj, sets['anchors']))
    if set(roles) != found:
        raise ValueError('表面物理槽缺少网格 ' + ', '.join(sorted(set(roles)-found)))
    _pending.append((config, bodies, targets))
    if config.get('drape') or config.get('fibreDynamics') or config.get('lockDynamics'):
        _dynamics.append((config, targets, followers, anchors, bodies, rig))


def initial_pose(scene, spec):
    # With no shutter or temporal guides, frame one is the authored pose.
    # Produce it directly, then solve before requesting any later pose.
    d = spec.get('delivery') or {}
    return (d and spec['end'] > 0 and not scene.render.use_motion_blur
            and not any(d.get(k) for k in ('master', 'still', 'only', 'temporal', 'outputRange'))
            and d.get('sampling') != 'neural' and 'stillFrame' not in spec and not spec.get('preroll')
            and not spec.get('clothLead') and d.get('filmFilter') not in ('guided', 'transport')
            and not any(m.type == 'CLOTH' for ob in scene.objects for m in ob.modifiers)
            and all(not {o for o, _ in body}.intersection(o for o, _, _ in targets)
                    for _, body, targets in _pending))


def assemble(scene, spec=None, root=None, deferred=None):
    stats = dict(surfaceMeshes=0, wrinkleMeshes=0, contactStrands=0)
    projected = set()
    delay = False
    if _dynamics:
        from deformation import Actor, bake
        actors = [Actor(spec, projected, *item) for item in _dynamics]
        _dynamics.clear()
        delay = deferred is not None and initial_pose(scene, spec) and not (root/'motion.json').exists()
        if not delay:
            stats.update(bake(scene, spec, root, actors))
    cacheable = []
    for config, bodies, targets in _pending:
        # Only matching view/render stacks with fixed topology can share samples.
        parts = {part for part, _ in bodies} | {ob for ob, _, _ in targets}
        reuse = (config.get('drape') or config.get('fibreDynamics')) and all(
            m.type in ('ARMATURE', 'NODES', 'COLLISION') and m.show_render == m.show_viewport
            for part in parts for m in part.modifiers)
        gap, reach = .001*config['gap'], .001*config['reach']
        # If several mixed meshes contain both skin and moving panels, reading
        # each other's final geometry would create a depsgraph cycle.
        moving = {ob for ob, _, _ in targets}
        if sum(ob in moving for ob, _ in bodies) > 1:
            for i, (ob, materials) in enumerate(bodies):
                if ob in moving:
                    proxy = ob.copy()
                    proxy.hide_render = True
                    scene.collection.objects.link(proxy)
                    bodies[i] = (proxy, materials)
        for ob, hair, cloth in targets:
            field = Field(ob)
            point = field.metric
            if cloth and config['wrinkle']:
                fold = field.wrinkle(config)
                if hair:
                    fold = field.vec('SCALE', fold, field.mask(cloth))
                point = field.vec('ADD', point, fold)
                stats['wrinkleMeshes'] += 1
            if bodies and (delay or ob not in projected):
                point = field.contact(point, field.obstacles(bodies), gap, reach)
            layer = (config.get('drape') or {}).get('selfCollision')
            if cloth and layer:
                from garment_motion import fold_mask
                if attr := fold_mask(ob, cloth):
                    point = field.relieve(point, attr, .004*layer['thickness'])
            mask = field.mask(hair+cloth)
            for modifier in ob.modifiers:
                if modifier.type == 'CLOTH' and modifier.settings.vertex_group_mass:
                    pinned = field.read(modifier.settings.vertex_group_mass, 'FLOAT')
                    mask = field.math('MULTIPLY', mask, field.math('LESS_THAN', pinned, .5))
            if delay or ob not in projected:
                field.commit(point, mask)
                if reuse and ob not in projected:
                    cacheable.append(ob)
            stats['surfaceMeshes'] += 1
            if not hair or not bodies or not config['strands']:
                continue
            for child in ob.children:
                if child.type != 'CURVES' or child.get('fm_contact_slot') not in config['hair']:
                    continue
                curve = Field(child)
                body = curve.obstacles(bodies)
                radius = curve.node('GeometryNodeInputRadius').outputs[0]
                scaled = curve.measure('LENGTH', curve.vec('MULTIPLY', curve.scale, curve.normal))
                margin = curve.math('ADD', gap, curve.math('MULTIPLY', radius, scaled))
                corrected = curve.contact(curve.metric, body, margin, reach)
                curve.commit(curve.segment(corrected, body, margin))
                stats['contactStrands'] += len(child.data.curves)
    _pending.clear()
    if delay:
        from motion_stream import MotionStream
        stream = MotionStream(scene, root, spec, actors)

        prime = [a.fibre_contacts for a in actors if a.fibre_contacts]
        if prime:
            scene.frame_set(1)
            for fine in prime:
                fine.prime(bpy.context.evaluated_depsgraph_get())

        def remaining(frame):
            while prime:
                prime.pop().clear_prime()
            for obj in projected:
                obj.modifiers.remove(obj.modifiers['FrameMark · Surface physics'])
            projected.clear()
            return stream.ensure(frame)
        deferred.append(remaining)
        stats['deferredPhysics'] = True
    elif cacheable and not stats.get('streamedPhysics'):
        from deformation import cache_contacts
        stats.update(cache_contacts(scene, spec, root, cacheable))
    return stats if stats['surfaceMeshes'] else None
