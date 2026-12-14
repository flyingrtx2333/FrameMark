"""FrameMark's headless Blender adapter. The only inputs are local assets and a baked shot."""
import json
import base64
import hashlib
import math
import os
import random
import sys
import zlib
from collections import Counter
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector, Matrix, Quaternion

root = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
os.chdir(root)
spec = json.loads(Path('shot.json').read_text('utf8'))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from validate_shot import validate_shot_spec

valid, errors = validate_shot_spec(spec)
if not valid:
    raise ValueError('Invalid shot.json: ' + '; '.join(errors[:3]))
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

import cycles_setup
import stage_composite
from stage_motion import animate, cut_cameras, xyz
from stage_lighting import environment, link_lights, receiver_branches


def restore_rig(name, record):
    source = record['source']
    if (not name.startswith('rig-') or not name.endswith('.glb') or not name[4:-4].isdigit()
            or Path(source).name != source or source not in spec['dependencies']):
        raise ValueError('Invalid rig source')
    patch = zlib.decompress(Path(name + '.delta').read_bytes())
    split = record['header']
    digest = hashlib.sha256()
    # The cache is shared across renders. Never rewrite a linked source.
    with open(source, 'rb') as original, open(name, 'wb') as target:
        original.seek(-record['bytes'], os.SEEK_END)
        target.write(patch[:split])
        digest.update(patch[:split])
        while chunk := original.read(1024 * 1024):
            target.write(chunk)
            digest.update(chunk)
        target.write(patch[split:])
        digest.update(patch[split:])
    if digest.hexdigest() != record['sha256']:
        raise ValueError('Baked rig checksum mismatch: ' + name)


for rig_name, rig_record in spec.get('rigSources', {}).items():
    restore_rig(rig_name, rig_record)

shot = spec['shot']
render = scene.render
delivery = spec.get('delivery')
device = spec['device']
feature, cinema, sampling, film_filter = cycles_setup.configure(scene, spec, root)
matte = delivery and delivery.get('master') and 'matte' in delivery.get('passes', [])
if delivery:
    import output
if film_filter in ('transport', 'guided'):
    import transport


def rgb(value):
    def linear(v):
        return v/12.92 if v <= .04045 else ((v+.055)/1.055)**2.4
    return [linear(int(value[i:i+2], 16)/255.) for i in (1,3,5)]


def rgba(value):
    return (*rgb(value), 1)


def obj(name, data=None):
    o = bpy.data.objects.new(name, data)
    scene.collection.objects.link(o)
    o.rotation_mode = 'QUATERNION'
    return o


def tex(name):
    return bpy.data.images.load(str(root / name), check_existing=True)


def share_packed_textures():
    # An imported GLB may embed the same full-resolution images as another
    # asset, even when object/material IDs must stay unique for Cryptomatte.
    # Never merge editable pixels, sequences, UDIMs or different data roles.
    packed = {}
    for image in list(bpy.data.images):
        if (image.source != 'FILE' or image.is_dirty or image.is_multiview
                or len(image.packed_files) != 1 or not image.users):
            continue
        key = (image.colorspace_settings.name, image.alpha_mode,
               hashlib.sha256(image.packed_file.data).digest())
        if key in packed:
            image.user_remap(packed[key])
            bpy.data.images.remove(image)
        else:
            packed[key] = image



environment(scene, shot, rgba, tex)
stage_composite.configure(scene, spec, root, film_filter, cinema, rgb, rgba)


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


def bounded_cloud(n):
    # Only volume_cloud has an analytic zero outside the radius-.5 sphere.
    return (delivery and delivery.get('boundVolumes') and n['kind'] == 'smoke'
            and n.get('turbulence'))


