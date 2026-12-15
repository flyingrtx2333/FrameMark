"""Opt-in Cycles layers over the authored Principled inputs, in object space."""


def surface_weather(shader, options, math_node):
    if not options or not any(options.get(k) for k in ('dust', 'grain', 'wetness', 'edgeWear')):
        return
    tree = shader.id_data
    new, link = tree.nodes.new, tree.links.new
    coord = new('ShaderNodeTexCoord').outputs['Object']
    seed = options.get('detailSeed', 0)
    scale = options.get('detailScale', 1)

    def calc(op, *values, clamp=False):
        return math_node(tree, op, *values, clamp=clamp)

    def noise(frequency, offset):
        tex = new('ShaderNodeTexNoise')
        tex.noise_dimensions = '4D'
        tex.inputs['Scale'].default_value = frequency * scale
        tex.inputs['Detail'].default_value = 2.5
        tex.inputs['W'].default_value = seed + offset
        link(coord, tex.inputs['Vector'])
        return tex.outputs['Fac']

    def read(socket):
        return socket.links[0].from_socket if socket.is_linked else socket.default_value

    def blend(name, amount, target):
        dest = shader.inputs[name]
        original = read(dest)
        delta = calc('SUBTRACT', target, original)
        link(calc('MULTIPLY_ADD', amount, delta, original), dest)

    def tint(mask, color, mode):
        dest = shader.inputs['Base Color']
        mix = new('ShaderNodeMixRGB')
        mix.blend_type = mode
        link(mask, mix.inputs[0])
        if dest.is_linked:
            link(read(dest), mix.inputs[1])
        else:
            mix.inputs[1].default_value = dest.default_value
        mix.inputs[2].default_value = (*color, 1)
        link(mix.outputs[0], dest)

    if strength := options.get('grain'):
        height = noise(360, .15)
        bump = new('ShaderNodeBump')
        bump.inputs['Distance'].default_value = .00022 / scale
        bump.inputs['Strength'].default_value = strength
        normal = shader.inputs['Normal']
        if normal.is_linked:
            link(read(normal), bump.inputs['Normal'])
        link(height, bump.inputs['Height'])
        link(bump.outputs[0], normal)
        rough = shader.inputs['Roughness']
        shift = calc('SUBTRACT', height, .5)
        link(calc('MULTIPLY_ADD', shift, strength * .38, read(rough), clamp=True), rough)

    geo = new('ShaderNodeNewGeometry') if any(options.get(k) for k in ('edgeWear', 'dust', 'wetness')) else None
    if strength := options.get('edgeWear'):
        # Convex geometry only. Flat triangles should not become painted borders.
        edge = calc('MULTIPLY_ADD', geo.outputs['Pointiness'], 12., -6.12, clamp=True)
        wear = calc('MULTIPLY', edge, calc('MULTIPLY', noise(74, 3.), strength))
        blend('Roughness', wear, .58)
        blend('Coat Weight', wear, 0.)
        tint(wear, (.42, .39, .34), 'MIX')

    if options.get('dust') or options.get('wetness'):
        axis = new('ShaderNodeSeparateXYZ')
        link(geo.outputs['True Normal'], axis.inputs[0])
        up = calc('MAXIMUM', axis.outputs['Z'], 0.)
        patches = noise(3.6, 5.)
        if strength := options.get('dust'):
            deposit = calc('MULTIPLY_ADD', up, .88, .12)
            dust = calc('MULTIPLY', deposit, calc('MULTIPLY', patches, strength))
            blend('Roughness', dust, .92)
            blend('Metallic', dust, 0.)
            blend('Coat Weight', dust, 0.)
            tint(dust, (.33, .29, .25), 'MIX')
        if strength := options.get('wetness'):
            breakup = calc('MULTIPLY_ADD', noise(36, 9.), .24, patches)
            pooled = calc('MULTIPLY_ADD', breakup, -7., 4.76, clamp=True)
            slope = calc('MULTIPLY_ADD', up, .72, .28)
            wet = calc('MULTIPLY', pooled, calc('MULTIPLY', slope, strength))
            tint(wet, (.57, .59, .61), 'MULTIPLY')
            blend('Roughness', wet, calc('MINIMUM', read(shader.inputs['Roughness']), .18))
            blend('Coat Weight', wet, 1.)
            blend('Coat Roughness', wet, .065)
            blend('Coat IOR', wet, 1.333)
