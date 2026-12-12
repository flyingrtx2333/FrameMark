"""FrameMark's headless Blender adapter. The only inputs are local assets and a baked shot."""
import json
import base64
import math
import os
import random
import sys
from collections import Counter
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector, Matrix, Quaternion

root = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
os.chdir(root)
spec = json.loads(Path('shot.json').read_text('utf8'))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def load(filename):
    ext = Path(filename).suffix.lower()
    path = str(root / filename)
    if ext in ('.glb', '.gltf'):
        bpy.ops.import_scene.gltf(filepath=path, import_pack_images=True, merge_vertices=False)
    elif ext == '.bvh':
        scene.render.fps = 30
        bpy.ops.import_anim.bvh(filepath=path, global_scale=.01, use_fps_scale=True,
                                update_scene_duration=True, axis_forward='-Z', axis_up='Y')
    elif ext == '.fbx':
        bpy.ops.import_scene.fbx(filepath=path, use_image_search=False)
    elif ext == '.obj':
        bpy.ops.wm.obj_import(filepath=path)
    else:
        raise ValueError('Unknown format')


if 'convert' in spec:
    load(spec['convert'])
    bpy.ops.export_scene.gltf(filepath=str(root/'model.glb'), export_format='GLB', export_yup=True,
                              export_animations=True, export_skins=True)
    sys.exit(0)

shot = spec['shot']
render = scene.render
render.engine = 'CYCLES'
render.resolution_x, render.resolution_y = spec['resolution']
render.resolution_percentage = 100
render.fps = 30
render.image_settings.file_format = 'PNG'
render.image_settings.color_mode = 'RGB'
render.image_settings.compression = 8
render.use_persistent_data = True
render.use_motion_blur = shot.get('blur', False)
render.motion_blur_shutter = (shot.get('shutter') or 151.2) / 360
scene.frame_start = spec['start'] + 1
scene.frame_end = spec['end'] + 1
scene.cycles.samples = spec['samples']
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 3
scene.cycles.diffuse_bounces = 1
scene.cycles.glossy_bounces = 2
scene.cycles.sample_clamp_indirect = 4
profile = spec.get('profile', 'standard')
cinema = profile == 'cinema'
if profile in ('draft', 'cinema'):
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = .008 if cinema else .09
    scene.cycles.adaptive_min_samples = min(scene.cycles.samples, 12 if cinema else 2)
    scene.cycles.max_bounces = 10 if cinema else 2
    scene.cycles.diffuse_bounces = 4 if cinema else 1
    scene.cycles.glossy_bounces = 5 if cinema else 1
    scene.cycles.transmission_bounces = 8 if cinema else 2
    scene.cycles.volume_bounces = 2 if cinema else 0
    scene.cycles.sample_clamp_indirect = 12 if cinema else 3
sampling = (spec.get('delivery') or {}).get('sampling', 'profile')
if sampling == 'uniform':
    scene.cycles.use_adaptive_sampling = False
elif sampling in ('efficient', 'neural') and profile != 'draft' and spec['samples'] >= 16:
    # The requested samples remain the ceiling on every pixel. Give difficult
    # light transport (lens blur, shutter integration or volumes) a stricter
    # convergence target for the entire shot, including animated apertures.
    difficult = (cinema or render.use_motion_blur or shot.get('volume')
                 or any(n['kind'] == 'smoke' or
                        (n['kind'] == 'camera' and any(p.get('aperture') for p in spec['motion'][n['id']]))
                        for n in shot['nodes']))
    scene.cycles.use_adaptive_sampling = True
    if sampling == 'neural':
        scene.cycles.adaptive_threshold = .014 if difficult else .027
    else:
        scene.cycles.adaptive_threshold = .018 if difficult else .032
    scene.cycles.adaptive_min_samples = 12 if difficult else 8
if sampling == 'neural' or (sampling == 'efficient' and spec['delivery'].get('master')):
    scene.view_layers[0].cycles.pass_debug_sample_count = True