def volume_cloud(tree, volume, n):
    # Shape the density in local space so scaling and moving the envelope
    # preserves the plume. Fade at all six faces to avoid box-shaped seams.
    coordinates = tree.nodes.new('ShaderNodeTexCoord')
    if bounded_cloud(n):
        # Reproduce the unit cube's texture domain regardless of hull size.
        shift = tree.nodes.new('ShaderNodeVectorMath')
        shift.operation = 'ADD'
        tree.links.new(coordinates.outputs['Object'], shift.inputs[0])
        shift.inputs[1].default_value = (.5, .5, .5)
        pos = shift.outputs[0]
    else:
        pos = coordinates.outputs['Generated']
    distance = tree.nodes.new('ShaderNodeVectorMath')
    distance.operation = 'DISTANCE'
    tree.links.new(pos, distance.inputs[0])
    distance.inputs[1].default_value = (.5, .5, .5)
    edge = math_output(tree, 'MULTIPLY', distance.outputs['Value'], 2, clamp=True)
    fade = math_output(tree, 'SUBTRACT', 1, math_output(tree, 'POWER', edge, 2))
    noise = tree.nodes.new('ShaderNodeTexNoise')
    if n.get('rise'):
        # Evaluate advection from the absolute time, including isolated stills.
        noise.noise_dimensions = '4D'
        offset = tree.nodes.new('ShaderNodeVectorMath')
        offset.operation = 'ADD'
        tree.links.new(pos, offset.inputs[0])
        noise.inputs['Distortion'].default_value = .64
        for f in (1, max(2, spec['end']+1)):
            seconds = (spec['time']['first']+f-1) * scene.render.fps_base / scene.render.fps
            offset.inputs[1].default_value = (.047*seconds, 0, -n['rise']*seconds/n['s'][1])
            offset.inputs[1].keyframe_insert('default_value', frame=f)
            noise.inputs['W'].default_value = n.get('seed', 1)%193 + .33*seconds
            noise.inputs['W'].keyframe_insert('default_value', frame=f)
        pos = offset.outputs[0]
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


def micro_geometry(rule, part, slot=None):
    if not rule.get('heightMap') or not rule.get('displacement') or not part.data.uv_layers:
        return
    levels = rule.get('subdivision', 0)
    if len(part.data.polygons)*4**levels > 4000000:
        raise ValueError('微位移细分超过四百万面')
    group = None
    if slot is not None:
        group = part.vertex_groups.new(name='Relief')
        indices = {v for p in part.data.polygons if p.material_index == slot for v in p.vertices}
        if indices:
            group.add(list(indices), 1., 'REPLACE')
    if levels and not part.modifiers.get('Macro'):
        subdiv = part.modifiers.new('Macro', 'SUBSURF')
        subdiv.subdivision_type = 'SIMPLE'
        subdiv.render_levels = levels
    texture = bpy.data.textures.new('Height', type='IMAGE')
    texture.image = images[(rule['heightMap'], True)]
    repeat = rule.get('repeat', 1)
    uv = part.data.uv_layers.active
    if repeat != 1:
        coords = [0.] * (len(part.data.loops)*2)
        uv.data.foreach_get('uv', coords)
        detail = part.data.uv_layers.new(name='DetailUV')
        detail.data.foreach_set('uv', [x*repeat for x in coords])
        part.data.uv_layers.active = uv
        uv = detail
    modifier = part.modifiers.new('Relief', 'DISPLACE')
    modifier.texture_coords = 'UV'
    modifier.uv_layer = uv.name
    modifier.texture = texture
    modifier.strength = rule['displacement']
    if group:
        modifier.vertex_group = group.name


