"""UE editor adapter for FrameMark's verified v2 geometry and camera samples."""
from pathlib import Path
import json
import struct
import unreal as ue


root = Path(ue.Paths.convert_relative_path_to_full(ue.Paths.project_dir())) / 'Inputs'
meshes, textures = {}, {}


def mesh(filename):
    if filename in meshes:
        return meshes[filename]
    path = root / filename
    if path.parent != root or path.suffix != '.bin':
        raise ValueError('Invalid geometry')
    data = path.read_bytes()
    if not data or len(data) % 96:
        raise ValueError('Incomplete triangle buffer')
    vertices, normals, uv, triangles = [], [], [], []
    for i, p in enumerate(struct.iter_unpack('<8f', data)):
        vertices.append(ue.Vector(*p[:3]))
        normals.append(ue.Vector(*p[3:6]))
        uv.append(ue.Vector2D(*p[6:]))
        if i % 3 == 2:
            triangles.append(ue.IntVector(i-2, i-1, i))
    buf = ue.GeometryScriptSimpleMeshBuffers()
    for key, value in (('vertices', vertices), ('normals', normals), ('uv0', uv), ('triangles', triangles)):
        buf.set_editor_property(key, value)
    geo = ue.DynamicMesh()
    ue.GeometryScript_MeshEdits.append_buffers_to_mesh(geo, buf)
    options = ue.GeometryScriptCreateNewStaticMeshAssetOptions()
    result = ue.GeometryScript_NewAssetUtils.create_new_static_mesh_asset_from_mesh(
        geo, '/Game/Geometry/' + path.stem, options)
    model = result[0] if isinstance(result, tuple) else result
    if not model:
        raise RuntimeError('Failed to import ' + filename)
    if not ue.EditorAssetLibrary.save_loaded_asset(model, only_if_is_dirty=False):
        raise RuntimeError('Failed to save geometry ' + filename)
    meshes[filename] = model
    return model


def texture(filename, role):
    cache = (filename, role)
    if cache not in textures:
        path = root / filename
        if path.parent != root:
            raise ValueError('Invalid map')
        task = ue.AssetImportTask()
        for key, value in [('filename', str(path)), ('destination_path', '/Game/Maps/'+role),
                           ('automated', True), ('save', True)]:
            task.set_editor_property(key, value)
        ue.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
        asset = task.get_objects()[0]
        asset.set_editor_property('srgb', role == 'color')
        if role != 'color':
            asset.set_editor_property('compression_settings', ue.TextureCompressionSettings.TC_NORMALMAP
                                      if role == 'normal' else ue.TextureCompressionSettings.TC_MASKS)
        ue.EditorAssetLibrary.save_loaded_asset(asset)
        textures[cache] = asset
    return textures[cache]


