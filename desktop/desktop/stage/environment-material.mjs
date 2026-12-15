// Explicit, sparse overrides. Texture-backed channels stay connected.
export const detailFields = {
  grain: ['微表面', 0, 1, .01, 0],
  dust: ['积灰', 0, 1, .01, 0],
  wetness: ['湿痕', 0, 1, .01, 0],
  edgeWear: ['边缘磨损', 0, 1, .01, 0],
  detailScale: ['纹理倍率', .05, 50, .05, 1],
  detailSeed: ['纹理种子', 0, 9999, 1, 0],
}

export const environmentPresets = {
  carPaint: ['汽车漆', { roughness: .32, metallic: .38, coat: 1, coatRough: .115, grain: .035 }],
  steel: ['不锈钢', { roughness: .29, metallic: 1, anisotropy: .52, grain: .085 }],
  rubber: ['轮胎橡胶', { roughness: .74, metallic: 0, ior: 1.52, grain: .38 }],
  hide: ['粒面皮革', { roughness: .53, metallic: 0, coat: .16, coatRough: .35, grain: .44 }],
  varnish: ['清漆木材', { roughness: .56, metallic: 0, coat: .6, coatRough: .24, grain: .13 }],
  concrete: ['混凝土', { roughness: .87, metallic: 0, grain: .76, detailScale: .55 }],
  pavement: ['雨后路面', { roughness: .8, metallic: 0, grain: .65, wetness: .85, detailScale: .4 }],
  window: ['窗玻璃', { roughness: .035, metallic: 0, transmission: 1, ior: 1.52 }],
}

export function environmentOptics(key, maps, source) {
  const result = { ...environmentPresets[key][1] }
  if (maps?.mr || source?.roughMap) delete result.roughness
  if (maps?.mr || source?.metalMap) delete result.metallic
  if (source?.coatRoughMap) delete result.coatRough
  return result
}