def surface_maps(n, tree, shader):
    paths = {'map': 'Base Color', 'normal': 'Normal', 'metalMap': 'Metallic',
             'roughMap': 'Roughness', 'emissionMap': 'Emission Color', 'occlusionMap': 'Base Color',
             'coatRoughMap': 'Coat Roughness', 'microNormal': 'Normal',
             'heightMap': 'Normal', 'absorptionMap': 'Density',
             'contactMap': 'IOR', 'scratchMap': 'Roughness'}
    uv = None
    if n.get('repeat', 1) != 1:
        coords = tree.nodes.new('ShaderNodeTexCoord')
        repeat = tree.nodes.new('ShaderNodeVectorMath')
        repeat.operation = 'SCALE'
        repeat.inputs['Scale'].default_value = n['repeat']
        tree.links.new(coords.outputs['UV'], repeat.inputs[0])
        uv = repeat.outputs[0]
    textures, channels = {}, {}
    contact, wear = 1., None
    for key, socket in paths.items():
        generated = key == 'map' and 'tileId' in n
        if not generated and not n.get(key):
            continue
        raw = key not in ('map', 'emissionMap')
        ref = n['tileId'] if generated else (n[key], raw)
        # A contact mask identifies geometry, so UV tiling for surface
        # detail must not repeat the liquid/air boundary.
        tiled = uv is not None and key != 'contactMap'
        sampler = (ref, tiled)
        if sampler not in textures:
            im = tree.nodes.new('ShaderNodeTexImage')
            if not generated and ref not in images:
                image = bpy.data.images.load(str(root / n[key]), check_existing=False)
                if raw:
                    image.colorspace_settings.name = 'Non-Color'
                images[ref] = image
            im.image = tile_image(ref) if generated else images[ref]
            if tiled:
                tree.links.new(uv, im.inputs['Vector'])
            textures[sampler] = im.outputs[0]
        out = textures[sampler]
        if key == 'contactMap':
            contact = out
            continue
        if key == 'scratchMap':
            wear = out
            continue
        if key == 'absorptionMap':
            absorption = next((a for a in tree.nodes if a.type == 'VOLUME_ABSORPTION'), None)
            if absorption:
                density = absorption.inputs['Density']
                tree.links.new(math_output(tree, 'MULTIPLY', out, density.default_value), density)
            continue
        if key == 'heightMap':
            bump = tree.nodes.new('ShaderNodeBump')
            bump.inputs['Distance'].default_value = n.get('displacement', .0001)
            bump.inputs['Strength'].default_value = n.get('microStrength', .24)
            if shader.inputs[socket].is_linked:
                tree.links.new(shader.inputs[socket].links[0].from_socket, bump.inputs['Normal'])
            tree.links.new(out, bump.inputs['Height'])
            out = bump.outputs[0]
        elif key in ('normal', 'microNormal'):
            if key == 'microNormal' and shader.inputs[socket].is_linked:
                # Tangent-space vectors add their slopes around +Z.
                original = shader.inputs[socket].links[0].from_node
                if original.type == 'NORMAL_MAP' and original.inputs['Color'].is_linked:
                    combine = tree.nodes.new('ShaderNodeMixRGB')
                    combine.blend_type = 'LINEAR_LIGHT'
                    combine.inputs[0].default_value = .5*n.get('microStrength', .3)
                    tree.links.new(original.inputs['Color'].links[0].from_socket, combine.inputs[1])
                    tree.links.new(out, combine.inputs[2])
                    tree.links.new(combine.outputs[0], original.inputs['Color'])
                    continue
            normal = tree.nodes.new('ShaderNodeNormalMap')
            normal.inputs['Strength'].default_value = (n.get('microStrength', .3) if key == 'microNormal'
                                                       else n.get('normalStrength', 1.))
            tree.links.new(out, normal.inputs['Color'])
            out = normal.outputs[0]
        elif key == 'coatRoughMap':
            if not n.get('replaceMaps'):
                out = math_output(tree, 'MULTIPLY', out, shader.inputs[socket].default_value)
        elif key in ('metalMap', 'roughMap', 'occlusionMap'):
            if ref not in channels:
                separate = tree.nodes.new('ShaderNodeSeparateColor')
                tree.links.new(out, separate.inputs[0])
                channels[ref] = separate.outputs
            out = channels[ref][{'metalMap': 2, 'roughMap': 1, 'occlusionMap': 0}[key]]
            if key != 'occlusionMap' and not n.get('replaceMaps'):
                out = math_output(tree, 'MULTIPLY', out, shader.inputs[socket].default_value)
        if key in ('occlusionMap', 'emissionMap') or (key == 'map' and not generated):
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
    outside = (n.get('optics') or {}).get('outsideIOR', 1.)
    if outside != 1.:
        # One oriented interface per boundary. Cycles reciprocates the
        # ratio on back faces. Preserve the interior IOR on the free surface.
        ior = shader.inputs['IOR']
        inside = ior.links[0].from_socket if ior.is_linked else ior.default_value
        medium = math_output(tree, 'MULTIPLY_ADD', contact, outside - 1., 1.)
        tree.links.new(math_output(tree, 'DIVIDE', inside, medium), ior)
    if wear is not None:
        strength = n.get('scratches', .15)
        if strength > 0:
            scratch = math_output(tree, 'MULTIPLY', wear, strength)
            apply_wear(tree, shader, scratch)
    elif n.get('scratches'):
        coord = tree.nodes.new('ShaderNodeTexCoord')
        scale = tree.nodes.new('ShaderNodeVectorMath')
        scale.operation = 'MULTIPLY'
        scale.inputs[1].default_value = (1., 1., .024)
        tree.links.new(coord.outputs['Object'], scale.inputs[0])
        noise = tree.nodes.new('ShaderNodeTexNoise')
        noise.inputs['Scale'].default_value = 2850
        noise.inputs['Detail'].default_value = 1
        noise.noise_dimensions = '4D'
        noise.inputs['W'].default_value = n.get('seed', 1)%191
        tree.links.new(scale.outputs[0], noise.inputs['Vector'])
        scratch = math_output(tree, 'SUBTRACT', noise.outputs[0], .66, clamp=True)
        scratch = math_output(tree, 'MULTIPLY', scratch, n['scratches']*8)
        apply_wear(tree, shader, scratch)


