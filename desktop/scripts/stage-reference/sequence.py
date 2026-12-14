"""Build a new, editable calibration level and a Sequencer camera cut track."""
import json
from pathlib import Path
import unreal as ue


root = Path(ue.Paths.convert_relative_path_to_full(ue.Paths.project_dir()))
spec = json.loads((root / 'layout.json').read_text(encoding='utf8'))
advanced = spec.get('exchange') == 2
if advanced:
    import sys
    sys.path.insert(0, str(root))
    import exchange
width, height = spec['resolution']
levels = ue.get_editor_subsystem(ue.LevelEditorSubsystem)
actors = ue.get_editor_subsystem(ue.EditorActorSubsystem)
assets = ue.AssetToolsHelpers.get_asset_tools()
library = ue.EditorAssetLibrary
duration = len(spec['frames'])
if library.does_asset_exist('/Game/Stage'):
    raise RuntimeError('Use an empty reference project')
if not levels.new_level('/Game/Stage'):
    raise RuntimeError('Cannot create stage')


def asset(name, kind, factory):
    item = assets.create_asset(name, '/Game', kind, factory())
    if not item:
        raise RuntimeError('Cannot create ' + name)
    return item


def save(item):
    if not library.save_loaded_asset(item, only_if_is_dirty=False):
        raise RuntimeError('Save failed ' + item.get_name())


def actor(kind, label, pose):
    x, y, z, roll, pitch, yaw, sx, sy, sz = pose
    obj = actors.spawn_actor_from_class(kind, ue.Vector(x, y, z), ue.Rotator(roll, pitch, yaw))
    obj.set_actor_label(label)
    obj.get_editor_property('root_component').set_mobility(ue.ComponentMobility.MOVABLE)
    obj.set_actor_scale3d(ue.Vector(sx, sy, sz))
    return obj


def material(index, values):
    mat = asset('Surface' + str(index), ue.Material, ue.MaterialFactoryNew)
    edit = ue.MaterialEditingLibrary
    prop = ue.MaterialProperty
    mat.set_editor_property('two_sided', True)
    tint = values.get('optics', {}).get('absorptionColor')
    if tint:
        values = dict(values, base=[(int(tint[i:i+2], 16)/255)**2.2 for i in (1, 3, 5)])
    for row, (target, value) in enumerate([
        (prop.MP_BASE_COLOR, values['base']), (prop.MP_ROUGHNESS, values['rough']),
        (prop.MP_METALLIC, values['metal']), (prop.MP_EMISSIVE_COLOR, values['emission']),
    ]):
        rgb = isinstance(value, list)
        node = edit.create_material_expression(mat, ue.MaterialExpressionConstant3Vector if rgb else ue.MaterialExpressionConstant, -350, row * 150)
        node.set_editor_property('constant' if rgb else 'r', ue.LinearColor(*value, 1) if rgb else value)
        if not edit.connect_material_property(node, '', target):
            raise RuntimeError('Material connection failed')
    if advanced:
        exchange.enhanced(mat, values)
    edit.recompile_material(mat)
    save(mat)
    return mat


def animate(obj, start, poses):
    binding = seq.add_possessable(obj)
    if len(poses) > 1:
        section = binding.add_track(ue.MovieScene3DTransformTrack).add_section()
        section.set_range(start, start + len(poses))
        channels = section.get_channels_by_type(ue.MovieSceneScriptingDoubleChannel)
        if len(channels) < 9:
            raise RuntimeError('Incomplete transform channels')
        for frame, values in enumerate(poses, start):
            for channel, number in zip(channels, values):
                channel.add_key(ue.FrameNumber(frame), number, interpolation=ue.MovieSceneKeyInterpolation.LINEAR)
    return binding


seq = asset('Shot', ue.LevelSequence, ue.LevelSequenceFactoryNew)
seq.set_display_rate(ue.FrameRate(*spec['rate']))
seq.set_playback_start(0)
seq.set_playback_end(duration)
materials = [material(i, values) for i, values in enumerate(spec['materials'])]
for element in spec['objects']:
    if advanced and element['kind'] in ('area', 'point'):
        lamp = exchange.emitter(actor, element)
        if len(element['poses']) > 1:
            animate(lamp, 0, element['poses'])
        continue
    light = element['kind'] == 'sun'
    obj = actor(ue.DirectionalLight if light else ue.StaticMeshActor, element['name'], element['poses'][0])
    if light:
        component = obj.get_component_by_class(ue.DirectionalLightComponent)
        component.set_intensity(element['power'])
        component.set_light_color(ue.LinearColor(*element['color'], 1))
    else:
        component = obj.get_component_by_class(ue.StaticMeshComponent)
        component.set_static_mesh(exchange.mesh(element['mesh']) if element.get('mesh')
                                  else ue.load_asset('/Engine/BasicShapes/' + element['shape']))
        component.set_material(0, materials[element['material']])
    if len(element['poses']) > 1:
        animate(obj, 0, element['poses'])

