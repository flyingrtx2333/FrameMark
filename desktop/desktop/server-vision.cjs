// Resize reference images before sending them to vision models.
  function resizeImageForVision(bytes, mimeType, { maxDimension, jpegQuality = 80 } = {}) {
    if (!maxDimension) return { bytes, mimeType }
    try {
      const { nativeImage } = require('electron')
      if (!nativeImage?.createFromBuffer) return { bytes, mimeType }
      let image = nativeImage.createFromBuffer(bytes)
      if (image.isEmpty()) return { bytes, mimeType }
      const { width, height } = image.getSize()
      const longest = Math.max(width, height)
      if (longest > maxDimension) {
        const scale = maxDimension / longest
        image = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' })
      }
      const compressed = image.toJPEG(jpegQuality)
      if (compressed.length && compressed.length < bytes.length) return { bytes: compressed, mimeType: 'image/jpeg' }
    } catch {}
    return { bytes, mimeType }
  }

module.exports = { resizeImageForVision }
