import * as T from 'three'
import { characterReport } from '../../desktop/stage/character.mjs'
import celShading from './celShading.glsl?raw'

const roles = new Map(Object.entries({
  face: 1, eyes: 2, eye: 2, ink: 3, decal: 3, skin: 4, hair: 5, hair_inner: 6,
  streak: 7, metal: 8, silver: 8, pearl: 8, lacquer: 8, brushed: 8, gem: 9,
  silk: 10, lining: 11, satin: 12, fabric: 13, wing: 13, scale: 13, leather: 13,
}))

// Keep Three's skinning, blend shapes, UV sets, colour space and alpha handling.
// Replace only the outgoing radiance, before the display transform.
function paint(source, role, headSpace) {
  const authored = roles.has(source.userData.wardrobe)
  const material = new T.MeshLambertMaterial({
    map: source.map, color: authored && source.map ? 0xffffff : source.color,
    vertexColors: source.vertexColors && !(authored && role === 2 && source.map),
    side: source.side, transparent: source.transparent, opacity: source.opacity, depthWrite: source.depthWrite,
    alphaTest: source.alphaTest, alphaMap: source.alphaMap, toneMapped: false,
  })
  material.onBeforeCompile = shader => {
    shader.uniforms.headSpace = { value: headSpace }
    shader.uniforms.celRole = { value: role }
    shader.uniforms.painted = { value: authored }
    shader.fragmentShader = celShading + shader.fragmentShader.replace('#include <opaque_fragment>',
      'outgoingLight = celColor(diffuseColor.rgb, normal, vViewPosition) * vec3(.917,.882,.906);\n#include <opaque_fragment>')
  }
  return material
}

function contour(color, width) {
  const mat = new T.MeshLambertMaterial({ color: 0, emissive: color, side: T.BackSide, toneMapped: false })
  mat.onBeforeCompile = shader => {
    shader.uniforms.lineWidth = { value: width }
    // BackSide reverses the transformed normal. Expand after skinning.
    shader.vertexShader = 'uniform float lineWidth;\n' + shader.vertexShader.replace('#include <project_vertex>',
      '#include <project_vertex>\nmvPosition.xyz -= normalize(transformedNormal) * lineWidth;\ngl_Position = projectionMatrix * mvPosition;')
  }
  return mat
}

export function isHead(object) {
  return object.isBone && ['head', '頭'].includes(object.name.toLowerCase())
}

export function isCharacterModel(gltf, asset) {
  return !!(asset?.characterId || asset?.key || asset?.source?.split(':')[0] === 'character' ||
    gltf.parser?.json.skins?.length || gltf.parser?.json.materials?.some(m => m.extras?.wardrobe === 'face'))
}

// The eye plane follows the head bone through turns. Use rest bounds once,
// without recomputing the animated vertex bounds every frame.
export function celInspection(gltf, bounds, head) {
  const { scene: model, parser } = gltf
  const rows = characterReport(parser.json).rows
  const headSpace = new T.Matrix4()
  const rest = head?.matrixWorld.clone() || new T.Matrix4()
  const surfaces = [], painted = new Map()
  const face = new T.Box3(), eyes = new T.Box3()
  model.traverse(object => {
    if (!object.isMesh) return
    const source = object.material
    const convert = m => {
      const inferred = rows[parser.associations.get(m)?.materials]?.role
      const role = roles.get(m.userData.wardrobe) ?? roles.get(inferred) ?? 0
      if (role === 1 || role === 2) {
        const box = role === 1 ? face : eyes
        box.expandByObject(object)
      }
      if (painted.has(m)) return painted.get(m)
      if (!role && (m.isMeshBasicMaterial || inferred === 'glass' || inferred === 'light')) return m
      const material = paint(m, role, headSpace)
      material.userData.role = role
      painted.set(m, material)
      return material
    }
    const material = Array.isArray(source) ? source.map(convert) : convert(source)
    surfaces.push({ object, source, material })
  })
  const height = bounds.getSize(new T.Vector3()).y
  const origin = eyes.isEmpty() ? (head?.getWorldPosition(new T.Vector3()) || bounds.getCenter(new T.Vector3()))
    : eyes.getCenter(new T.Vector3())
  const unit = face.getSize(new T.Vector3()).x * .45 || height * .041 || .01
  const space = new T.Matrix4().makeScale(1/unit, 1/unit, 1/unit)
    .multiply(new T.Matrix4().makeTranslation(-origin.x,-origin.y,-origin.z)).multiply(rest)
  const inverse = new T.Matrix4()
  const skinLine = contour(0x8a5d6a,unit*.008)
  const hairLine = contour(0x796396,unit*.006)
  const skip = new T.MeshBasicMaterial({ visible: false })
  const line = m => {
    if (m.userData.role === 1 || m.userData.role === 4) return skinLine
    if (m.userData.role === 5 || m.userData.role === 10) return hairLine
    return skip
  }
  for (const row of surfaces) {
    row.outline = Array.isArray(row.material) ? row.material.map(line) : line(row.material)
    row.object.material = row.material
  }
  function update() {
    if (head) {
      head.updateWorldMatrix(true, false)
      headSpace.multiplyMatrices(space, inverse.copy(head.matrixWorld).invert())
    } else headSpace.copy(space)
  }
  update()
  return {
    update,
    faceCenter(target) {
      if (eyes.isEmpty()) return false
      update()
      target.set(0, -.32, 0).applyMatrix4(inverse.copy(headSpace).invert())
      return true
    },
    outline(renderer, scene, camera) {
      const clear = renderer.autoClear
      renderer.autoClear = false
      try {
        for (const row of surfaces) row.object.material = row.outline
        renderer.render(scene, camera)
      } finally {
        for (const row of surfaces) row.object.material = row.material
        renderer.autoClear = clear
      }
    },
    dispose() {
      for (const row of surfaces) row.object.material = row.source
      for (const m of painted.values()) m.dispose()
      for (const line of [skinLine, hairLine, skip]) line.dispose()
    },
  }
}
