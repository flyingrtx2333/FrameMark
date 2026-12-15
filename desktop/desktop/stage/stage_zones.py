"""Partition scene-wide area lights by receiver, before creating Cycles objects."""


def split_zones(spec):
    shot = spec['shot']
    mix = shot.get('lightMix', {})
    if not mix.get('enabled'):
        return {}, set()
    source = {n['id']: n for n in shot['nodes']}
    roles = {}
    for key, node in source.items():
        if node['kind'] not in ('model', 'box', 'sphere', 'plane', 'torus', 'cylinder'):
            continue
        owner = node
        depth = 0
        while owner and not owner.get('lightZone'):
            depth += 1
            if depth > 65:
                raise ValueError('分区布光父子层级无效')
            owner = source.get(owner.get('parent'))
        if owner and owner['lightZone'] != 'neutral':
            roles.setdefault(owner['lightZone'], []).append(key)
    if not roles:
        return {}, set()
    individual = set()
    masks = {}
    motion = spec['motion']

    def emit(lamp, members, factor, mode, gain):
        key = lamp['id'] + ':zone:' + str(len(masks))
        while key in motion:
            key += '_'
        shot['nodes'].append(dict(lamp, id=key, lightMode=mode, reflectionGain=gain,
                                  power=lamp['power'] * factor))
        motion[key] = [dict(p, power=p['power'] * factor) for p in motion[lamp['id']]]
        masks[key] = (tuple(members), False)

    for key, lamp in source.items():
        mode = lamp.get('lightMode', 'full')
        if (lamp['kind'] != 'area' or mode == 'flag' or lamp.get('receiver')
                or lamp.get('bypassZones')):
            continue
        # Resolve per-emitter overrides before grouping. A neutral override
        # keeps the original emitter, including its existing specular split.
        groups = {}
        for role, ids in roles.items():
            pair = tuple(lamp.get('zoneOverride', {}).get(role, mix.get(role, (0, 0))))
            if mode == 'reflection':
                pair = (0, pair[1])
            elif lamp.get('indirectOnly') or lamp.get('reflectionGain') == 0:
                pair = (pair[0], 0)
            if any(pair):
                groups.setdefault(pair, []).extend(ids)
        if not groups:
            continue
        selected = tuple(sorted(k for members in groups.values() for k in members))
        individual.update(selected)
        masks[key] = (selected, True)
        for (direct, glossy), members in groups.items():
            if mode == 'reflection':
                emit(lamp, members, 2 ** glossy, mode, 1)
                continue
            # Split only the excess specular energy. stage_motion handles
            # the converse with its non-glossy fill, including animated power.
            d = 2 ** direct
            r = 0 if lamp.get('indirectOnly') else 2 ** glossy * lamp.get('reflectionGain', 1)
            emit(lamp, members, d, 'full', min(1, r / d))
            if r > d:
                emit(lamp, members, r - d, 'reflection', 1)
    return masks, individual


def owned_parts(nodes, keys):
    # Imported armatures and meshes belong to the nearest stage node.
    # Stop at child stage nodes even if they opt out of their parent's zone.
    boundaries = {root for root, _ in nodes.values()}
    for key in keys:
        stack = [nodes[key][0]]
        while stack:
            part = stack.pop()
            if part.type in ('MESH', 'CURVE', 'CURVES', 'VOLUME') and part.visible_camera:
                yield part
            stack.extend(child for child in part.children if child not in boundaries)