if any(n['kind'] == 'smoke' and n.get('turbulence') for n in shot['nodes']):
    # Limit ray marching through procedural cloud envelopes at landscape scale.
    scene.cycles.volume_max_steps = 256 if cinema else 72
    scene.cycles.volume_step_rate = 1.0 if cinema else 4.0
    if shot.get('fogHeight') and shot.get('fog'):
        # Camera-only haze makes every surface appear potentially emissive
        # to the light tree, which would be rebuilt on every animation frame.
        scene.cycles.use_light_tree = False
scene.view_settings.view_transform = 'AgX'
scene.view_settings.look = 'AgX - Medium High Contrast'
scene.view_settings.exposure = shot.get('exposure', 0)
delivery = spec.get('delivery')
matte = delivery and delivery.get('master') and 'matte' in delivery['passes']
if delivery:
    sys.path.insert(0, str(root))
    import output
    output.configure(scene, delivery)
    if (root/'assets.json').is_file():
        for file, expected in json.loads((root/'assets.json').read_text('utf8')).items():
            if output.digest(root/file) != expected:
                raise ValueError('Asset checksum mismatch: '+file)
prefs = bpy.context.preferences.addons['cycles'].preferences
device = spec['device']
if device != 'CPU':
    prefs.compute_device_type = device
    prefs.refresh_devices()
    for d in prefs.devices:
        d.use = d.type == device
    if not any(d.use for d in prefs.devices):
        raise RuntimeError('No ' + device + ' device')
    scene.cycles.device = 'GPU'
    if device == 'OPTIX':
        scene.cycles.denoiser = 'OPTIX'
        scene.cycles.denoising_use_gpu = True


def rgb(value):
    def linear(v):
        return v/12.92 if v <= .04045 else ((v+.055)/1.055)**2.4
    return [linear(int(value[i:i+2], 16)/255.) for i in (1,3,5)]


def rgba(value):
    return (*rgb(value), 1)


def xyz(p):
    return (p[0], -p[2], p[1])


def obj(name, data=None):
    o = bpy.data.objects.new(name, data)
    scene.collection.objects.link(o)
    o.rotation_mode = 'QUATERNION'
    return o


def matrix(n):
    q = n['q']
    return Matrix.LocRotScale(xyz(n['p']), Quaternion((q[3],q[0],-q[2],q[1])), (n['s'][0],n['s'][2],n['s'][1]))


def tex(name):
    return bpy.data.images.load(str(root / name), check_existing=True)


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


def math_output(graph, name, *args, clamp=False):
    node = graph.nodes.new('ShaderNodeMath')
    node.operation = name
    node.use_clamp = clamp
    for socket, value in zip(node.inputs, args):
        if isinstance(value, (int, float)):
            socket.default_value = value
        else:
            graph.links.new(value, socket)
    return node.outputs[0]


def low_mist(material, height, density):
    # Evaluate per camera sample. A composited depth pass has only one
    # stochastic hit per pixel, which flickers through volumes and defocus.
    if not material.use_nodes:
        return
    graph = material.node_tree
    output = graph.get_output_node('CYCLES')
    if not output or not output.inputs['Surface'].is_linked:
        return
    surface_input = output.inputs['Surface']
    original = surface_input.links[0].from_socket
    position = graph.nodes.new('ShaderNodeNewGeometry')
    separate = graph.nodes.new('ShaderNodeSeparateXYZ')
    graph.links.new(position.outputs['Position'], separate.inputs[0])

    altitude = math_output(graph, 'MULTIPLY_ADD', separate.outputs['Z'], -1 / height, 1, clamp=True)
    depth = graph.nodes.new('ShaderNodeCameraData').outputs['View Distance']
    distance = math_output(graph, 'MULTIPLY', depth, -density)
    air = math_output(graph, 'SUBTRACT', 1, math_output(graph, 'EXPONENT', distance))
    weight = math_output(graph, 'MULTIPLY_ADD', altitude, .84, .16)
    ray = graph.nodes.new('ShaderNodeLightPath').outputs['Is Camera Ray']
    # This extra emission contributes only to camera rays. Skip direct light
    # sampling for opaque surfaces with no authored or animated emission.
    if (original.node.type == 'BSDF_PRINCIPLED' and not graph.animation_data
            and not original.node.inputs['Emission Strength'].is_linked
            and not original.node.inputs['Emission Strength'].default_value):
        material.cycles.emission_sampling = 'NONE'
    emission = graph.nodes.new('ShaderNodeEmission')
    emission.inputs['Color'].default_value = rgba(shot.get('haze', shot['sky']))
    mix = graph.nodes.new('ShaderNodeMixShader')
    amount = math_output(graph, 'MULTIPLY', air, weight)
    graph.links.new(math_output(graph, 'MULTIPLY', ray, amount), mix.inputs[0])
    graph.links.new(original, mix.inputs[1])
    graph.links.new(emission.outputs[0], mix.inputs[2])
    graph.links.new(mix.outputs[0], surface_input)


