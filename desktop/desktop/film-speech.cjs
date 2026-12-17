const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const path = require('node:path')
const fs = require('node:fs/promises')
const run = promisify(execFile)
const sampleRate = 16000
const chunkSeconds = 28

async function openRecognizer() {
  const root = __dirname.includes('app.asar') ? process.resourcesPath : path.resolve(__dirname, '..', '.vendor')
  const model = path.join(root, 'speech', 'model.int8.onnx')
  const tokens = path.join(root, 'speech', 'tokens.txt')
  const detector = path.join(root, 'speech', 'silero_vad.onnx')
  try {
    await Promise.all([fs.access(model), fs.access(tokens), fs.access(detector)])
    const { OfflineRecognizer, Vad } = require('sherpa-onnx-node')
    const vad = new Vad({ sampleRate, numThreads:1, provider:'cpu',
      sileroVad:{ model:detector, windowSize:512, threshold:.4, minSilenceDuration:.25,
        minSpeechDuration:.12, maxSpeechDuration:chunkSeconds },
    }, chunkSeconds + 2)
    const recognizer = await OfflineRecognizer.createAsync({
      featConfig: { sampleRate, featureDim: 80 },
      modelConfig: { senseVoice: { model, language: 'auto', useInverseTextNormalization: 1 },
        tokens, provider: 'cpu', numThreads: 3, debug: 0 },
    })
    return { recognizer, vad }
  } catch (cause) {
    throw new Error('本机语音识别引擎加载失败，请检查帧章安装包', { cause })
  }
}

// For long takes, cut near a pause. The next read starts at the exact sample we consumed.
function quietCut(samples) {
  const window = sampleRate / 10
  let best = samples.length, lowest = Infinity
  for (let end = samples.length; end > samples.length - sampleRate * 5; end -= window) {
    let energy = 0
    for (let i = end - window; i < end; i++) energy += samples[i] ** 2
    if (energy < lowest) {
      lowest = energy
      best = end - window / 2
    }
  }
  return best
}

function speechWindows(vad, samples) {
  const windows = []
  vad.reset()
  for (let i = 0; i < samples.length; i += 512) vad.acceptWaveform(samples.subarray(i, i + 512))
  vad.flush()
  while (!vad.isEmpty()) {
    const { start, samples:voice } = vad.front(false)
    windows.push({ start:start / sampleRate, end:(start + voice.length) / sampleRate })
    vad.pop()
  }
  return windows
}

async function recognizeClip({ recognizer, vad }, ffmpeg, item, signal, onSamples) {
  const duration = item.effectiveEnd - item.start
  const words = []
  for (let offset = 0; offset < duration - .01;) {
    signal.throwIfAborted()
    const length = Math.min(chunkSeconds, duration - offset)
    const { stdout } = await run(ffmpeg, ['-v', 'error', '-nostdin', '-ss', String(item.start + offset),
      '-i', item.input, '-t', String(length), '-map', '0:a:0', '-vn', '-ar', String(sampleRate), '-ac', '1',
      '-f', 'f32le', 'pipe:1'], { encoding: 'buffer', signal, timeout: 60000, maxBuffer: 2 * 1024 * 1024 })
    let samples = new Float32Array(stdout.buffer, stdout.byteOffset, stdout.length / 4)
    if (length < duration - offset && samples.length >= sampleRate * 10) {
      samples = samples.subarray(0, quietCut(samples))
    }
    if (samples.length < sampleRate * .05) break
    onSamples?.(samples, offset, sampleRate)
    const windows = speechWindows(vad, samples)
    if (windows.length) {
      const stream = recognizer.createStream()
      stream.acceptWaveform({ sampleRate, samples })
      const { tokens, timestamps, event } = await recognizer.decodeAsync(stream)
      if (!event || event.includes('<|Speech|>')) {
        let region = 0
        for (const [index, token] of tokens.entries()) {
          const text = token.replaceAll('▁', ' ')
          const time = offset + timestamps[index]
          if (!text || !Number.isFinite(time) || time >= duration) continue
          // Keep recognition context intact. Associate tokens with the nearest speech interval.
          while (region + 1 < windows.length && timestamps[index] >= (windows[region].end + windows[region + 1].start) / 2) region++
          words.push({ text, time, region:windows[region].start + offset })
        }
      }
    }
    offset += samples.length / sampleRate
  }
  return words
}

module.exports = { openRecognizer, recognizeClip }
