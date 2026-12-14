import { pairCharacterImages } from '../../desktop/stage/character-files.mjs'
import { convertMmd } from '../../desktop/stage/mmd.mjs'

self.onmessage = async ({ data: { file, files } }) => {
  try {
    const result = /\.glb$/i.test(file.name)
      ? await pairCharacterImages(
          file,
          files.filter((f) => /\.(png|jpe?g)$/i.test(f.name)),
        )
      : await convertMmd(file, files)
    self.postMessage({ result })
  } catch (error) {
    self.postMessage({ error: error.message || '角色导入失败' })
  }
}
