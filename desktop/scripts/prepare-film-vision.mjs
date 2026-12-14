// Pin the model at build time. The shipped desktop app runs the worker entirely offline.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
const directory = new URL('../.vendor/film/', import.meta.url)
const file = new URL('selfie_multiclass_256x256.tflite', directory)
const url = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite'
const valid = data => createHash('sha256').update(data).digest('hex') === 'c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0'
if (!valid(await readFile(file).catch(() => ''))) {
  const response = await fetch(url, {signal:AbortSignal.timeout(120000)})
  if (!response.ok) throw Error('人像分割模型下载失败 ' + response.status)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!valid(bytes)) throw Error('人像分割模型校验失败')
  await mkdir(directory, {recursive:true})
  await writeFile(file, bytes)
}
