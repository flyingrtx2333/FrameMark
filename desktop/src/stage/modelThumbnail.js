import * as T from 'three'
import { celInspection, isCharacterModel, isHead } from './celInspection.js'

// Shelf thumbnails may borrow a cached model that will later be added to a shot.
export function modelThumbnail(renderer, scene, item, asset) {
  const model = item.scene
  const box = new T.Box3().setFromObject(model)
  if (box.isEmpty()) return false
  const center = box.getCenter(new T.Vector3())
  const size = box.getSize(new T.Vector3())
  scene.add(model)
  if (isCharacterModel(item, asset)) {
    const h = Math.max(size.y, (size.x + size.z * .31) / 1.6) * .56
    const camera = new T.OrthographicCamera(-1.6*h, 1.6*h, h, -h, h*.001, h*30)
    camera.position.setFromSphericalCoords(7*h, T.MathUtils.degToRad(87), T.MathUtils.degToRad(-18)).add(center)
    camera.lookAt(center)
    scene.background = new T.Color(0x686a83)
    const cel = celInspection(item, box, model.getObjectsByProperty('isBone', true).find(isHead))
    try {
      renderer.render(scene, camera)
      cel.outline(renderer, scene, camera)
    } finally {
      cel.dispose()
    }
  } else {
    const camera = new T.PerspectiveCamera(34, 1.6, 0.0001, 1e6)
    camera.position.set(.66,.46,1).normalize().multiplyScalar(Math.max(size.y, size.x*.72, size.z*.72)*2.24).add(center)
    camera.lookAt(center)
    const sun = new T.DirectionalLight(0xffe9d2, 4)
    sun.position.set(2, 4, 3)
    const rim = new T.DirectionalLight(0xcce1ff, 5)
    rim.position.set(-2, 2, -4)
    scene.background = new T.Color(0x252c37)
    scene.add(sun, rim, new T.HemisphereLight(0xe7f2ff, 0xbfaa9c, 2.5))
    renderer.render(scene, camera)
  }
  return true
}
