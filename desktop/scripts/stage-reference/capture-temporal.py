"""Capture paired, uncompressed AgX previews from the transport renderer."""
import json
from pathlib import Path
import runpy
import sys

root = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
sys.path.insert(0, str(root))
import transport

deliver, prepare, review = transport.deliver, transport.prepare, transport.review
spatial = {}


def capture(directory, scene, spec, *args):
    if spec['samples'] == 256:
        scene.cycles.seed = 391
    config = {key: getattr(scene.cycles, key) for key in (
        'use_light_tree', 'sample_clamp_indirect', 'max_bounces', 'use_adaptive_sampling',
        'seed', 'use_animated_seed', 'pixel_filter_type', 'samples', 'device')}
    config.update(view=scene.view_settings.view_transform, look=scene.view_settings.look,
                  blender=transport.bpy.app.version_string, backend=spec['device'])
    (root / 'settings.json').write_text(json.dumps(config, indent=2))
    return deliver(directory, scene, spec, *args)


def remember(paths, size, fast=False):
    data = prepare(paths, size, fast)
    number = int(paths[0].stem.split('-')[-1]) + 1
    spatial[number] = data[1] + data[2]
    return data


def save(scene, image, pixels, path):
    # Use the same optics for both branches, then change only the view depth.
    number = int(path.stem.split('-')[-1])
    if scene.cycles.samples == 64:
        frames = [('spatial', spatial.pop(number)), ('temporal', pixels)]
    else:
        frames = [('reference', pixels)]
        spatial.pop(number)
    fmt = scene.render.image_settings
    for name, data in frames:
        folder = root / name
        folder.mkdir(exist_ok=True)
        review(scene, image, data, path)
        fmt.file_format, fmt.color_mode, fmt.color_depth = 'PNG', 'RGB', '8'
        image.save_render(str(folder / path.name), scene=scene)
        fmt.file_format, fmt.color_mode, fmt.color_depth = 'OPEN_EXR_MULTILAYER', 'RGBA', '32'
        fmt.exr_codec = 'NONE'


transport.deliver, transport.prepare, transport.review = capture, remember, save
runpy.run_path(str(root / 'engine.py'), run_name='__main__')
