// Compare disjoint 4x4 patch means in compressed light. At high
// frequencies individual samples can differ even on converged edges.
// Rotate the patch origin across the screen, so a periodic surface can't
// put every sample on the same texel. Track the noisy tail as well.
export function patchError(mean, next, width, height, count, spp, exposure) {
  let sum = 0,
    unstable = 0,
    patches = 0
  const scale = Math.sqrt(count * spp) / (count + spp)
  const knee = (16 * 0.18) / exposure
  for (let y = 0; y + 3 < height; y += 8) {
    for (let x = 0; x + 3 < width; x += 8) {
      const offsetX = Math.min(width - 4, x + ((y >> 3) % 5))
      const offsetY = Math.min(height - 4, y + ((x >> 3) % 5))
      let a = 0,
        b = 0
      for (let row = 0; row < 4; row++) {
        let i = ((offsetY + row) * width + offsetX) * 4
        for (let k = 0; k < 4; k++, i += 4) {
          a += mean[i] * 0.25 + mean[i + 1] * 0.625 + mean[i + 2] * 0.125
          b += next[i] * 0.25 + next[i + 1] * 0.625 + next[i + 2] * 0.125
        }
      }
      const error = scale * Math.abs(Math.sqrt(a / (a + knee)) - Math.sqrt(b / (b + knee)))
      sum += error * error
      if (error > 0.08) unstable++
      patches++
    }
  }
  return patches ? { rms: Math.sqrt(sum / patches), tail: unstable / patches } : null
}

function pathLimit(quality) {
  return quality === 'high' ? 32 : quality === 'draft' ? 4 : 16
}

export function settled(quality, count, error) {
  // A null estimate keeps fixed-budget previews deterministic.
  return (
    count >= pathLimit(quality) ||
    (quality === 'high' && count >= 8 && error != null && error.rms < 0.032 && error.tail < 0.04) ||
    (quality === 'balanced' && count >= 8 && error != null && error.rms < 0.035 && error.tail < 0.05)
  )
}