def apply_wear(tree, shader, scratch):
    rough = shader.inputs['Roughness']
    original = rough.links[0].from_socket if rough.is_linked else rough.default_value
    tree.links.new(math_output(tree, 'ADD', scratch, original), rough)
    bump = tree.nodes.new('ShaderNodeBump')
    bump.inputs['Distance'].default_value = .000029
    bump.invert = True
    if shader.inputs['Normal'].is_linked:
        tree.links.new(shader.inputs['Normal'].links[0].from_socket, bump.inputs['Normal'])
    tree.links.new(scratch, bump.inputs['Height'])
    tree.links.new(bump.outputs[0], shader.inputs['Normal'])


def optical_surface(bsdf, settings):
    if not settings:
        return
    tree = bsdf.id_data
    for key, name in (('roughness', 'Roughness'), ('metallic', 'Metallic'),
                      ('coat', 'Coat Weight'), ('coatRough', 'Coat Roughness'),
                      ('transmission', 'Transmission Weight'), ('ior', 'IOR'),
                      ('anisotropy', 'Anisotropic'), ('anisoAngle', 'Anisotropic Rotation')):
        if key not in settings:
            continue
        channel = bsdf.inputs[name]
        # A glTF material may drive this input with a texture. Disconnect
        # only an explicitly overridden socket, retaining all other maps.
        for link in list(channel.links):
            tree.links.remove(link)
        value = settings[key]
        channel.default_value = (value / 360) % 1 if key == 'anisoAngle' else value
    if settings.get('anisotropy') and not bsdf.inputs['Tangent'].is_linked:
        tangent = tree.nodes.new('ShaderNodeTangent')
        tangent.direction_type = 'UV_MAP'
        tree.links.new(tangent.outputs['Tangent'], bsdf.inputs['Tangent'])
    if 'absorptionDistance' in settings:
        output = tree.get_output_node('CYCLES')
        if not output:
            return
        volume = output.inputs['Volume']
        for link in list(volume.links):
            tree.links.remove(link)
        distance = settings['absorptionDistance']
        if distance > 0:
            # Beer-Lambert: the chosen linear RGB transmittance is reached
            # at the specified distance inside a closed mesh.
            tint = rgb(settings.get('absorptionColor', '#ffffff'))
            depth = [-math.log(max(1e-6, c)) for c in tint]
            peak = max(depth)
            if peak > 0:
                absorb = tree.nodes.new('ShaderNodeVolumeAbsorption')
                absorb.inputs['Color'].default_value = (*[1 - c/peak for c in depth], 1)
                absorb.inputs['Density'].default_value = peak / distance
                tree.links.new(absorb.outputs['Volume'], volume)


def surface(n, objects, shared=False):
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
        shader.inputs['Coat Roughness'].default_value = .1
        optical_surface(shader, n.get('optics'))
        surface_maps(n,tree,shader)
    for o in objects:
        if o.type=='MESH':
            micro_geometry(n, o)
            if shared:
                o.material_slots[0].link = 'OBJECT'
                o.material_slots[0].material = mat
            else:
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
hair_count = 0


def rigid(m):
    return (m.type in ('EMPTY', 'MESH') and not m.animation_data and not m.constraints
            and not m.modifiers and not m.instance_collection
            and (m.type != 'MESH' or not m.data.shape_keys))