flat_mist = shot.get('fog') and not shot.get('fogHeight')
if flat_mist or shot.get('bloom'):
    scene.use_nodes = True
    graph = scene.node_tree
    layers = graph.nodes.get('Render Layers')
    image = layers.outputs['Image']
    if flat_mist:
        mix = graph.nodes.new('CompositorNodeMixRGB')
        world.mist_settings.use_mist = True
        world.mist_settings.start = 0
        world.mist_settings.depth = 1 / shot['fog']
        world.mist_settings.falloff = 'LINEAR'
        scene.view_layers[0].use_pass_mist = True
        falloff = graph.nodes.new('CompositorNodeMath')
        falloff.operation = 'MULTIPLY'
        falloff.inputs[1].default_value = .68
        graph.links.new(layers.outputs['Mist'],falloff.inputs[0])
        graph.links.new(falloff.outputs[0], mix.inputs[0])
        graph.links.new(image,mix.inputs[1])
        mix.inputs[2].default_value = rgba(shot.get('haze',shot['sky']))
        image = mix.outputs[0]
    if shot.get('bloom'):
        glow = graph.nodes.new('CompositorNodeGlare')
        glow.glare_type = 'FOG_GLOW'
        glow.quality = 'HIGH' if cinema else 'LOW'
        if 'Threshold' in glow.inputs:
            glow.inputs['Threshold'].default_value = 1.2
            glow.inputs['Strength'].default_value = shot['bloom']
        graph.links.new(image,glow.inputs[0])
        image = glow.outputs[0]
    graph.links.new(image,graph.nodes.get('Composite').inputs[0])


