// @ts-check
/** Capture synchronously, before Chromium clears the drag or clipboard store.
 * @param {DataTransfer} data */
export function promptImages(data) {
  const files = Array.from(data.files || [])
  if (!files.length) {
    for (const item of data.items || []) {
      const file = item.kind === 'file' && item.getAsFile()
      if (file) files.push(file)
    }
  }
  if (files.length) return { files, sources: [] }
  const html = data.getData('text/html')
  if (html) {
    // Template contents stay inert, including unrelated scripts and tracking pixels.
    const template = document.createElement('template')
    template.innerHTML = html
    template.content.querySelectorAll('style,script').forEach(node => node.remove())
    const images = Array.from(template.content.querySelectorAll('img[src]'))
    if (images.length && !template.content.textContent.trim()) {
      return { files, sources: images.map(image => image.getAttribute('src').trim()) }
    }
  }
  const text = data.getData('text/plain').trim()
  const source = data.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#')) || text
  const image = /^data:image\//i.test(source) || /^https:\/\/\S+\.(?:png|jpe?g|webp|gif|avif)(?:[?#]\S*)?$/i.test(source)
  return { files, sources: image ? [source] : [] }
}

/** @param {string} source */
async function decodeImage(source) {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.referrerPolicy = 'no-referrer'
  const timer = setTimeout(() => image.removeAttribute('src'), 15000)
  try {
    image.src = source
    await image.decode()
  } catch {
    throw new Error('无法读取网页图片，请复制图片本身或拖入本地文件')
  } finally {
    clearTimeout(timer)
  }
  if (image.naturalWidth * image.naturalHeight > 32000000) throw new Error('图片尺寸过大')
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  canvas.getContext('2d').drawImage(image, 0, 0)
  /** @type {Blob} */
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('无法转换图片')
  return new File([blob], 'image.png', { type: blob.type })
}

/** @param {File|string} item */
export async function promptImageFile(item) {
  if (typeof item === 'string') {
    if (!/^data:image\/(?:png|jpeg|webp|gif|avif|bmp);/i.test(item) && !/^https:\/\//i.test(item)) {
      throw new Error('无法读取图片地址，请复制图片本身或拖入本地文件')
    }
    return decodeImage(item)
  }
  if (item.type && !['image/gif','image/avif','image/bmp','image/tiff'].includes(item.type)) return item
  const url = URL.createObjectURL(item)
  try { return await decodeImage(url) }
  finally { URL.revokeObjectURL(url) }
}
