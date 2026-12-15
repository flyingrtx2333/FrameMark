export const airPresets = {
  soft: ['柔和薄雾', { distance: 25, color: '#c1d4eb', falloff: .5, anisotropy: .3 }],
  dusk: ['雨夜远景', { shape: 'box', distance: 15, color: '#9bc6ed', falloff: .44, anisotropy: .27,
    heightFade: .52, variation: .38, frequency: 4, seed: 8 }],
  floor: ['贴地薄雾', { shape: 'box', distance: 7, color: '#c2d7e5', falloff: .25, anisotropy: .34,
    heightFade: .97, variation: .65, frequency: 6, seed: 3 }],
  window: ['窗间微尘', { shape: 'box', distance: 13, color: '#ffe4c9', falloff: .57, anisotropy: .47,
    heightFade: .12, variation: .23, frequency: 3, seed: 5 }],
}

export const airFields = {
  distance: ['衰减距 m', .05, 10000, .05],
  falloff: ['边缘柔化', .05, 1, .05],
  anisotropy: ['各向异性', -.9, .9, .01],
  heightFade: ['高度衰减', 0, 1, .01, 0],
  clearNear: ['近景留清 m', 0, 10000, .05, 0],
  transition: ['过渡宽度 m', .01, 1000, .05, 1],
  variation: ['密度起伏', 0, 1, .01, 0],
  frequency: ['纹理频率', .1, 100, .1, 4],
  seed: ['纹理种子', 0, 9999, 1, 0],
}

export function validAir(air) {
  return air && typeof air === 'object' && !Array.isArray(air) &&
    (air.shape === undefined || ['ellipsoid', 'box'].includes(air.shape)) &&
    Object.entries(airFields).every(([key, [, min, max, , fallback]]) => {
      const v = air[key] === undefined ? fallback : air[key]
      return Number.isFinite(v) && v >= min && v <= max
    })
}
