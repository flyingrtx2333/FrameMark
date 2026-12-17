"""Cycles device, sampling policy and delivery configuration."""
import json
import bpy


def configure(scene, spec, root):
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
    delivery = spec.get('delivery')
    film_filter = (delivery or {}).get('filmFilter', 'default')
    scene.cycles.use_denoising = film_filter == 'default'
    if film_filter in ('detail', 'raw', 'transport', 'guided'):
        # Uniform integration inside one pixel, without resampling its neighbours.
        scene.cycles.pixel_filter_type = 'BOX'
    scene.cycles.max_bounces = 3
    scene.cycles.diffuse_bounces = 1
    scene.cycles.glossy_bounces = 2
    scene.cycles.sample_clamp_indirect = 4
    profile = spec.get('profile', 'standard')
    feature = profile == 'feature'
    cinema = feature or profile == 'cinema'
    if cinema or profile == 'draft':
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.adaptive_threshold = .008 if cinema else .09
        scene.cycles.adaptive_min_samples = min(scene.cycles.samples, 12 if cinema else 2)
        scene.cycles.max_bounces = 10 if cinema else 2
        scene.cycles.diffuse_bounces = 4 if cinema else 1
        scene.cycles.glossy_bounces = 5 if cinema else 1
        scene.cycles.transmission_bounces = 8 if cinema else 2
        scene.cycles.volume_bounces = 2 if cinema else 0
        scene.cycles.sample_clamp_indirect = 12 if cinema else 3
    if feature:
        # Preserve fine reflected detail and allow longer light paths through
        # layered glass. Spend extra samples on pixels that have not converged.
        scene.cycles.max_bounces = 16
        scene.cycles.diffuse_bounces = 6
        scene.cycles.glossy_bounces = 8
        scene.cycles.transmission_bounces = 12
        scene.cycles.transparent_max_bounces = 16
        scene.cycles.volume_bounces = 4
        scene.cycles.blur_glossy = .25
        scene.cycles.sample_clamp_indirect = 32
        scene.cycles.adaptive_threshold = .012
        scene.cycles.adaptive_min_samples = min(scene.cycles.samples, 16)
        if (spec.get('delivery') or {}).get('still'):
            render.image_settings.color_depth = '16'
    sampling = (delivery or {}).get('sampling', 'profile')
    if sampling == 'uniform':
        scene.cycles.use_adaptive_sampling = False
    elif sampling in ('indirect', 'variance', 'varianceGpu'):
        # Keep the path distribution fixed across cuts, repairs and guide frames.
        # In participating media an extra guaranteed bounce also extends noisy
        # scattering paths. Leave roulette and light termination alone there.
        scattering = shot.get('volume') or any(n.get('air') or n['kind'] == 'smoke' for n in shot['nodes'])
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.adaptive_min_samples = 16 if spec['samples'] >= 128 else 12
        scene.cycles.adaptive_threshold = .008 if spec['samples'] >= 128 or sampling == 'varianceGpu' else .012
        if not scattering:
            scene.cycles.min_light_bounces = 1
            scene.cycles.min_transparent_bounces = 2
            scene.cycles.light_sampling_threshold = 0.
    elif sampling in ('efficient', 'neural') and profile != 'draft' and spec['samples'] >= 16:
        # The requested samples remain the ceiling on every pixel. Give difficult
        # light transport (lens blur, shutter integration or volumes) a stricter
        # convergence target for the entire shot, including animated apertures.
        difficult = (cinema or render.use_motion_blur or shot.get('volume') or any(n.get('air') for n in shot['nodes'])
                     or any(n['kind'] == 'smoke' or
                            (n['kind'] == 'camera' and any(p.get('aperture') for p in spec['motion'][n['id']]))
                            for n in shot['nodes']))
        scene.cycles.use_adaptive_sampling = True
        if sampling == 'neural':
            scene.cycles.adaptive_threshold = .014 if difficult else .027
        elif feature and spec['samples'] >= 128:
            scene.cycles.adaptive_threshold = .032
        else:
            scene.cycles.adaptive_threshold = .018 if difficult else .032
        scene.cycles.adaptive_min_samples = 12 if difficult else 8
    if sampling == 'neural' or ((feature or sampling == 'efficient') and (spec.get('delivery') or {}).get('master')):
        scene.view_layers[0].cycles.pass_debug_sample_count = True
    if any(n['kind'] == 'smoke' and n.get('turbulence') for n in shot['nodes']):
        # Limit ray marching through procedural cloud envelopes at landscape scale.
        scene.cycles.volume_max_steps = 256 if cinema else 72
        scene.cycles.volume_step_rate = 1.0 if cinema else 4.0
        if shot.get('fogHeight') and shot.get('fog'):
            # Camera-only haze makes every surface appear potentially emissive
            # to the light tree, which would be rebuilt on every animation frame.
            scene.cycles.use_light_tree = False
    # Dense animated emissive meshes may spend longer rebuilding the tree
    # than tracing the frame. Keep MIS and the authored emission in both modes.
    if (delivery or {}).get('lightSampling') == 'classic':
        scene.cycles.use_light_tree = False
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
    scene.view_settings.exposure = shot.get('exposure', 0)
    if delivery:
        import output
        output.configure(scene, delivery)
        if (root/'assets.json').is_file():
            for file, expected in json.loads((root/'assets.json').read_text('utf8')).items():
                if output.digest(root/file) != expected:
                    raise ValueError('Asset checksum mismatch: '+file)
    prefs = bpy.context.preferences.addons['cycles'].preferences
    device = spec['device']
    required_gpu = (delivery or {}).get('requiredGpu')
    if required_gpu and device != 'OPTIX':
        raise RuntimeError('Expected OptiX on ' + required_gpu)
    if device != 'CPU':
        prefs.compute_device_type = device
        prefs.refresh_devices()
        for d in prefs.devices:
            d.use = d.type == device and (not required_gpu or d.name == required_gpu)
        if not any(d.use for d in prefs.devices):
            raise RuntimeError('No ' + device + ' device ' + (required_gpu or ''))
        scene.cycles.device = 'GPU'
        if device == 'OPTIX' and not feature:
            scene.cycles.denoiser = 'OPTIX'
            scene.cycles.denoising_use_gpu = True
    if feature:
        # Keep path tracing on the selected GPU. Use the same guided final
        # denoiser across devices without reserving more video memory for it.
        scene.cycles.denoiser = 'OPENIMAGEDENOISE'
        scene.cycles.denoising_quality = 'HIGH'
        scene.cycles.denoising_input_passes = 'RGB_ALBEDO_NORMAL'
        scene.cycles.denoising_prefilter = 'ACCURATE'
        scene.cycles.denoising_use_gpu = False
    return feature, cinema, sampling, film_filter
