"""Non-destructive linear-light grading of a selected EXR object or material."""
import json
from pathlib import Path

import bpy


root = Path(__file__).resolve().parent
edit = json.loads((root/'grade.json').read_text('utf8'))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.render.resolution_x, scene.render.resolution_y = edit['resolution']
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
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
    graph.nodes.clear()
    image = bpy.data.images.load(file)
    base = graph.nodes.new('CompositorNodeImage')
    base.image = image
    base.layer = 'Composite' if edit['composite'] else 'ViewLayer'
    matte = graph.nodes.new('CompositorNodeCryptomatteV2')
    matte.source = 'IMAGE'
    matte.image = image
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
    bpy.data.images.remove(image)
    print('FM_GRADE', i, flush=True)