def mesh_object(name, vertices, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    return obj(name, mesh)


def dust_cloud(n):
    # Build a single mesh. Vary the grain radius deterministically so that
    # a still, a resumed frame and a continuous take have the same silhouette.
    grain = bmesh.new()
    bmesh.ops.create_icosphere(grain, subdivisions=1, radius=1)
    grain.verts.index_update()
    offsets = [tuple(v.co) for v in grain.verts]
    triangles = [tuple(v.index for v in f.verts) for f in grain.faces]
    grain.free()
    rng = random.Random(str(n.get('seed', 1)))
    points, faces = [], []
    for p in n['points']:
        i = len(points)
        radius = n['size'] * (.4 + .6 * rng.random())
        points.extend(xyz([p[k] + v[k] * radius / n['s'][k] for k in range(3)]) for v in offsets)
        faces.extend((i+a, i+b, i+c) for a, b, c in triangles)
    return mesh_object(n['name'], points, faces)


def volume_cloud(tree, volume, n):
    # Shape the density in local space so scaling and moving the envelope
    # preserves the plume. Fade at all six faces to avoid box-shaped seams.
    pos = tree.nodes.new('ShaderNodeTexCoord').outputs['Generated']
    distance = tree.nodes.new('ShaderNodeVectorMath')
    distance.operation = 'DISTANCE'
    tree.links.new(pos, distance.inputs[0])
    distance.inputs[1].default_value = (.5, .5, .5)
    edge = math_output(tree, 'MULTIPLY', distance.outputs['Value'], 2, clamp=True)
    fade = math_output(tree, 'SUBTRACT', 1, math_output(tree, 'POWER', edge, 2))
    noise = tree.nodes.new('ShaderNodeTexNoise')
    tree.links.new(pos, noise.inputs['Vector'])
    noise.inputs['Scale'].default_value = n['turbulence']
    noise.inputs['Detail'].default_value = 6
    noise.inputs['Roughness'].default_value = .65
    pattern = math_output(tree, 'SUBTRACT', .53, noise.outputs[0])
    field = math_output(tree, 'MULTIPLY', fade, pattern)
    density = math_output(tree, 'MULTIPLY', field, 8, clamp=True)
    tree.links.new(math_output(tree, 'MULTIPLY', density, n['opacity']), volume.inputs['Density'])
    volume.inputs['Anisotropy'].default_value = .38


tiles = {}
images = {}


def tile_image(idx):
    if idx not in tiles:
        tile = spec['tiles'][idx]
        size = tile['size']
        image = bpy.data.images.new('Surface ' + str(idx), size, size, float_buffer=True)
        lut = [v / 3294.6 if v < 11 else ((v / 255 + .055) / 1.055) ** 2.4 for v in range(256)]
        image.pixels.foreach_set([lut[v] for v in base64.b64decode(tile['pixels'])])
        image.update()
        tiles[idx] = image
    return tiles[idx]


def surface_maps(n, tree, shader):
    paths = {'map': 'Base Color', 'normal': 'Normal', 'metalMap': 'Metallic',
             'roughMap': 'Roughness', 'emissionMap': 'Emission Color', 'occlusionMap': 'Base Color'}
    uv = None
    if n.get('repeat', 1) != 1:
        coords = tree.nodes.new('ShaderNodeTexCoord')
        repeat = tree.nodes.new('ShaderNodeVectorMath')
        repeat.operation = 'SCALE'
        repeat.inputs['Scale'].default_value = n['repeat']
        tree.links.new(coords.outputs['UV'], repeat.inputs[0])
        uv = repeat.outputs[0]
    for key, socket in paths.items():
        generated = key == 'map' and 'tileId' in n
        if not generated and not n.get(key):
            continue
        im = tree.nodes.new('ShaderNodeTexImage')
        if generated:
            im.image = tile_image(n['tileId'])
        else:
            raw = key not in ('map', 'emissionMap')
            ref = (n[key], raw)
            if ref not in images:
                image = bpy.data.images.load(str(root / n[key]), check_existing=False)
                if raw:
                    image.colorspace_settings.name = 'Non-Color'
                images[ref] = image
            im.image = images[ref]
        if uv is not None:
            tree.links.new(uv, im.inputs['Vector'])
        out = im.outputs[0]
        if key == 'normal':
            normal = tree.nodes.new('ShaderNodeNormalMap')
            tree.links.new(out, normal.inputs['Color'])
            out = normal.outputs[0]
        elif key in ('metalMap', 'roughMap', 'occlusionMap'):
            separate = tree.nodes.new('ShaderNodeSeparateColor')
            tree.links.new(out, separate.inputs[0])
            out = separate.outputs[{'metalMap': 2, 'roughMap': 1, 'occlusionMap': 0}[key]]
            if key != 'occlusionMap':
                out = math_output(tree, 'MULTIPLY', out, shader.inputs[socket].default_value)
        if key in ('occlusionMap', 'emissionMap'):
            mix = tree.nodes.new('ShaderNodeMixRGB')
            mix.blend_type = 'MULTIPLY'
            mix.inputs[0].default_value = 1.
            dest = shader.inputs[socket]
            if dest.is_linked:
                tree.links.new(dest.links[0].from_socket, mix.inputs[1])
            else:
                mix.inputs[1].default_value = dest.default_value
            tree.links.new(out, mix.inputs[2])
            out = mix.outputs[0]
        tree.links.new(out, shader.inputs[socket])


def surface(n, objects):
    mat = bpy.data.materials.new(n['name'])
    mat.use_nodes = True
    tree = mat.node_tree
    shader = tree.nodes.get('Principled BSDF')
    if n['kind']=='smoke':
        vol = tree.nodes.new('ShaderNodeVolumePrincipled')
        vol.inputs['Color'].default_value = rgba(n['color'])
        vol.inputs['Density'].default_value = n['opacity']
        if n.get('turbulence'):
            volume_cloud(tree, vol, n)
        tree.nodes.remove(shader)
        tree.links.new(vol.outputs[0],tree.nodes.get('Material Output').inputs['Volume'])
        shader = None
    else:
        shader.inputs['Base Color'].default_value = rgba(n['color'])
        shader.inputs['Emission Color'].default_value = rgba(n['color'])
        shader.inputs['Metallic'].default_value = n.get('metal',0)
        shader.inputs['Roughness'].default_value = n.get('rough',.5)
        shader.inputs['Alpha'].default_value = n.get('opacity',1)
        shader.inputs['Subsurface Weight'].default_value = n.get('skin',0)
        shader.inputs['Subsurface Scale'].default_value = .004
        surface_maps(n,tree,shader)
    for o in objects:
        if o.type=='MESH':
            o.data.materials.clear()
            o.data.materials.append(mat)
    return shader


def weather(objects, amount):
    materials = {m for o in objects if o.type == 'MESH' for m in o.data.materials if m}
    for m in materials:
        if not m.use_nodes:
            continue
        g = m.node_tree
        bs = next((n for n in g.nodes if n.type=='BSDF_PRINCIPLED'), None)
        if not bs or bs.inputs['Base Color'].is_linked or bs.inputs['Emission Strength'].default_value > 1:
            continue
        coord = g.nodes.new('ShaderNodeTexCoord')
        noise = g.nodes.new('ShaderNodeTexNoise')
        noise.inputs['Scale'].default_value = 12
        noise.inputs['Detail'].default_value = 6
        noise.inputs['Roughness'].default_value = .65
        g.links.new(coord.outputs['Object'],noise.inputs['Vector'])
        ramp = g.nodes.new('ShaderNodeValToRGB')
        base = list(bs.inputs['Base Color'].default_value)
        ramp.color_ramp.elements[0].position = .34
        ramp.color_ramp.elements[1].position = .62
        ramp.color_ramp.elements[0].color = [c*(1-.88*amount) for c in base[:3]]+[1.]
        ramp.color_ramp.elements[1].color = [c*(1+.62*amount) for c in base[:3]]+[1.]
        g.links.new(noise.outputs[0],ramp.inputs[0])
        g.links.new(ramp.outputs[0],bs.inputs['Base Color'])
        bump = g.nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value = .22*amount
        bump.inputs['Distance'].default_value = .005
        g.links.new(noise.outputs[0],bump.inputs['Height'])
        g.links.new(bump.outputs['Normal'],bs.inputs['Normal'])


# Share whole rigid hierarchies. Keep each placement's transform, parent and
# animation on its own empty, outside the instanced collection.
def model_key(n):
    return (n['asset'], bool(n.get('smooth')), n.get('wear', shot.get('wear', 0)))


uses = Counter(model_key(n) for n in shot['nodes'] if n['kind'] == 'model' and not n.get('color'))
prototypes = {}


def rigid(m):
    return (m.type in ('EMPTY', 'MESH') and not m.animation_data and not m.constraints
            and not m.modifiers and not m.instance_collection
            and (m.type != 'MESH' or not m.data.shape_keys))


def finish_model(objects, finishes):
    slots = {'FrameMarkSlot_' + str(f['slot']): f for f in finishes}
    bpy.context.view_layer.update()
    for part in objects:
        if part.type != 'MESH':
            continue
        cloth_slots = {}
        collide = False
        for index, material in enumerate(part.data.materials):
            if not material:
                continue
            rule = slots.get(material.name.split('.')[0])
            if not rule:
                continue
            style = rule['style']
            if style == 'collision':
                collide = True
            if style == 'cloth' and rule['simulate']:
                cloth_slots[index] = rule['pin']
            if not material.use_nodes:
                continue
            bsdf = next((n for n in material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            if not bsdf:
                continue
            if style == 'skin':
                bsdf.inputs['Subsurface Weight'].default_value = rule['weight']
                bsdf.inputs['Subsurface Scale'].default_value = .004
            elif style == 'cloth':
                bsdf.inputs['Sheen Weight'].default_value = rule['weight']
                bsdf.inputs['Sheen Roughness'].default_value = .8
            elif style == 'hair':
                bsdf.inputs['Anisotropic'].default_value = rule['weight']
                bsdf.inputs['Anisotropic Rotation'].default_value = .25
        if cloth_slots:
            # Only vertices fully inside a garment may move. Keep borders
            # shared with other materials pinned to the animated rig.
            free, fixed = set(), set()
            for polygon in part.data.polygons:
                target = free if polygon.material_index in cloth_slots else fixed
                target.update(polygon.vertices)
            free.difference_update(fixed)
            if not free:
                raise ValueError('布料网格没有可模拟的内部顶点')
            heights = {i: (part.matrix_world @ part.data.vertices[i].co).z for i in free}
            low, high = min(heights.values()), max(heights.values())
            cutoff = high - (high-low) * max(cloth_slots.values())
            fixed.update(i for i, z in heights.items() if z >= cutoff)
            if not free.difference(fixed):
                raise ValueError('请选择有垂直高度的布料网格')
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
        elif collide:
            part.modifiers.new('Collider', 'COLLISION')


def place_model(n, o):
    key = model_key(n)
    share = not matte and not n.get('color') and uses[key] > 1
    if not share or key not in prototypes:
        before = set(scene.objects)
        actions = set(bpy.data.actions) if n.get('bakedAnimation') else None
        load(n['asset'])
        if actions is not None:
            # FrameMark emits one GLB sample per output frame, starting at t=0.
            # Cycles starts at frame 1. Align by sample index, including 23.976.
            for action in set(bpy.data.actions) - actions:
                for curve in action.fcurves:
                    for index, point in enumerate(curve.keyframe_points, 1):
                        point.co.x = index
                    curve.update()
        added = set(scene.objects) - before
        for m in added:
            if n.get('smooth') and m.type == 'MESH':
                m.data.set_sharp_from_angle(angle=math.radians(36))
                m.data.polygons.foreach_set("use_smooth", [True] * len(m.data.polygons))
            if m.type in ('LIGHT', 'CAMERA'):
                m.hide_render = True
        if n.get('finishes') and not n.get('color'):
            finish_model(added, n['finishes'])
        if key[2]:
            weather(added, key[2])
        if not share or not all(rigid(m) for m in added):
            for m in added:
                if not m.parent:
                    m.parent = o
            return surface(n, added) if n.get('color') else None
        collection = bpy.data.collections.new(n['name'])
        for m in added:
            for owner in m.users_collection:
                owner.objects.unlink(m)
            collection.objects.link(m)
        prototypes[key] = collection
    o.instance_type = 'COLLECTION'
    o.instance_collection = prototypes[key]


def field_objects(n, parent):
    data = n['field']
    primary = []
    if 'ground' in data:
        grid = data['ground']
        obj_grid = mesh_object(n['name'], [xyz(p) for p in grid['positions']], grid['indices'])
        obj_grid.parent = parent
        primary.append(obj_grid)
        mesh = obj_grid.data
        uv = mesh.uv_layers.new(name='UVMap')
        span = n.get('extent', 1)
        for polygon in mesh.polygons:
            polygon.use_smooth = True
        for loop in mesh.loops:
            x, _, z = grid['positions'][loop.vertex_index]
            uv.data[loop.index].uv = (.5 + x / span, .5 + z / span)
        if 'weights' in data:
            obj_grid.shape_key_add(name='Basis')
            for i, heights in enumerate(grid['offsets']):
                key = obj_grid.shape_key_add(name='Wave ' + str(i), from_mix=False)
                key.slider_min = -1
                for j, v in enumerate(heights):
                    key.data[j].co.z = v
                for frame, weights in enumerate(data['weights'], 1):
                    key.value = weights[i]
                    if len(data['weights']) > 1:
                        key.keyframe_insert('value', frame=frame)
    # One mesh per surface, independent of tree, building or flake count.
    for batch in data['batches']:
        if batch['shape'] == 'asset':
            before = set(scene.objects)
            load(n['scatterAsset'])
            bpy.context.view_layer.update()
            added = set(scene.objects) - before
            points = [o.matrix_world @ Vector(corner) for o in added if o.type == 'MESH' for corner in o.bound_box]
            low = Vector([min(p[j] for p in points) for j in range(3)])
            high = Vector([max(p[j] for p in points) for j in range(3)])
            proto = bpy.data.collections.new(n['name'])
            proto.instance_offset = ((low.x+high.x)/2, (low.y+high.y)/2, low.z)
            for part in added:
                if part.type in ('LIGHT','CAMERA'):
                    part.hide_render = True
                for owner in part.users_collection:
                    owner.objects.unlink(part)
                proto.objects.link(part)
            for x,y,z,h,yaw in batch['instances']:
                copy = obj(n['name'])
                copy.instance_type = 'COLLECTION'
                copy.instance_collection = proto
                copy.parent = parent
                copy.location = xyz((x,y,z))
                copy.rotation_quaternion = Quaternion((0,0,1), yaw)
                copy.scale = (h / max(.0001, high.z-low.z),)*3
            continue
        verts, faces = [], []
        for x, y, z, w, h, d, angle in batch['instances']:
            start = len(verts)
            c, s = math.cos(angle), math.sin(angle)
            verts.extend((x + a*w*c + b*d*s, -z + a*w*s - b*d*c, y + v*h)
                         for a, v, b in batch['vertices'])
            faces.extend((start+a, start+b, start+c) for a, b, c in batch['triangles'])
        part = mesh_object(batch['name'], verts, faces)
        part.parent = parent
        if 'motion' in batch:
            primary.append(part)
            part.visible_shadow = False
            part.cycles.use_motion_blur = False
            for frame, p in enumerate(batch['motion'], 1):
                part.location = xyz(p)
                if len(batch['motion']) > 1:
                    part.keyframe_insert('location', frame=frame)
        else:
            shader = surface(dict(batch, kind='mesh'), [part])
            shader.inputs['Emission Strength'].default_value = batch.get('glow', 0)
    return surface(n, primary)


def build(n):
    kind = n['kind']
    name = n['name']
    o = obj(name, bpy.data.cameras.new(name) if kind=="camera" else bpy.data.lights.new(name,kind.upper()) if kind in ("sun","area","spot","point") else None)
    shader = None
    if kind=='camera':
        o.data.clip_start = .01
        o.data.clip_end = 20000
        o.data.sensor_fit = 'HORIZONTAL'
        o.data.sensor_width = n.get('sensor',36)
        o.data.dof.use_dof = bool(n.get('aperture'))
        o.data.dof.aperture_fstop = max(.1,n.get('aperture',0))
    elif kind in ('sun','point','area','spot'):
        o.data.color = rgb(n['color'])
        if kind=='sun':
            o.data.angle = math.radians(n.get('size',1))
        elif kind=='area':
            o.data.size = n['size']
        elif kind=='spot':
            o.data.spot_size = math.radians(n.get('angle',45))
        else:
            o.data.shadow_soft_size = n.get('size',.1)
    elif kind=='model':
        shader = place_model(n, o)
    elif kind in ('terrain', 'forest', 'water', 'city', 'rain', 'snow'):
        shader = field_objects(n, o)
    elif kind!='group':
        if kind=='particles':
            item = dust_cloud(n)
        else:
            if kind=='sphere':
                bpy.ops.mesh.primitive_uv_sphere_add(radius=.5,segments=48,ring_count=24)
            elif kind=='cylinder':
                bpy.ops.mesh.primitive_cylinder_add(radius=.5,depth=1,vertices=64)
            elif kind=='torus':
                bpy.ops.mesh.primitive_torus_add(major_radius=.42,minor_radius=.08,major_segments=96)
            elif kind=='plane':
                bpy.ops.mesh.primitive_plane_add(size=1)
            else:
                bpy.ops.mesh.primitive_cube_add(size=1)
            item = bpy.context.object
            if kind in ('sphere','torus'):
                for poly in item.data.polygons:
                    poly.use_smooth = True
        item.parent = o
        shader = surface(n,[item])
    return o,shader


nodes = {n['id']:build(n) for n in shot['nodes']}
# Before adding the baked transform curves, any existing actions belong to
# imported assets or procedural animation (including rain and water).
source_animation = bool(bpy.data.actions)
mapping = output.identities(nodes, shot) if matte else {}
for n in shot['nodes']:
    o, shader = nodes[n['id']]
    if n.get('parent'):
        o.parent = nodes[n['parent']][0]
    poses = spec['motion'][n['id']]
    # A moving object need not invalidate its entire shading graph or light
    # tree every frame. Write constant channels once, even on dense tracks.
    first = poses[0]
    varying = {key for key in first if any(p.get(key) != first[key] for p in poses)}
    for f, pose in enumerate(poses, spec['start']+1):
        # Blender cameras and lights look down local -Z. Mesh axes were converted
        # on import, but these native objects still need their local-axis rotation.
        transform = matrix(pose)
        if o.type in ('CAMERA','LIGHT'):
            transform @= Matrix.Rotation(math.pi / 2, 4, 'X')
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
            o.data.energy = pose['power']
            if 'power' in varying:
                o.data.keyframe_insert('energy',frame=f)
            attr = {'area':'size','sun':'angle','spot':'spot_size','point':'shadow_soft_size'}[n['kind']]
            value = pose.get('angle' if n['kind']=='spot' else 'size')
            if value is not None:
                setattr(o.data,attr,math.radians(value) if n['kind'] in ('spot','sun') else value)
                if ('angle' if n['kind']=='spot' else 'size') in varying:
                    o.data.keyframe_insert(attr,frame=f)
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
        if 'q' in varying or 's' in varying:
            # Negative scales can also change the decomposed rotation.
            o.keyframe_insert('rotation_quaternion',frame=f)
            o.keyframe_insert('scale',frame=f)
if shot.get('fogHeight') and shot.get('fog'):
    for material in {m for o in bpy.data.objects if o.type == 'MESH' for m in o.data.materials if m}:
        low_mist(material, shot['fogHeight'], shot['fog'])

if shot.get('volume'):
    # A finite camera-centred atmosphere preserves illumination from the HDR
    # world outside the volume, including during camera moves and cuts.
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=shot.get('volumeRange') or 50)
    envelope = bpy.context.object
    mat = bpy.data.materials.new('Atmosphere')
    mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.remove(tree.nodes.get('Principled BSDF'))
    scatter = tree.nodes.new('ShaderNodeVolumeScatter')
    scatter.inputs['Color'].default_value = rgba(shot.get('haze', shot['sky']))
    scatter.inputs['Density'].default_value = shot['volume']
    scatter.inputs['Anisotropy'].default_value = .32
    tree.links.new(scatter.outputs[0], tree.nodes.get('Material Output').inputs['Volume'])
    envelope.data.materials.append(mat)
    for cam in dict.fromkeys(spec['cameras']):
        constraint = envelope.constraints.new('COPY_LOCATION')
        constraint.target = nodes[cam][0]
        for i, active in enumerate(spec['cameras']):
            if i == 0 or active != spec['cameras'][i-1]:
                if i > 0:
                    constraint.keyframe_insert('influence', frame=i)
                constraint.influence = float(cam == active)
                constraint.keyframe_insert('influence', frame=i+1)

for i,cam in enumerate(spec['cameras']):
    if i == 0 or cam!=spec['cameras'][i-1]:
        scene.timeline_markers.new('Cut',frame=scene.frame_start+i).camera = nodes[cam][0]
scene.camera = nodes[spec['cameras'][0]][0]
for action in bpy.data.actions:
    for curve in action.fcurves:
        for key in curve.keyframe_points:
            key.interpolation = 'LINEAR'
if sampling == 'neural':
    # Imported shaders and finish overrides are only available after assembly.
    from neural import configure_paths
    configure_paths(scene, spec, bpy.data.materials)
render.filepath = str(root/'frame-######')
render.use_overwrite = any(n.get('finishes') and any(s.get('simulate') for s in n['finishes'])
                           for n in shot['nodes'] if n['kind']=='model')
render.use_placeholder = False
if delivery:
    # Only the host launcher may supply a native library, never shot data.
    extra = sys.argv[sys.argv.index('--')+2:]
    library = extra[0] if device == 'METAL' and extra else None
    output.deliver(root, scene, spec, mapping, source_animation, library)
elif spec.get('preroll'):
    for f in range(scene.frame_start, scene.frame_end + 1):
        scene.frame_set(f)
    render.filepath = str(root/'frame-000001.png')
    bpy.ops.render.render(write_still=True)
else:
    bpy.ops.render.render(animation=True)
