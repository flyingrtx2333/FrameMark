"""Pinned, surface-relative curve motion. Shared drivers keep key counts independent of strand count."""
import math

import bpy
import numpy as np

_drivers = []


def root_attributes(attribute, coords, corners, values, span):
    # Phase follows a rest-space root across UV islands and resampling.
    base, b, c = coords.reshape(-1, 3)[corners[::7]].transpose(1, 0, 2)
    roots = base + (b-base)*values[::7, 1:2] + (c-base)*values[::7, 2:3]
    phase = (roots-roots.mean(axis=0)) @ np.array([-14., 9., 19.]) / span
    waves = np.column_stack((np.ones(len(phase)), np.cos(phase), np.sin(phase)))
    attribute('fm_root_index', 'INT', np.repeat(np.arange(0, len(values), 7, dtype=np.int32), 7))
    attribute('fm_gust', 'FLOAT_VECTOR', np.repeat(waves.astype(np.float32), 7, axis=0))


def attach_motion(surface, anchors, span, sway, point, field, node, connect, vector, inertial):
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
    flex = field('fm_flex', 'FLOAT')
    if not inertial:
        _drivers.append((surface, anchors, span, sway, sockets, None))
        return vector('ADD', point, vector('SCALE', drift.outputs[0], flex))

    # Evaluate the root in the same deformed coordinate system as the tip.
    sample = node('GeometryNodeFieldAtIndex')
    sample.data_type = 'FLOAT_VECTOR'
    sample.domain = 'POINT'
    connect(point, sample.inputs['Value'])
    connect(field('fm_root_index', 'INT'), sample.inputs['Index'])
    root = sample.outputs['Value']
    chord = vector('SUBTRACT', point, root)
    length = node('ShaderNodeVectorMath')
    length.operation = 'LENGTH'
    connect(chord, length.inputs[0])

    wave = node('ShaderNodeVectorMath')
    wave.operation = 'DOT_PRODUCT'
    connect(field('fm_gust', 'FLOAT_VECTOR'), wave.inputs[0])
    pressure = node('ShaderNodeVectorMath')
    pressure.operation = 'SCALE'
    connect(wave.outputs['Value'], pressure.inputs['Scale'])
    controls = pressure.inputs[0], wave.inputs[1]
    for socket in controls:
        socket.default_value = (0., 0., 0.)
    _drivers.append((surface, anchors, span, sway, sockets, controls))

    # Bound the angular response on short flyaways. Reproject each displaced
    # point onto its root sphere to preserve chord lengths and pin the root.
    # Dividing by the chord with a soft floor keeps tiny strands from flipping.
    floor = node('ShaderNodeMath')
    floor.operation = 'MAXIMUM'
    connect(length.outputs['Value'], floor.inputs[0])
    floor.inputs[1].default_value = span*.04
    inverse = node('ShaderNodeMath')
    inverse.operation = 'DIVIDE'
    inverse.inputs[0].default_value = 1.
    connect(floor.outputs[0], inverse.inputs[1])
    response = vector('ADD', pressure.outputs[0], vector('SCALE', drift.outputs[0], inverse.outputs[0]))
    bent = vector('ADD', vector('NORMALIZE', chord), vector('SCALE', response, flex))
    return vector('ADD', root, vector('SCALE', vector('NORMALIZE', bent), length.outputs['Value']))


def bake_sway(scene, spec):
    drivers = [d for d in _drivers if d[-1] or not spec['delivery'].get('still')]
    if not drivers:
        return
    fps = scene.render.fps/scene.render.fps_base
    start, end = 0, spec['end']+1
    delivery = spec['delivery']
    if delivery.get('filmFilter') in ('guided', 'transport'):
        start, end = delivery.get('outputRange', [start, end])
        start, end = max(0, start-1), min(spec['end']+1, end+1)
        if any((n.get('surfacePhysics') or {}).get('fibreDynamics') for n in spec['shot']['nodes']):
            start = 0
    from cloth_physics import frame_reader, wind_vector
    seek = frame_reader(scene, spec)
    omega, damping = 27., 15.
    time = (np.arange(math.ceil(.44*fps))+.5)/fps
    kernel = -np.exp(-damping*time)*np.sin(omega*time)*fps/omega
    history = [[] for _ in drivers]
    field = spec['shot'].get('windField')
    peak = 0.
    original = scene.frame_current
    try:
        for frame in range(max(0, start-len(kernel)-1), end):
            seek(frame+1)
            graph = bpy.context.evaluated_depsgraph_get()
            for (part, indices, span, amount, sockets, air), sequence in zip(drivers, history):
                evaluated = part.evaluated_get(graph)
                world = np.asarray(evaluated.matrix_world)
                local = np.array([evaluated.data.vertices[j].co[:] for j in indices])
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
                    translation *= amount/(1.+np.linalg.norm(translation)/(.014*span))
                    turn *= amount/(1.+np.linalg.norm(turn)/.028)
                    peak = max(peak, np.linalg.norm(translation)/span)
                if field:
                    wind = np.linalg.pinv(matrix) @ np.asarray(wind_vector(spec, frame))
                    if air:
                        clock = spec['time']
                        seconds = (clock['first']+frame)*clock['ticksPerFrame']/clock['ticksPerSecond']
                        phase = math.tau*field['frequency']*2.3*(seconds+field['phase'])
                        gust = field['gust']*.72
                        weights = (1., gust*math.sin(phase), gust*math.cos(phase))
                        load = amount*wind/(4. + np.linalg.norm(wind))
                        for socket, value in zip(air, (load, weights)):
                            socket.default_value = tuple(value)
                            socket.keyframe_insert('default_value', frame=frame+1)
                    else:
                        translation += amount * span * .012 * wind / (4. + np.linalg.norm(wind))
                for socket, value in zip(sockets, (pivot, turn, translation)):
                    socket.default_value = tuple(value)
                    socket.keyframe_insert('default_value', frame=frame+1)
    finally:
        scene.frame_set(original)
    return round(peak*100., 4)
