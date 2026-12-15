import { nextTick } from 'vue'

export function useImageFiles(
  { checkpoint, createLayer },
  { props, emit, fileMode, error, localUrls, documentName, background, image, composite, flatten, fitCanvas },
) {
  async function importFile(event) {
    const file = event.target.files[0]
    if (!file) return
    try {
      const url = URL.createObjectURL(file)
      localUrls.push(url)
      const img = await image(url),
        scale = Math.min(1, 4096 / img.width, 4096 / img.height)
      checkpoint()
      if (fileMode.value === 'open') {
        documentName.value = file.name
        await flatten(url, { width: Math.round(img.width * scale), height: Math.round(img.height * scale) })
        await nextTick()
        fitCanvas()
      } else
        createLayer('image', {
          src: url,
          name: file.name,
          width: Math.round(img.width * scale),
          height: Math.round(img.height * scale),
        })
    } catch (reason) {
      error.value = reason.message
    } finally {
      event.target.value = ''
      fileMode.value = 'import'
    }
  }

  async function exportImage(save = false, options = {}) {
    try {
      const temp = document.createElement('canvas')
      await composite(temp)
      const output = document.createElement('canvas')
      output.width = options.width || temp.width
      output.height = options.height || temp.height
      const ctx = output.getContext('2d'),
        format = save ? 'image/png' : options.format || 'image/png'
      if (format === 'image/jpeg') {
        ctx.fillStyle = background.value
        ctx.fillRect(0, 0, output.width, output.height)
      }
      ctx.drawImage(temp, 0, 0, output.width, output.height)
      const blob = await new Promise((resolve) => output.toBlob(resolve, format, options.quality || 0.92))
      if (!blob) throw new Error('无法导出图片')
      const extension = format === 'image/jpeg' ? 'jpg' : format === 'image/webp' ? 'webp' : 'png'
      if (save) {
        const file = new File([blob], `${documentName.value || '图片'}.png`, { type: 'image/png' })
        if (save === 'ai') emit('ai', { ...props.source, imageFile: file, aiMode: options.aiMode || 'edit' })
        else emit('save', file)
        return
      }
      const url = URL.createObjectURL(blob),
        link = document.createElement('a')
      link.href = url
      link.download = `${documentName.value || '图片'}.${extension}`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (reason) {
      error.value = `图片保存失败：${reason.message}`
    }
  }

  return { importFile, exportImage }
}