def portrait_finish(bsdf, rule):
    """UV-anchored detail for skinned meshes. Keep authored texture links."""
    graph = bsdf.id_data
    controls = rule['portrait']
    hair = rule['style'] == 'hair'
    uv = graph.nodes.new('ShaderNodeTexCoord').outputs['UV']

    def copy_input(source, target):
        if source.is_linked:
            graph.links.new(source.links[0].from_socket, target)
        elif source.type == 'VALUE' and target.type == 'RGBA':
            target.default_value = (source.default_value,)*3 + (1.,)
        else:
            target.default_value = source.default_value

    def modulate(name, signal, amount):
        channel = bsdf.inputs[name]
        blend = graph.nodes.new('ShaderNodeMixRGB')
        blend.blend_type = 'MULTIPLY'
        blend.inputs[0].default_value = amount
        copy_input(channel, blend.inputs[1])
        if isinstance(signal, tuple):
            blend.inputs[2].default_value = signal
        else:
            graph.links.new(signal, blend.inputs[2])
        graph.links.new(blend.outputs[0], channel)

    if hair:
        if controls.get('pigment'):
            from portrait import compress_paint
            compress_paint(graph, bsdf.inputs['Base Color'], controls['pigment'])
        tangent = graph.nodes.new('ShaderNodeTangent')
        tangent.direction_type = 'UV_MAP'
        graph.links.new(tangent.outputs[0], bsdf.inputs['Tangent'])
        bsdf.inputs['Anisotropic Rotation'].default_value = (controls['flow'] % 360) / 360.
        rotate = graph.nodes.new('ShaderNodeVectorRotate')
        rotate.rotation_type = 'Z_AXIS'
        graph.links.new(uv, rotate.inputs['Vector'])
        rotate.inputs['Angle'].default_value = math.radians(90-controls['flow'])
        stretch = graph.nodes.new('ShaderNodeVectorMath')
        stretch.operation = 'MULTIPLY'
        stretch.inputs[1].default_value = (320., 6., 1.)
        graph.links.new(rotate.outputs[0], stretch.inputs[0])
        uv = stretch.outputs[0]
        strength = controls['strands']
    else:
        bsdf.subsurface_method = 'RANDOM_WALK'
        bsdf.inputs['Subsurface Scale'].default_value = controls['scatter']*.001
        bsdf.inputs['Subsurface Radius'].default_value = (1., .43, .24)
        bsdf.inputs['Specular IOR Level'].default_value = controls['specular']
        if controls['warmth']:
            modulate('Base Color', (1.07, .82, .77, 1.), controls['warmth'])
        if controls.get('zones'):
            from portrait import skin_response
            skin_response(bsdf, rule, uv)
        # Object-rest coordinates follow deformations without a UV seam at the cheek.
        tone = controls.get('complexion', 0.)
        if tone:
            rest = graph.nodes.new('ShaderNodeTexCoord').outputs['Generated']
            for scale, tint in ((27., (1.12, .75, .71, 1.)), (183., (.88, .82, .78, 1.))):
                grain = graph.nodes.new('ShaderNodeTexNoise')
                graph.links.new(rest, grain.inputs['Vector'])
                grain.inputs['Scale'].default_value = scale
                grain.inputs['Detail'].default_value = 2.
                signal = math_output(graph, 'MULTIPLY_ADD', grain.outputs['Fac'], 2.8*tone, -1.4*tone)
                blend = graph.nodes.new('ShaderNodeMixRGB')
                blend.blend_type = 'MULTIPLY'
                copy_input(bsdf.inputs['Base Color'], blend.inputs[1])
                blend.inputs[2].default_value = tint
                graph.links.new(signal, blend.inputs[0])
                graph.links.new(blend.outputs[0], bsdf.inputs['Base Color'])
            modulate('Roughness', math_output(graph, 'MULTIPLY_ADD', signal, .4, 1.), 1.)
        strength = controls['pores']

    if strength:
        noise = graph.nodes.new('ShaderNodeTexNoise')
        graph.links.new(uv, noise.inputs['Vector'])
        noise.inputs['Scale'].default_value = 1. if hair else 245.
        noise.inputs['Detail'].default_value = 1.5
        noise.inputs['Roughness'].default_value = .52
        signal = noise.outputs['Fac']
        variation = math_output(graph, 'MULTIPLY_ADD', signal, 1.6, .2)
        modulate('Roughness', variation, strength*.55)
        if hair:
            modulate('Base Color', variation, strength)
        bump = graph.nodes.new('ShaderNodeBump')
        bump.inputs['Distance'].default_value = .00009 if hair else .000035
        bump.inputs['Strength'].default_value = strength
        if bsdf.inputs['Normal'].is_linked:
            copy_input(bsdf.inputs['Normal'], bump.inputs['Normal'])
        graph.links.new(signal, bump.inputs['Height'])
        graph.links.new(bump.outputs[0], bsdf.inputs['Normal'])
        if not hair and not bsdf.inputs['Coat Normal'].is_linked:
            graph.links.new(bump.outputs[0], bsdf.inputs['Coat Normal'])

    if hair and controls.get('curves') and controls.get('taper'):
        from portrait import soften_cards
        soften_cards(bsdf, signal if strength else None, controls['taper'])
    if not hair or not controls['second']:
        return
    # Tilt the second reflection along the strand, not the camera axis.
    # A convex mixture preserves opacity and avoids adding energy twice.
    geom = graph.nodes.new('ShaderNodeNewGeometry')
    direction = graph.nodes.new('ShaderNodeVectorRotate')
    direction.rotation_type = 'AXIS_ANGLE'
    graph.links.new(tangent.outputs[0], direction.inputs['Vector'])
    graph.links.new(geom.outputs['Normal'], direction.inputs['Axis'])
    direction.inputs['Angle'].default_value = math.radians(controls['flow'])
    tilted = graph.nodes.new('ShaderNodeVectorMath')
    tilted.operation = 'MULTIPLY_ADD'
    graph.links.new(direction.outputs[0], tilted.inputs[0])
    tilted.inputs[1].default_value = (math.tan(math.radians(controls['shift'])),)*3
    if bsdf.inputs['Normal'].is_linked:
        copy_input(bsdf.inputs['Normal'], tilted.inputs[2])
    else:
        graph.links.new(geom.outputs['Normal'], tilted.inputs[2])
    normal = graph.nodes.new('ShaderNodeVectorMath')
    normal.operation = 'NORMALIZE'
    graph.links.new(tilted.outputs[0], normal.inputs[0])
    secondary = graph.nodes.new('ShaderNodeBsdfPrincipled')
    secondary.inputs['Metallic'].default_value = 1.
    secondary.inputs['Roughness'].default_value = .29
    secondary.inputs['Anisotropic'].default_value = rule['weight']*.9
    copy_input(bsdf.inputs['Base Color'], secondary.inputs['Base Color'])
    copy_input(bsdf.inputs['Alpha'], secondary.inputs['Alpha'])
    graph.links.new(normal.outputs[0], secondary.inputs['Normal'])
    graph.links.new(direction.outputs[0], secondary.inputs['Tangent'])
    links = [link.to_socket for link in bsdf.outputs[0].links]
    mix = graph.nodes.new('ShaderNodeMixShader')
    mix.inputs[0].default_value = controls['second']
    graph.links.new(bsdf.outputs[0], mix.inputs[1])
    graph.links.new(secondary.outputs[0], mix.inputs[2])
    for socket in links:
        graph.links.new(mix.outputs[0], socket)


