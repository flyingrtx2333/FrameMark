export function useImageLayers(
  { layers, activeId, activeLayer, width, height, error, selection, selectedLayerIds, lastSelection },
  { checkpoint, createLayer, draw },
  { composite, localSelectionMask },
) {
  function selectedLayers() {
    return layers.value.filter((item) =>
      (selectedLayerIds.value.length ? selectedLayerIds.value : [activeId.value]).includes(item.id),
    )
  }

  function selectLayer(layer, event) {
    if (event?.metaKey || event?.ctrlKey || event?.shiftKey) {
      const ids = new Set(selectedLayerIds.value.length ? selectedLayerIds.value : [activeId.value])
      ids.has(layer.id) ? ids.delete(layer.id) : ids.add(layer.id)
      selectedLayerIds.value = [...ids]
    } else selectedLayerIds.value = [layer.id]
    activeId.value = layer.id
  }

  function groupLayers() {
    const selected = selectedLayers()
    if (!selected.length) return
    checkpoint()
    const group = createLayer('group', { name: '组', strokes: [] })
    selected.forEach((item) => (item.groupId = group.id))
    selectedLayerIds.value = [group.id]
  }

  function ungroupLayers() {
    const group = activeLayer.value
    if (group?.type !== 'group') return
    checkpoint()
    layers.value.forEach((item) => {
      if (item.groupId === group.id) delete item.groupId
    })
    layers.value = layers.value.filter((item) => item.id !== group.id)
    activeId.value = layers.value.at(-1)?.id || ''
    selectedLayerIds.value = []
  }

  async function mergeLayers(mode = 'selected') {
    const selected = selectedLayers(),
      ids = new Set(selected.map((item) => item.id))
    layers.value.forEach((item) => {
      if (ids.has(item.groupId)) ids.add(item.id)
    })
    if (mode === 'down') {
      const index = layers.value.indexOf(activeLayer.value)
      if (index < 1) return
      ids.add(layers.value[index - 1].id)
    }
    const candidates =
      mode === 'visible'
        ? layers.value.filter((item) => item.visible)
        : layers.value.filter((item) => ids.has(item.id))
    if (!candidates.length) return
    try {
      const output = document.createElement('canvas')
      await composite(output, candidates, { width: width.value, height: height.value }, false)
      checkpoint()
      const insertion = Math.max(...candidates.map((item) => layers.value.indexOf(item)))
      layers.value = layers.value.filter((item) => !candidates.includes(item))
      const layer = createLayer('image', { name: '合并图层', src: output.toDataURL('image/png') })
      layers.value.pop()
      layers.value.splice(Math.min(insertion, layers.value.length), 0, layer)
      selectedLayerIds.value = [layer.id]
      draw()
    } catch (reason) {
      error.value = reason.message
    }
  }

  function fillLayer(color) {
    checkpoint()
    createLayer('shape', { name: '填充图层', color })
  }

  function clippingMask() {
    const layer = activeLayer.value
    if (!layer || layer.locked || layers.value.indexOf(layer) < 1) return
    checkpoint()
    layer.clipToBelow = !layer.clipToBelow
    draw()
  }

  function addLayer() {
    checkpoint()
    createLayer('paint', { strokes: [] })
  }

  function duplicateLayer() {
    if (!activeLayer.value) return
    checkpoint()
    const source = [activeLayer.value, ...layers.value.filter((item) => item.groupId === activeId.value)],
      ids = new Map(source.map((item) => [item.id, crypto.randomUUID()]))
    for (const layer of source)
      createLayer(layer.type, {
        ...JSON.parse(JSON.stringify(layer)),
        id: ids.get(layer.id),
        groupId: ids.get(layer.groupId) || layer.groupId,
        name: `${layer.name} 副本`,
        x: layer.x + 20,
        y: layer.y + 20,
      })
    activeId.value = ids.get(source[0].id)
    selectedLayerIds.value = [activeId.value]
  }

  function deleteLayer() {
    if (!activeLayer.value || activeLayer.value.locked) return
    checkpoint()
    layers.value = layers.value.filter((layer) => layer.id !== activeId.value && layer.groupId !== activeId.value)
    activeId.value = layers.value.at(-1)?.id || ''
    selectedLayerIds.value = [activeId.value]
    draw()
  }

  function flip(axis) {
    if (!activeLayer.value) return
    checkpoint()
    if (axis === 'horizontal') activeLayer.value.flipX = !activeLayer.value.flipX
    else activeLayer.value.flipY = !activeLayer.value.flipY
    draw()
  }

  function layerOrder(direction) {
    if (!activeLayer.value) return
    const index = layers.value.indexOf(activeLayer.value),
      next = Math.max(0, Math.min(layers.value.length - 1, index + direction))
    if (index === next) return
    checkpoint()
    const [layer] = layers.value.splice(index, 1)
    layers.value.splice(next, 0, layer)
  }

  async function layerMask() {
    if (!activeLayer.value || activeLayer.value.locked) return
    checkpoint()
    const layer = activeLayer.value
    if (layer.mask) {
      delete layer.mask
      return
    }
    layer.mask = await localSelectionMask(layer)
    if (!layer.mask) {
      const target = document.createElement('canvas')
      target.width = layer.width
      target.height = layer.height
      const ctx = target.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, target.width, target.height)
      layer.mask = target.toDataURL('image/png')
    }
    selection.value = null
    draw()
  }

  async function loadLayerSelection() {
    if (!activeLayer.value) return
    const target = document.createElement('canvas'),
      selected = selectedLayers()
    await composite(
      target,
      layers.value.filter(
        (item) => selected.includes(item) || selected.some((group) => group.id === item.groupId),
      ),
      { width: width.value, height: height.value },
      false,
    )
    lastSelection.value = selection.value
    selection.value = { x: 0, y: 0, width: width.value, height: height.value, mask: target.toDataURL('image/png') }
  }

  function normalizeLayer() {
    const layer = activeLayer.value
    if (!layer) return
    for (const key of ['x', 'y', 'width', 'height', 'rotation']) {
      const value = Number(layer[key])
      layer[key] = Number.isFinite(value) ? value : 0
    }
    layer.width = Math.max(1, Math.min(4096, layer.width))
    layer.height = Math.max(1, Math.min(4096, layer.height))
    draw()
  }

  return {
    selectLayer,
    groupLayers,
    ungroupLayers,
    mergeLayers,
    fillLayer,
    clippingMask,
    addLayer,
    duplicateLayer,
    deleteLayer,
    flip,
    layerOrder,
    layerMask,
    loadLayerSelection,
    normalizeLayer,
  }
}
