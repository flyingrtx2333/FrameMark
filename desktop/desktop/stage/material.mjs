import { detailFields } from './environment-material.mjs'
import { noise } from './world.mjs'

// Sparse overrides. An untouched input keeps the imported material's value
// and texture connection. Values are in metres and degrees in the editor.
export const opticsFields = {
  ...detailFields,
  roughness: ['粗糙度', 0, 1, 0.01, 0.5],
  metallic: ['金属度', 0, 1, 0.01, 0],
  coat: ['清漆', 0, 1, 0.01, 0],
  coatRough: ['漆面粗糙度', 0, 1, 0.01, 0.1],
  anisotropy: ['各向异性', 0, 1, 0.01, 0],
  anisoAngle: ['拉丝角度 °', -360, 360, 1, 0],
  transmission: ['透射', 0, 1, 0.01, 0],
  ior: ['折射率', 1, 2.5, 0.001, 1.5],
  outsideIOR: ['外部介质折射率', 1, 2.5, 0.001, 1],
  absorptionDistance: ['吸收距离 m', 0, 1000, 0.01, 0],
}

// Earlier nodes are valid inputs. The last node supplies base colour.
// Bake one tile so interactive preview and the offline renderer see the same graph.
export const operators = {
  noise: '噪波',
  marble: '石纹',
  checker: '棋盘',
  ramp: '渐变',
  mix: '混合',
  multiply: '正片叠底',
}
export const tileSize = 256
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
export function tile(layers) {
  const N = tileSize
  const results = []
  for (const layer of layers) {
    const { op, scale, seed, a, b, amount } = layer
    const pixels = new Uint8Array(N * N * 4)
    const from = rgb(layer.from),
      to = rgb(layer.to)
    const input = results[a],
      other = results[b]
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const i = (y * N + x) * 4,
          u = x / N,
          v = y / N
        if (op === 'mix' || op === 'multiply') {
          for (let c = 0; c < 3; c++) {
            const left = input[i + c],
              right = other[i + c]
            pixels[i + c] = Math.round(left * (1 - amount) + amount * (op === 'mix' ? right : (left * right) / 255))
          }
        } else {
          let t
          if (op === 'checker') t = (Math.floor(u * scale) + Math.floor(v * scale)) % 2
          else if (op === 'ramp') t = u
          else {
            t = 0
            for (let j = 0; j < 4; j++) {
              const f = scale * (1 << j)
              const sample = (du, dv) => noise(du * f, dv * f, seed + j)
              // Wrap both axes with a continuous transition across tile edges.
              const top = sample(u, v) * (1 - u) + sample(u - 1, v) * u
              const bottom = sample(u, v - 1) * (1 - u) + sample(u - 1, v - 1) * u
              t += ((1 - v) * top + v * bottom) / (1 << j)
            }
            t =
              op === 'marble'
                ? Math.abs(Math.sin((u * scale + t * 2) * Math.PI)) ** 0.4
                : Math.min(1, Math.max(0, t - 0.43))
          }
          for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(from[c] + (to[c] - from[c]) * t)
        }
        pixels[i + 3] = 255
      }
    results.push(pixels)
  }
  return results.at(-1)
}