def finish_model(objects, finishes):
    global hair_count
    slots = {'FrameMarkSlot_' + str(f['slot']): f for f in finishes}
    shaded = set()
    growth = {}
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
                continue
            if style == 'cloth' and rule['simulate']:
                cloth_slots[index] = rule['pin']
            controls = rule.get('portrait') or {}
            if style == 'skin' and controls.get('zones'):
                from portrait import skin_mask
                skin_mask(part.data, index)
            if style == 'hair' and controls.get('curves') and material.use_nodes:
                growth.setdefault(rule['slot'], []).append((part, index, material, controls))
            # Shared materials need one shader graph, but each mesh needs
            # its own displacement modifier and simulation groups.
            if material in shaded:
                micro_geometry(rule, part, index)
                continue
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
            optical_surface(bsdf, rule.get('optics'))
            if rule.get('flipNormalY') and bsdf.inputs['Normal'].is_linked:
                normal = bsdf.inputs['Normal'].links[0].from_node
                if normal.type == 'NORMAL_MAP' and normal.inputs['Color'].is_linked:
                    graph = material.node_tree
                    invert = graph.nodes.new('ShaderNodeVectorMath')
                    invert.operation = 'MULTIPLY_ADD'
                    invert.inputs[1].default_value = (1., -1., 1.)
                    invert.inputs[2].default_value = (0., 1., 0.)
                    graph.links.new(normal.inputs['Color'].links[0].from_socket, invert.inputs[0])
                    graph.links.new(invert.outputs[0], normal.inputs['Color'])
            surface_maps(rule, material.node_tree, bsdf)
            if rule.get('portrait'):
                portrait_finish(bsdf, rule)
            shaded.add(material)
            micro_geometry(rule, part, index)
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
    if growth:
        from portrait import grow
        for pieces in growth.values():
            pieces.sort(key=lambda item: (item[0].name, item[1]))
            areas = [sum(f.area for f in part.data.polygons if f.material_index == index)
                     for part, index, _, _ in pieces]
            total = sum(areas)
            if not total:
                continue
            budget = pieces[0][-1]['curves']
            used = 0
            for (part, index, material, controls), area in zip(pieces, areas):
                bsdf = next((n for n in material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
                if bsdf:
                    used += grow(part, index, bsdf, controls, min(budget-used, round(budget*area/total)))
            hair_count += used


receiver_roots, linked_parts = receiver_branches(shot)
linked_copies = 0


def place_model(n, o):
    global linked_copies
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
    if n['id'] in linked_parts:
        # Per-placement light links and ray queries require distinct
        # objects, but an immutable rigid mesh needs only one GLB import.
        copies = {part: part.copy() for part in prototypes[key].objects}
        for part, copy in copies.items():
            scene.collection.objects.link(copy)
            copy.parent = copies.get(part.parent, o)
        linked_copies += 1
        return None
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


primitive_meshes = {}


def primitive(kind, name):
    # A denser silhouette should cost one mesh per shape, even on a set
    # with many separately lit, keyed and masked copies of that shape.
    if kind in primitive_meshes:
        return obj(name, primitive_meshes[kind])
    if kind == 'plume':
        # Circumscribe the support, including the middle of every triangle.
        # An inscribed mesh would clip the soft tail of the density function.
        bpy.ops.mesh.primitive_ico_sphere_add(radius=.5, subdivisions=3)
        mesh = bpy.context.object.data
        radius = min(face.center.dot(face.normal) for face in mesh.polygons)
        mesh.transform(Matrix.Scale(.50001 / radius, 4))
    elif kind == 'sphere':
        bpy.ops.mesh.primitive_uv_sphere_add(radius=.5, segments=160 if feature else 48,
                                            ring_count=80 if feature else 24)
    elif kind == 'cylinder':
        bpy.ops.mesh.primitive_cylinder_add(radius=.5, depth=1, vertices=192 if feature else 64)
    elif kind == 'torus':
        bpy.ops.mesh.primitive_torus_add(major_radius=.42, minor_radius=.08, major_segments=192 if feature else 96,
                                        minor_segments=64 if feature else 12)
    elif kind == 'plane':
        bpy.ops.mesh.primitive_plane_add(size=1)
    else:
        bpy.ops.mesh.primitive_cube_add(size=1)
    item = bpy.context.object
    if kind in ('sphere', 'torus') or (feature and kind == 'cylinder'):
        for face in item.data.polygons:
            face.use_smooth = kind != 'cylinder' or len(face.vertices) == 4
    item.data.materials.append(None)
    primitive_meshes[kind] = item.data
    return item


def light_flag(name):
    # Black velvet card. A zero closure absorbs secondary rays without
    # emitting negative radiance or punching a hole in the camera image.
    card = mesh_object(name, [(-.5, -.5, 0), (.5, -.5, 0), (.5, .5, 0), (-.5, .5, 0)], [(0, 1, 2, 3)])
    card.visible_camera = card.visible_transmission = False
    black = bpy.data.materials.new(name)
    black.use_nodes = True
    black.node_tree.nodes.clear()
    tree = black.node_tree
    absorb = tree.nodes.new('ShaderNodeBsdfDiffuse')
    absorb.inputs['Color'].default_value = (0, 0, 0, 1)
    tree.links.new(absorb.outputs[0], tree.nodes.new('ShaderNodeOutputMaterial').inputs['Surface'])
    card.data.materials.append(black)
    return card


def build(n):
    kind = n['kind']
    name = n['name']
    if kind == 'area' and n.get('lightMode') == 'flag':
        return light_flag(name), None
    o = obj(name, bpy.data.cameras.new(name) if kind=="camera" else bpy.data.lights.new(name,kind.upper()) if kind in ("sun","area","spot","point") else None)
    shader = None
    if kind=='camera':
        o.data.clip_start = .01
        o.data.clip_end = 20000
        o.data.sensor_fit = 'HORIZONTAL'
        o.data.sensor_width = n.get('sensor',36)
        o.data.dof.use_dof = bool(n.get('aperture'))
        o.data.dof.aperture_fstop = max(.1,n.get('aperture',0))
        o.data.dof.aperture_blades = n.get('blades', 0)
        o.data.dof.aperture_rotation = math.radians(n.get('bladeAngle', 0))
        o.data.dof.aperture_ratio = n.get('bokehRatio', 1)
    elif kind in ('sun','point','area','spot'):
        o.data.color = rgb(n['color'])
        if kind == 'area' and n.get('lightMode') == 'reflection':
            o.visible_diffuse = o.visible_transmission = o.visible_volume_scatter = False
        elif n.get('indirectOnly'):
            o.visible_glossy = o.visible_transmission = False
        elif kind == 'area':
            o.visible_transmission = not n.get('hideTransmission')
            if n.get('reflectionGain') == 0:
                o.visible_glossy = False
        if kind=='sun':
            o.data.angle = math.radians(n.get('size',1))
        elif kind=='area':
            o.data.size = n['size']
            if 'spread' in n:
                o.data.spread = math.radians(n['spread'])
            if n.get('roundLight'):
                o.data.shape = 'DISK'
            if 'areaHeight' in n:
                o.data.shape = 'ELLIPSE' if n.get('roundLight') else 'RECTANGLE'
                o.data.size_y = n['areaHeight']
        elif kind=='spot':
            o.data.spot_size = math.radians(n.get('angle',45))
            o.data.shadow_soft_size = n.get('spotRadius', 0)
            o.data.spot_blend = n.get('penumbra', .15)
        else:
            o.data.shadow_soft_size = n.get('size',.1)
    elif kind=='model':
        shader = place_model(n, o)
    elif kind in ('terrain', 'forest', 'water', 'city', 'rain', 'snow'):
        shader = field_objects(n, o)
    elif kind!='group':
        shape = 'plume' if bounded_cloud(n) else kind
        item = dust_cloud(n) if kind == 'particles' else primitive(shape, name)
        item.parent = o
        shader = surface(n, [item], shared=kind != 'particles')
    return o,shader


nodes = {n['id']:build(n) for n in shot['nodes']}
if hair_count:
    print('FM_STATS ' + json.dumps({'hairCurves': hair_count}), flush=True)
if linked_copies:
    print('FM_STATS ' + json.dumps({'linkedPlacements': linked_copies}), flush=True)
share_packed_textures()
# Before adding the baked transform curves, any existing actions belong to
# imported assets or procedural animation (including rain and water).
source_animation = bool(bpy.data.actions)
mapping = output.identities(nodes, shot) if matte else {}
fill_lamps = animate(spec, nodes, obj)


def local_air(parent, options):
    # A bounded participating medium. The group sets the ellipsoid axes;
    # extinction is in world metres, independent of object scaling.
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=.5)
    envelope = bpy.context.object
    envelope.parent = parent
    envelope.name = parent.name + ' · Air'
    medium = bpy.data.materials.new(envelope.name)
    medium.use_nodes = True
    graph = medium.node_tree
    graph.nodes.remove(graph.nodes.get('Principled BSDF'))
    coords = graph.nodes.new('ShaderNodeTexCoord')
    radius = graph.nodes.new('ShaderNodeVectorMath')
    radius.operation = 'DISTANCE'
    radius.inputs[1].default_value = (.5, .5, .5)
    graph.links.new(coords.outputs['Generated'], radius.inputs[0])
    fade = graph.nodes.new('ShaderNodeMapRange')
    fade.interpolation_type = 'SMOOTHSTEP'
    fade.inputs['From Min'].default_value = .5 * (1 - options['falloff'])
    fade.inputs['From Max'].default_value = .5
    fade.inputs['To Min'].default_value = 1 / options['distance']
    fade.inputs['To Max'].default_value = 0
    graph.links.new(radius.outputs['Value'], fade.inputs['Value'])
    scatter = graph.nodes.new('ShaderNodeVolumeScatter')
    scatter.inputs['Anisotropy'].default_value = options['anisotropy']
    absorb = graph.nodes.new('ShaderNodeVolumeAbsorption')
    volume = graph.nodes.new('ShaderNodeAddShader')
    # Scatter by albedo and absorb its complement. Changing tint therefore
    # doesn't silently change the designated extinction distance.
    for i, part in enumerate((scatter, absorb)):
        part.inputs['Color'].default_value = rgba(options['color'])
        graph.links.new(fade.outputs['Result'], part.inputs['Density'])
        graph.links.new(part.outputs[0], volume.inputs[i])
    graph.links.new(volume.outputs[0], graph.nodes.get('Material Output').inputs['Volume'])
    envelope.data.materials.append(medium)


has_contacts = any(n.get('support') for n in shot['nodes'])
if has_contacts:
    from grounding import ground, meshes
if receiver_roots:
    link_lights(shot, nodes, receiver_roots, fill_lamps, meshes if has_contacts else None)
if has_contacts:
    ground(scene, spec, nodes)
if shot.get('fogHeight') and shot.get('fog'):
    for material in {s.material for o in bpy.data.objects if o.type == 'MESH' for s in o.material_slots if s.material}:
        low_mist(material, shot['fogHeight'], shot['fog'])

for n in shot['nodes']:
    if n.get('air'):
        local_air(nodes[n['id']][0], n['air'])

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

cut_cameras(scene, spec, nodes)
if hair_count and delivery:
    from portrait import bake_sway, bind_guards
    guard_count = bind_guards(nodes, shot['nodes'])
    if guard_count:
        print('FM_STATS ' + json.dumps({'hairGuardMeshes': guard_count}), flush=True)
    peak_sway = bake_sway(scene, spec)
    if peak_sway is not None:
        print('FM_STATS ' + json.dumps({'hairLagPercent': peak_sway}), flush=True)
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
    if film_filter in ('transport', 'guided'):
        transport.deliver(root, scene, spec, mapping)
    else:
        output.deliver(root, scene, spec, mapping, source_animation, library)
elif spec.get('preroll'):
    for f in range(scene.frame_start, scene.frame_end + 1):
        scene.frame_set(f)
    render.filepath = str(root/'frame-000001.png')
    bpy.ops.render.render(write_still=True)
else:
    bpy.ops.render.render(animation=True)
