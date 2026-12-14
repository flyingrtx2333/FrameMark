// MediaPipe SelfieMulticlass. Run in a dedicated worker so model loading and CPU
// inference don't block scrubbing. Only the person and skin mattes leave this worker.
import { ImageSegmenter } from '@mediapipe/tasks-vision'
import loader from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url'
import binary from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url'
import model from '../../.vendor/film/selfie_multiclass_256x256.tflite?url'

// Vite uses module workers in development, while the packaged worker can
// load MediaPipe's classic WASM factory directly with importScripts().
if (import.meta.env.DEV) {
  self.custom_dbg = console.warn
  self.import = async () => {
    const {default:source} = await import('../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?raw')
    const url = URL.createObjectURL(new Blob([source,'\nself.ModuleFactory=ModuleFactory'],{type:'text/javascript'}))
    try { await import(/* @vite-ignore */ url) } finally { URL.revokeObjectURL(url) }
  }
}
let engine
async function setup() {
  const absolute = path => new URL(path, self.location.origin).href
  return ImageSegmenter.createFromOptions({
    wasmLoaderPath:absolute(loader), wasmBinaryPath:absolute(binary),
  }, {
    baseOptions:{ modelAssetPath:absolute(model), delegate:'CPU' },
    runningMode:'VIDEO', outputConfidenceMasks:true, outputCategoryMask:false,
  })
}

self.onmessage = async ({data:{frame,time,faceOnly}}) => {
  try {
    engine ||= await setup()
    engine.segmentForVideo(frame, time, result => {
      const masks = result.confidenceMasks
      const background = masks[0].getAsFloat32Array()
      const body = masks[2].getAsFloat32Array()
      const face = masks[3].getAsFloat32Array()
      const pixels = new Uint8ClampedArray(background.length * 4)
      let area = 0
      for (let i=0; i<background.length; i++) {
        const opacity = Math.max(0, Math.min(1, (1 - background[i] - .14) / .72))
        pixels[4*i] = 255 * opacity
        pixels[4*i+1] = 255 * Math.min(opacity, body[i]+face[i])
        if (faceOnly) pixels[4*i+2] = 255 * face[i]
        pixels[4*i+3] = 255
        area += opacity
      }
      self.postMessage({pixels, width:masks[0].width, height:masks[0].height, area:area/background.length}, [pixels.buffer])
    })
  } catch (error) {
    self.postMessage({error:String(error.message || error)})
  } finally {
    frame.close()
  }
}