track = seq.add_track(ue.MovieSceneCameraCutTrack)
for cut in spec['cuts']:
    start, end = cut['start'], cut['end']
    poses = [f['pose'] for f in spec['frames'][start:end]]
    cam = actor(ue.CineCameraActor if advanced else ue.CameraActor, cut['name'], poses[0])
    component = cam.get_component_by_class(ue.CameraComponent)
    component.set_field_of_view(spec['frames'][start]['fov'])
    component.set_aspect_ratio(width / height)
    component.set_constraint_aspect_ratio(True)
    if spec.get('pathSamples'):
        post = component.get_editor_property('post_process_settings')
        # Capture the same instantaneous poses with a manual, unit exposure.
        for key, value in {
            'auto_exposure_method': ue.AutoExposureMethod.AEM_MANUAL,
            'auto_exposure_bias': 0.0, 'auto_exposure_apply_physical_camera_exposure': False,
            'motion_blur_amount': 0.0, 'vignette_intensity': 0.0, 'bloom_intensity': 0.0,
            'path_tracing_max_bounces': 16, 'path_tracing_enable_reference_dof': bool(advanced and spec['frames'][start].get('aperture')),
        }.items():
            post.set_editor_property('override_' + key, True)
            post.set_editor_property(key, value)
        component.set_editor_property('post_process_settings', post)
        component.set_editor_property('post_process_blend_weight', 1.0)
    binding = animate(cam, start, poses)
    angles = [f['fov'] for f in spec['frames'][start:end]]
    if advanced:
        exchange.optics(seq, binding, cam, start, spec['frames'][start:end], width/height)
    elif min(angles) != max(angles):
        lens = seq.add_possessable(component)
        lens.set_parent(binding)
        fov = lens.add_track(ue.MovieSceneFloatTrack)
        fov.set_property_name_and_path('FieldOfView', 'FieldOfView')
        keys = fov.add_section()
        keys.set_range(start, end)
        channel = keys.get_channels_by_type(ue.MovieSceneScriptingFloatChannel)[0]
        for i, value in enumerate(angles, start):
            channel.add_key(ue.FrameNumber(i), value, interpolation=ue.MovieSceneKeyInterpolation.LINEAR)
    section = track.add_section()
    section.set_range(start, end)
    section.set_camera_binding_id(seq.get_binding_id(binding))

preset = asset('Reference', ue.MoviePipelinePrimaryConfig, ue.MoviePipelinePrimaryConfigFactory)
if spec.get('pathSamples'):
    path_pass = preset.find_or_add_setting_by_class(ue.MoviePipelineDeferredPass_PathTracer)
    path_pass.reference_motion_blur = True
    aa = preset.find_or_add_setting_by_class(ue.MoviePipelineAntiAliasingSetting)
    aa.override_anti_aliasing = True
    aa.anti_aliasing_method = ue.AntiAliasingMethod.AAM_NONE
    aa.temporal_sample_count = 1
    aa.spatial_sample_count = spec['pathSamples']
    preset.find_or_add_setting_by_class(ue.MoviePipelineColorSetting).disable_tone_curve = True
    preset.find_or_add_setting_by_class(ue.MoviePipelineImageSequenceOutput_EXR)
    ue.log('FM_PATH_TRACER ' + str(aa.spatial_sample_count))
else:
    preset.find_or_add_setting_by_class(ue.MoviePipelineDeferredPassBase)
    preset.find_or_add_setting_by_class(ue.MoviePipelineImageSequenceOutput_PNG)
out = preset.find_or_add_setting_by_class(ue.MoviePipelineOutputSetting)
out.output_resolution = ue.IntPoint(width, height)
out.file_name_format = 'shot_{frame_number}'
out.zero_pad_frame_numbers = 6
out.output_directory = ue.DirectoryPath('{project_dir}/Frames')
out.override_existing_output = True
save(seq)
if spec.get('live'):
    # Standalone game mode needs a player. Keep the MRQ level free of
    # auto-playing actors so only the queue drives its sequence.
    player = actors.spawn_actor_from_class(ue.LevelSequenceActor, ue.Vector())
    player.set_sequence(seq)
    settings = ue.MovieSceneSequencePlaybackSettings(auto_play=True, hide_player=True, hide_hud=True)
    settings.set_editor_property('loop_count', ue.MovieSceneSequenceLoopCount(value=-1))
    player.set_editor_property('playback_settings', settings)
    ue.log('FM_LIVE_PLAYER ' + str(player.get_sequence().get_path_name()))
save(preset)
if not levels.save_current_level():
    raise RuntimeError('Saving the level failed')
ue.log('FM_STAGE_READY ' + str(duration))
