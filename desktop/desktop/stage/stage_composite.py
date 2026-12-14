"""Configure linear transport or review compositing before scene assembly."""


def denoise_lighting(graph, layers):
    # Preserve primary-ray light sources, signs and the sky. Only filter
    # residual transport, including light reflected from those sources.
    def combine(operation, a, b):
        mix = graph.nodes.new('CompositorNodeMixRGB')
        mix.blend_type = operation
        mix.inputs[0].default_value = 1.
        mix.use_clamp = False
        graph.links.new(a, mix.inputs[1])
        graph.links.new(b, mix.inputs[2])
        return mix.outputs[0]

    direct = combine('ADD', layers['Emit'], layers['Env'])
    lighting = combine('SUBTRACT', layers['Image'], direct)
    denoise = graph.nodes.new('CompositorNodeDenoise')
    denoise.prefilter = 'ACCURATE'
    denoise.quality = 'HIGH'
    denoise.inputs['HDR'].default_value = True
    graph.links.new(lighting, denoise.inputs['Image'])
    for guide in ('Normal', 'Albedo'):
        graph.links.new(layers['Denoising ' + guide], denoise.inputs[guide])
    return combine('ADD', denoise.outputs[0], direct)



def configure(scene, spec, root, film_filter, cinema, rgb, rgba):
    world = scene.world
    shot = spec['shot']
    render = scene.render
    device = spec['device']
    flat_mist = shot.get('fog') and not shot.get('fogHeight')
    if film_filter == 'detail':
        # Keep compositing on the CPU. Offload only the denoiser on OptiX
        # for smaller frames to leave VRAM headroom for the scene.
        if device == 'OPTIX' and render.resolution_x * render.resolution_y <= 2560 * 1440:
            render.compositor_denoise_device = 'GPU'
        layer = scene.view_layers[0]
        layer.cycles.denoising_store_passes = True
        layer.use_pass_emit = layer.use_pass_environment = True
    if film_filter in ('transport', 'guided'):
        import transport
        if flat_mist:
            world.mist_settings.use_mist = True
            world.mist_settings.start = 0
            world.mist_settings.depth = 1 / shot['fog']
            world.mist_settings.falloff = 'LINEAR'
            scene.view_layers[0].use_pass_mist = True
            spec['mist'] = rgb(shot.get('haze', shot['sky']))
        transport.configure(scene, spec, root)
    elif flat_mist or shot.get('bloom') or film_filter == 'detail':
        scene.use_nodes = True
        graph = scene.node_tree
        layers = graph.nodes.get('Render Layers')
        image = denoise_lighting(graph, layers.outputs) if film_filter == 'detail' else layers.outputs['Image']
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
