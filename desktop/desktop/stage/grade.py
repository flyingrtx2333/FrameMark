"""Non-destructive linear-light grading of a selected EXR object or material."""
import json
from pathlib import Path

import bpy


root = Path(__file__).resolve().parent
edit = json.loads((root/'grade.json').read_text('utf8'))
if edit.get('refineTransmission'):
    import sys
    sys.path.insert(0, str(root))
    from transmission import refine_frame

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.render.resolution_x, scene.render.resolution_y = edit['resolution']
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
scene.render.image_settings.color_depth = edit.get('depth', '8')
scene.view_settings.view_transform = edit['view']
scene.view_settings.look = edit['look']
scene.view_settings.exposure = edit['exposure']
scene.use_nodes = True
scene.camera = bpy.data.objects.new('Output', bpy.data.cameras.new('Output'))
scene.collection.objects.link(scene.camera)


def gain(offset):
    code = int(edit['tint'][offset:offset+2], 16) / 255
    value = code / 12.92 if code <= .04045 else ((code + .055) / 1.055) ** 2.4
    return value * 2 ** edit['ev']


graph = scene.node_tree
for i, file in enumerate(edit['files'], 1):
    if edit.get('layer'):
        import OpenImageIO as io
        import numpy as np
        if edit.get('refineTransmission'):
            data = refine_frame(file, edit['auxiliaries'][i-1])
        else:
            src = io.ImageInput.open(file)
            try:
                names = list(src.spec().channelnames)
                start = names.index(edit['layer']+'.Combined.R')
                data = src.read_image(0, 0, start, start+3, io.FLOAT)
            finally:
                src.close()
        pixels = np.ones((*data.shape[:2], 4), np.float32)
        pixels[:, :, :3] = data[::-1]
        preview = bpy.data.images.new('Linear', *edit['resolution'], alpha=False, float_buffer=True)
        preview.pixels.foreach_set(pixels.ravel())
        preview.save_render(str(root / ('frame-%06d.png' % i)), scene=scene)
        bpy.data.images.remove(preview)
        del pixels, data
        print('FM_GRADE', i, flush=True)
        continue
    graph.nodes.clear()
    image = bpy.data.images.load(file)
    base = graph.nodes.new('CompositorNodeImage')
    base.image = image
    base.layer = 'Composite' if edit['composite'] else 'ViewLayer'
    matte = graph.nodes.new('CompositorNodeCryptomatteV2')
    matte.source = 'IMAGE'
    guide = bpy.data.images.load(edit['auxiliaries'][i-1]) if edit.get('auxiliaries') else image
    matte.image = guide
    matte.layer_name = 'ViewLayer.CryptoMaterial' if edit['materials'] else 'ViewLayer.CryptoObject'
    matte.matte_id = ','.join(edit['mask'])
    mix = graph.nodes.new('CompositorNodeMixRGB')
    mix.blend_type = 'MULTIPLY'
    graph.links.new(matte.outputs['Matte'], mix.inputs[0])
    graph.links.new(base.outputs[0], mix.inputs[1])
    mix.inputs[2].default_value = (gain(1), gain(3), gain(5), 1)
    graph.links.new(mix.outputs[0], graph.nodes.new('CompositorNodeComposite').inputs[0])
    scene.render.filepath = str(root / ('frame-%06d.png' % i))
    bpy.ops.render.render(write_still=True)
    if guide != image:
        bpy.data.images.remove(guide)
    bpy.data.images.remove(image)
    print('FM_GRADE', i, flush=True)
