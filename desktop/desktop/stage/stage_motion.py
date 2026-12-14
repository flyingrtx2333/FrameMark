"""Convert Y-up baked tracks to Blender transforms, camera optics and lamp keys."""
import math
from mathutils import Matrix, Quaternion


def xyz(p):
    return (p[0], -p[2], p[1])


def matrix(n):
    q = n['q']
    return Matrix.LocRotScale(xyz(n['p']), Quaternion((q[3],q[0],-q[2],q[1])), (n['s'][0],n['s'][2],n['s'][1]))



def animate(spec, nodes, obj):
    shot = spec['shot']
    fill_lamps = {}
    for n in shot['nodes']:
        o, shader = nodes[n['id']]
        if n.get('parent'):
            o.parent = nodes[n['parent']][0]
        poses = spec['motion'][n['id']]
        # A moving object need not invalidate its entire shading graph or light
        # tree every frame. Write constant channels once, even on dense tracks.
        first = poses[0]
        varying = {key for key in first if any(p.get(key) != first[key] for p in poses)}
        flag = n['kind'] == 'area' and n.get('lightMode') == 'flag'
        gain = n.get('reflectionGain')
        fill = None
        if (n['kind'] == 'area' and n.get('lightMode', 'full') == 'full' and not n.get('indirectOnly')
                and gain is not None and 0 < gain < 1):
            # Keep the reflective fraction on a full emitter. The complement
            # only lights non-glossy paths, so diffuse power sums to unity.
            # Both endpoints need only the original light.
            fill = obj(o.name + ' · Non-glossy', o.data.copy())
            fill.parent = o.parent
            fill.visible_transmission = o.visible_transmission
            fill.visible_glossy = False
            fill_lamps[n['id']] = fill
        for f, pose in enumerate(poses, spec['start']+1):
            # Blender cameras and lights look down local -Z. Mesh axes were converted
            # on import, but these native objects still need their local-axis rotation.
            transform = matrix(pose)
            if o.type in ('CAMERA','LIGHT') or flag:
                transform @= Matrix.Rotation(math.pi / 2, 4, 'X')
            if flag:
                transform @= Matrix.Diagonal((pose['size'], n.get('areaHeight', pose['size']), 1, 1))
            o.matrix_basis = transform
            if n['kind'] == 'camera':
                o.data.lens = pose['lens']
                o.data.dof.focus_distance = pose['focus']
                if 'lens' in varying:
                    o.data.keyframe_insert('lens',frame=f)
                if 'focus' in varying:
                    o.data.dof.keyframe_insert('focus_distance',frame=f)
                if 'aperture' in pose:
                    o.data.dof.use_dof = bool(pose['aperture'])
                    o.data.dof.aperture_fstop = max(.1,pose['aperture'])
                    if 'aperture' in varying:
                        o.data.dof.keyframe_insert('use_dof',frame=f)
                        o.data.dof.keyframe_insert('aperture_fstop',frame=f)
            if o.type=='LIGHT':
                o.data.energy = pose['power'] * gain if fill is not None else pose['power']
                if 'power' in varying:
                    o.data.keyframe_insert('energy',frame=f)
                attr = {'area':'size','sun':'angle','spot':'spot_size','point':'shadow_soft_size'}[n['kind']]
                value = pose.get('angle' if n['kind']=='spot' else 'size')
                if value is not None:
                    setattr(o.data,attr,math.radians(value) if n['kind'] in ('spot','sun') else value)
                    if ('angle' if n['kind']=='spot' else 'size') in varying:
                        o.data.keyframe_insert(attr,frame=f)
                if fill is not None:
                    fill.data.energy = pose['power'] * (1 - gain)
                    fill.data.size = o.data.size
                    if 'power' in varying:
                        fill.data.keyframe_insert('energy', frame=f)
                    if 'size' in varying:
                        fill.data.keyframe_insert('size', frame=f)
            if shader:
                for key, socket in [('glow','Emission Strength'),('metal','Metallic'),('rough','Roughness'),('opacity','Alpha')]:
                    if key not in pose or (pose is not first and key not in varying):
                        continue
                    channel = shader.inputs[socket]
                    if channel.is_linked and key in ('metal','rough'):
                        channel = channel.links[0].from_node.inputs[1]
                    channel.default_value = pose[key]
                    if key in varying:
                        channel.keyframe_insert('default_value',frame=f)
            if 'p' in varying:
                o.keyframe_insert('location',frame=f)
            if 'q' in varying or 's' in varying or (flag and 'size' in varying):
                # Negative scales can also change the decomposed rotation.
                o.keyframe_insert('rotation_quaternion',frame=f)
                o.keyframe_insert('scale',frame=f)
        if fill is not None:
            fill.matrix_basis = o.matrix_basis
            if o.animation_data and o.animation_data.action:
                fill.animation_data_create().action = o.animation_data.action
    return fill_lamps


def cut_cameras(scene, spec, nodes):
    for i,cam in enumerate(spec['cameras']):
        if i == 0 or cam!=spec['cameras'][i-1]:
            scene.timeline_markers.new('Cut',frame=scene.frame_start+i).camera = nodes[cam][0]
    scene.camera = nodes[spec['cameras'][0]][0]