def enhanced(mat, values):
    edit, prop = ue.MaterialEditingLibrary, ue.MaterialProperty
    optics = values.get('optics', {})

    def scalar(value, slot, y):
        node = edit.create_material_expression(mat, ue.MaterialExpressionConstant, -350, y)
        node.set_editor_property('r', value)
        if not edit.connect_material_property(node, '', slot):
            raise RuntimeError('Unsupported material input ' + str(slot))

    # Some editor builds hide the two clear coat pins from Python.
    coat = getattr(prop, 'MP_CUSTOM_DATA0', None)
    rough = getattr(prop, 'MP_CUSTOM_DATA1', None)
    transmission = optics.get('transmission', 0)
    if transmission or values.get('opacity', 1) < 1:
        mat.set_editor_property('blend_mode', ue.BlendMode.BLEND_TRANSLUCENT)
        mat.set_editor_property('translucency_lighting_mode', ue.TranslucencyLightingMode.TLM_SURFACE_PER_PIXEL_LIGHTING)
        if transmission:
            mat.set_editor_property('refraction_method', ue.RefractionMode.RM_INDEX_OF_REFRACTION)
            scalar(optics.get('ior', 1.5), prop.MP_REFRACTION, 600)
        scalar(max(.01, values.get('opacity', 1)-transmission), prop.MP_OPACITY, 750)
    elif optics.get('coat'):
        mat.set_editor_property('shading_model', ue.MaterialShadingModel.MSM_CLEAR_COAT)
        if coat is None or rough is None:
            ue.log_warning('FM_APPROXIMATION coat pins unavailable for ' + mat.get_name())
            path = root.parent / 'differences.json'
            notes = json.loads(path.read_text(encoding='utf8'))
            notes.append(mat.get_name() + ' · UE 编辑器未开放清漆输入，使用 Clear Coat 默认强度和粗糙度')
            path.write_text(json.dumps(notes, ensure_ascii=False, indent=2), encoding='utf8')
        else:
            scalar(optics['coat'], coat, 600)
            scalar(optics.get('coatRough', .1), rough, 750)
    maps = values.get('maps', {})
    if not maps:
        return
    uv = edit.create_material_expression(mat, ue.MaterialExpressionTextureCoordinate, -1400, 0)
    for axis in ('u_tiling', 'v_tiling'):
        uv.set_editor_property(axis, values.get('repeat', 1))
    for i, (key, target, role, scale) in enumerate([
        ('map', prop.MP_BASE_COLOR, 'color', values['base']),
        ('normal', prop.MP_NORMAL, 'normal', None),
        ('roughMap', prop.MP_ROUGHNESS, 'data', values['rough']),
        ('metalMap', prop.MP_METALLIC, 'data', values['metal']),
        ('coatRoughMap', rough, 'data', optics.get('coatRough', .1))
    ]):
        if key not in maps or target is None:
            continue
        sample = edit.create_material_expression(mat, ue.MaterialExpressionTextureSample, -1000, i*350)
        sample.set_editor_property('texture', texture(maps[key], role))
        sample.set_editor_property('sampler_type', {'color': ue.MaterialSamplerType.SAMPLERTYPE_COLOR,
                                   'normal': ue.MaterialSamplerType.SAMPLERTYPE_NORMAL,
                                   'data': ue.MaterialSamplerType.SAMPLERTYPE_MASKS}[role])
        edit.connect_material_expressions(uv, '', sample, 'UVs')
        if scale is not None:
            multiply = edit.create_material_expression(mat, ue.MaterialExpressionMultiply, -550, i*350)
            edit.connect_material_expressions(sample, 'R' if role == 'data' else 'RGB', multiply, 'A')
            if isinstance(scale, list):
                col = edit.create_material_expression(mat, ue.MaterialExpressionConstant3Vector, -1000, i*350+180)
                col.set_editor_property('constant', ue.LinearColor(*scale, 1))
                edit.connect_material_expressions(col, '', multiply, 'B')
            else:
                multiply.set_editor_property('const_b', scale)
            sample = multiply
        if not edit.connect_material_property(sample, '', target):
            raise RuntimeError('Failed to connect ' + key)


def emitter(actor, item):
    kind, component_type = {'point': (ue.PointLight, ue.PointLightComponent),
                            'area': (ue.RectLight, ue.RectLightComponent)}[item['kind']]
    obj = actor(kind, item['name'], item['poses'][0])
    component = obj.get_component_by_class(component_type)
    component.set_editor_property('intensity_units', ue.LightUnits.LUMENS)
    # Unit exposure, with the same relative scale as emissive materials.
    # A photometric conversion on the lamps alone distorts that ratio.
    component.set_intensity(item['power'])
    component.set_light_color(ue.LinearColor(*item['color'], 1))
    if item['kind'] == 'area':
        component.set_source_width(item['width'])
        component.set_source_height(item['height'])
    else:
        component.set_source_radius(item['width'])
    if item.get('indirectOnly'):
        component.set_editor_property('specular_scale', 0.)
    return obj


def optics(seq, binding, camera, first, frames, aspect):
    comp = camera.get_cine_camera_component()
    filmback = comp.get_editor_property('filmback')
    filmback.set_editor_property('sensor_width', frames[0]['sensor'])
    filmback.set_editor_property('sensor_height', frames[0]['sensor']/aspect)
    comp.set_editor_property('filmback', filmback)
    comp.set_editor_property('current_focal_length', frames[0]['lens'])
    if not frames[0].get('aperture'):
        return
    focus = comp.get_editor_property('focus_settings')
    focus.set_editor_property('focus_method', ue.CameraFocusMethod.MANUAL)
    focus.set_editor_property('manual_focus_distance', frames[0]['focus'])
    comp.set_editor_property('focus_settings', focus)
    comp.set_editor_property('current_aperture', frames[0]['aperture'])
    lens = seq.add_possessable(comp)
    lens.set_parent(binding)
    for path, field in [('FocusSettings.ManualFocusDistance','focus'), ('CurrentAperture','aperture'),
                        ('CurrentFocalLength','lens')]:
        if all(f[field] == frames[0][field] for f in frames):
            continue
        track = lens.add_track(ue.MovieSceneFloatTrack)
        track.set_property_name_and_path(path.split('.')[-1], path)
        section = track.add_section()
        section.set_range(first, first+len(frames))
        channel = section.get_channels_by_type(ue.MovieSceneScriptingFloatChannel)[0]
        for index, state in enumerate(frames, first):
            channel.add_key(ue.FrameNumber(index), state[field], interpolation=ue.MovieSceneKeyInterpolation.LINEAR)
