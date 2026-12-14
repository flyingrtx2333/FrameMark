// Author single-channel data maps in linear coverage. White marks a groove
// or a wet surface. glTF's V origin is the top row of the PNG.
import { crc32, deflateSync } from 'node:zlib'

function chunk(type, data) {
  const bytes = Buffer.alloc(12 + data.length)
  bytes.writeUInt32BE(data.length)
  bytes.write(type, 4)
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

function mask(width, height, data) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  const rows = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++) data.copy(rows, y * (width + 1) + 1, y * width, (y + 1) * width)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// The two islands are deliberately well inside the white/black regions,
// keeping mip filtering from introducing a false air film at the contact line.
export function contactMask() {
  return mask(64, 64, Buffer.alloc(64 * 64).fill(255, 0, 64 * 32))
}

// Split a revolved inner profile at the three-medium contact line. The wetted
// wall is owned by the liquid exactly once. Both meshes share the cut ring.
export function splitVessel(inner, level) {
  const index = inner.findIndex(([, y]) => y >= level)
  if (index < 1 || inner.some(([, y], i) => i && y < inner[i - 1][1])) throw Error('液位超出容器内壁')
  const [r, y] = inner[index - 1]
  const [r1, y1] = inner[index]
  const edge = [r + ((r1 - r) * (level - y)) / (y1 - y), level]
  return { edge, wet: [...inner.slice(0, index), edge], dry: [edge, ...inner.slice(y1 === level ? index + 1 : index)] }
}

// A feathered diffusion panel for practical lighting. The emissive socket
// takes an sRGB map, so encode the linear intensity exactly once here.
export function softboxMap({ center = [.5, .5], spread = [.32, .36] } = {}) {
  const w = 1024, h = 512
  const pixels = Buffer.alloc(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / (w - 1), v = y / (h - 1)
    const edge = Math.min(1, 6 * Math.min(u, v, 1 - u, 1 - v))
    const power = Math.exp(-(((u - center[0]) / spread[0]) ** 2 + ((v - center[1]) / spread[1]) ** 2))
    const linear = power * edge * edge * (3 - 2 * edge)
    const srgb = linear < .0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - .055
    pixels[y * w + x] = Math.round(255 * srgb)
  }
  return mask(w, h, pixels)
}

export function scratchMask({ width = 4096, height = 2048, mmPerTile = 512, seed = 1, count = 480 } = {}) {
  if (![width, height].every((x) => Number.isInteger(x) && x >= 16 && x <= 8192) ||
      !(mmPerTile >= 10 && mmPerTile <= 10000) || !Number.isInteger(count) || count < 0 || count > 20000)
    throw Error('划痕贴图参数无效')
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  const pixels = Buffer.alloc(width * height)
  const scale = width / mmPerTile
  for (let i = 0; i < count; i++) {
    const x = random() * width, y = random() * height
    const angle = (random() - .5) * (i % 3 === 0 ? Math.PI : 1.25)
    const u = Math.cos(angle), v = Math.sin(angle)
    const span = (1.2 + 21 * random() ** 3) * scale
    const curve = span * .22 * (random() - .5)
    const n = 1 + Math.floor(4 * random() ** 3)
    for (let k = 0; k < n; k++) {
      const offset = k * (.1 + .36 * random()) * scale
      const radius = (.025 + .092 * random() ** 2) * scale
      const strength = (45 + 210 * random() ** 1.8) / (1 + .42 * k)
      const steps = Math.ceil(span * (1 - random() * .35) * 2)
      for (let j = 0; j <= steps; j++) {
        const t = j / steps
        const across = offset + curve * t * (1 - t) + .08 * Math.sin(15 * t)
        const cx = x + u * j * .5 - v * across, cy = y + v * j * .5 + u * across
        const opacity = strength * Math.min(1, 11 * t, 8 * (1 - t))
        // Integrate sub-pixel line coverage and wrap through UV seams.
        const margin = radius + .6
        for (let py = Math.ceil(cy - margin); py <= cy + margin; py++) {
          const row = ((py % height + height) % height) * width
          for (let px = Math.ceil(cx - margin); px <= cx + margin; px++) {
            const coverage = Math.min(1, 2 * radius, margin - Math.hypot(px - cx, py - cy))
            const at = row + (px % width + width) % width
            if (coverage > 0) pixels[at] = Math.max(pixels[at], Math.round(opacity * coverage))
          }
        }
      }
    }
  }
  return mask(width, height, pixels)
}
