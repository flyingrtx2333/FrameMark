import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { install } from './install-media-file.mjs'

const root = fileURLToPath(new URL('../.vendor/speech', import.meta.url))
const repo = 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17'
for (const [file, sha] of Object.entries({
  'tokens.txt':'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
  'model.int8.onnx':'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
})) {
  const source = host => `https://${host}/${repo}/resolve/main/${file}`
  await install(root,file,sha,source('huggingface.co'))
    .catch(() => install(root,file,sha,source('hf-mirror.com')))
}
await install(root,'MODEL_LICENSE','7dba975a2069691db4992b0592d70828b330d2f8a30a71450f4e152a554e84f8',
  'https://raw.githubusercontent.com/modelscope/FunASR/main/MODEL_LICENSE')
const vadVersion = 'v5.1.2'
for (const [file, source, hash] of [
  ['silero_vad.onnx','src/silero_vad/data/silero_vad.onnx','2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f'],
  ['VAD_LICENSE','LICENSE','2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b'],
]) {
  await install(root, file, hash, `https://raw.githubusercontent.com/snakers4/silero-vad/${vadVersion}/${source}`)
    .catch(() => install(root, file, hash, `https://cdn.jsdelivr.net/gh/snakers4/silero-vad@${vadVersion}/${source}`))
}
await fs.writeFile(path.join(root,'NOTICE.txt'),`SenseVoiceSmall by FunAudioLLM / Alibaba Group
https://huggingface.co/FunAudioLLM/SenseVoiceSmall
ONNX conversion by csukuangfj, https://huggingface.co/${repo}
Model license: MODEL_LICENSE
Silero VAD ${vadVersion} (MIT), https://github.com/snakers4/silero-vad, see VAD_LICENSE
sherpa-onnx (Apache-2.0), https://github.com/k2-fsa/sherpa-onnx
ONNX Runtime (MIT), https://github.com/microsoft/onnxruntime
`)
