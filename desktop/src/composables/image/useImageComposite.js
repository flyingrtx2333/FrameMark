export function useImageComposite(
  { canvas, layers, width, height },
  { props, brightness, contrast, saturation, blur, localUrls },
) {
  const imageCache = new Map()

  async function image(url) {
    if (imageCache.has(url)) return imageCache.get(url)
    const loading = (async () => {
      let source = url
      if (props.fetchImage && /^https?:/.test(url)) {
        const blob = await props.fetchImage(url)
        source = URL.createObjectURL(blob)
        localUrls.push(source)
      }
      return new Promise((resolve, reject) => {
        const img = new Image()
        img.crossOrigin = 'anonymous'
        img.onload = () => resolve(img)
        img.onerror = () => reject(new Error('图片加载失败，请检查素材地址后重试'))
        img.src = source
      })
    })()
    imageCache.set(url, loading)
    return loading
  }

  async function composite(
    target = canvas.value,
    sourceLayers = layers.value,
    dimensions = { width: width.value, height: height.value },
    filtered = true,
    clipping = true,
  ) {
    if (!target) return
    target.width = dimensions.width
    target.height = dimensions.height
    const ctx = target.getContext('2d')
    ctx.clearRect(0, 0, target.width, target.height)
    ctx.filter = filtered
      ? `brightness(${brightness.value}%) contrast(${contrast.value}%) saturate(${saturation.value}%) blur(${blur.value}px)`
      : 'none'
    for (const layer of sourceLayers) {
      if (!layer.visible || layer.type === 'group') continue
      let parent = layers.value.find((item) => item.id === layer.groupId),
        groupOpacity = 1,
        visible = true,
        depth = 0
      while (parent && depth++ < layers.value.length) {
        visible &&= parent.visible
        groupOpacity *= parent.opacity
        parent = layers.value.find((item) => item.id === parent.groupId)
      }
      if (!visible) continue
      const layerCanvas = document.createElement('canvas')
      layerCanvas.width = Math.max(1, layer.width)
      layerCanvas.height = Math.max(1, layer.height)
      const paint = layerCanvas.getContext('2d')
      if (layer.base) paint.drawImage(await image(layer.base), 0, 0, layer.width, layer.height)
      ctx.save()
      ctx.globalCompositeOperation = layer.blend || 'source-over'
      ctx.globalAlpha = layer.opacity * groupOpacity
      ctx.translate(layer.x + layer.width / 2, layer.y + layer.height / 2)
      ctx.rotate((layer.rotation * Math.PI) / 180)
      ctx.scale(layer.flipX ? -1 : 1, layer.flipY ? -1 : 1)
      ctx.translate(-layer.width / 2, -layer.height / 2)
      if (layer.type === 'image') paint.drawImage(await image(layer.src), 0, 0, layer.width, layer.height)
      else if (layer.type === 'text') {
        paint.fillStyle = layer.color
        paint.font = `${layer.fontSize}px sans-serif`
        paint.textBaseline = 'top'
        paint.fillText(layer.text, 0, 0)
      } else if (layer.type === 'shape') {
        paint.fillStyle = layer.color
        if (layer.shape === 'ellipse') {
          paint.beginPath()
          paint.ellipse(layer.width / 2, layer.height / 2, layer.width / 2, layer.height / 2, 0, 0, Math.PI * 2)
          paint.fill()
        } else paint.fillRect(0, 0, layer.width, layer.height)
      } else if (layer.type === 'gradient') {
        const gradient = paint.createLinearGradient(
          layer.from?.x || 0,
          layer.from?.y || 0,
          layer.to?.x ?? layer.width,
          layer.to?.y ?? layer.height,
        )
        gradient.addColorStop(0, layer.color)
        gradient.addColorStop(1, layer.endColor || 'transparent')
        paint.fillStyle = gradient
        paint.fillRect(0, 0, layer.width, layer.height)
      } else
        for (const stroke of layer.strokes || []) {
          const surface = stroke.clip ? document.createElement('canvas') : null
          if (surface) {
            surface.width = layerCanvas.width
            surface.height = layerCanvas.height
          }
          const brush = surface ? surface.getContext('2d') : paint
          brush.globalCompositeOperation = surface
            ? 'source-over'
            : stroke.erase
              ? 'destination-out'
              : 'source-over'
          brush.strokeStyle = stroke.color
          brush.lineWidth = stroke.size
          brush.lineCap = 'round'
          brush.lineJoin = 'round'
          brush.beginPath()
          stroke.points.forEach((point, index) =>
            index ? brush.lineTo(point.x, point.y) : brush.moveTo(point.x, point.y),
          )
          if (stroke.points.length === 1) brush.lineTo(stroke.points[0].x + 0.01, stroke.points[0].y)
          brush.stroke()
          if (surface) {
            brush.globalCompositeOperation = 'destination-in'
            brush.drawImage(await image(stroke.clip), 0, 0, layer.width, layer.height)
            paint.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over'
            paint.drawImage(surface, 0, 0)
          }
        }
      if (layer.mask) {
        paint.globalCompositeOperation = 'destination-in'
        paint.drawImage(await image(layer.mask), 0, 0, layer.width, layer.height)
        paint.globalCompositeOperation = 'source-over'
      }
      if (layer.clipToBelow && clipping) {
        let index = layers.value.findIndex((item) => item.id === layer.id) - 1
        while (index >= 0 && layers.value[index].clipToBelow) index--
        const base = layers.value[index]
        if (base) {
          const world = document.createElement('canvas'),
            mask = document.createElement('canvas')
          mask.width = layer.width
          mask.height = layer.height
          await composite(
            world,
            base.type === 'group' ? layers.value.filter((item) => item.groupId === base.id) : [base],
            { width: width.value, height: height.value },
            false,
            false,
          )
          const clip = mask.getContext('2d'),
            angle = (layer.rotation * Math.PI) / 180,
            sx = layer.flipX ? -1 : 1,
            sy = layer.flipY ? -1 : 1,
            a = sx * Math.cos(angle),
            b = -sy * Math.sin(angle),
            c = sx * Math.sin(angle),
            d = sy * Math.cos(angle),
            cx = layer.x + layer.width / 2,
            cy = layer.y + layer.height / 2
          clip.setTransform(a, b, c, d, layer.width / 2 - a * cx - c * cy, layer.height / 2 - b * cx - d * cy)
          clip.drawImage(world, 0, 0)
          paint.globalCompositeOperation = 'destination-in'
          paint.drawImage(mask, 0, 0)
          paint.globalCompositeOperation = 'source-over'
        }
      }
      if (layer.maskRect) {
        ctx.beginPath()
        ctx.rect(layer.maskRect.x, layer.maskRect.y, layer.maskRect.width, layer.maskRect.height)
        ctx.clip()
      }
      ctx.drawImage(layerCanvas, 0, 0)
      ctx.restore()
    }
    ctx.filter = 'none'
  }

  async function localPixels(layer) {
    const target = document.createElement('canvas')
    await composite(
      target,
      [
        {
          ...JSON.parse(JSON.stringify(layer)),
          x: 0,
          y: 0,
          rotation: 0,
          flipX: false,
          flipY: false,
          opacity: 1,
          blend: 'source-over',
          visible: true,
          groupId: null,
        },
      ],
      layer,
      false,
    )
    return target.getContext('2d').getImageData(0, 0, target.width, target.height)
  }

  return { composite, localPixels, image, imageCache }
}
