import { Box3, DoubleSide, Matrix3, Matrix4, Mesh, MeshBasicMaterial, Raycaster, Triangle, Vector3 } from 'three'

const tolerance = 0.0005
const material = new MeshBasicMaterial({ side: DoubleSide })

function geometry(root) {
  if (!root) throw Error('等待模型加载')
  root.updateWorldMatrix(true, true)
  const result = []
  function visit(o) {
    if (o !== root && o.userData.stageId) return
    if (o.isSkinnedMesh || o.isInstancedMesh || o.morphTargetInfluences?.some(Boolean))
      throw Error('仅支持静态网格')
    if (o.isMesh && o.geometry.attributes.position) {
      const mesh = new Mesh(o.geometry, material)
      mesh.matrixWorld.copy(o.matrixWorld)
      result.push(mesh)
    }
    o.children.forEach(visit)
  }
  visit(root)
  if (!result.length) throw Error('未找到可用网格')
  return result
}

// Keep the authored pivot and scale. Test wall triangles against the oriented mounting envelope.
function envelope(root) {
  const meshes = geometry(root)
  const inverse = new Matrix4().makeRotationFromQuaternion(root.quaternion.clone().invert())
    .multiply(new Matrix4().makeTranslation(...root.position.clone().negate().toArray()))
  const box = new Box3(), v = new Vector3()
  for (const mesh of meshes) {
    const matrix = inverse.clone().multiply(mesh.matrixWorld)
    const attr = mesh.geometry.attributes.position
    for (let i = 0; i < attr.count; i++) box.expandByPoint(v.fromBufferAttribute(attr, i).applyMatrix4(matrix))
  }
  return box
}

function overlaps(box, pose, walls) {
  const inverse = pose.clone().invert()
  const interior = box.clone().expandByScalar(-tolerance)
  const triangle = new Triangle()
  return walls.some(mesh => {
    const g = mesh.geometry, p = g.attributes.position
    const matrix = inverse.clone().multiply(mesh.matrixWorld)
    if (!g.boundingBox) g.computeBoundingBox()
    if (!interior.intersectsBox(g.boundingBox.clone().applyMatrix4(matrix))) return false
    const read = (v, i) => v.fromBufferAttribute(p, g.index ? g.index.getX(i) : i).applyMatrix4(matrix)
    for (let i = 0; i + 2 < (g.index || p).count; i += 3) {
      read(triangle.a, i)
      read(triangle.b, i + 1)
      read(triangle.c, i + 2)
      if (interior.intersectsTriangle(triangle)) return true
    }
    return false
  })
}

export function wallPlacement(root, wall, direction, gap = 0) {
  if (!root || !wall || root === wall) throw Error('请选择其他墙面')
  if (root.parent && !root.parent.matrixWorld.equals(new Matrix4())) throw Error('请选择顶层物体')
  const box = envelope(root), walls = geometry(wall)
  if (!direction) return overlaps(box, new Matrix4().makeRotationFromQuaternion(root.quaternion)
    .setPosition(root.position), walls)
  if (!Number.isFinite(gap) || gap < 0 || gap > 0.1) throw Error('间隙范围 0–100 mm')
  const ray = new Raycaster(root.position.clone(), new Vector3(...direction).normalize())
  const hit = ray.intersectObjects(walls, false)[0]
  if (!hit) throw Error('该方向没有墙面')
  const normal = hit.face.normal.clone().applyNormalMatrix(new Matrix3().getNormalMatrix(hit.object.matrixWorld))
  if (Math.abs(normal.y) > 0.001) throw Error('请选择竖直墙面')
  if (normal.dot(ray.ray.direction) > 0) normal.negate()
  normal.setY(0).normalize()
  const yaw = Math.atan2(normal.x, normal.z)
  const p = hit.point.clone().addScaledVector(normal, gap - box.min.z)
  const pose = new Matrix4().makeRotationY(yaw).setPosition(p)
  if (overlaps(box, pose, walls)) throw Error('安装位置有遮挡或穿模')
  for (const x of [0.04, 0.96]) for (const y of [0.04, 0.96]) {
    // sample slightly inside rounded corners
    const corner = new Vector3().lerpVectors(box.min, box.max, x)
    corner.y = box.min.y + y * (box.max.y - box.min.y)
    corner.z = box.min.z + 0.005
    ray.set(corner.applyMatrix4(pose), normal.clone().negate())
    ray.far = gap + 0.005 + tolerance
    const support = ray.intersectObjects(walls, false)[0]
    if (!support || Math.abs(support.distance - gap - 0.005) > tolerance)
      throw Error('背面缺少连续支撑')
  }
  return { p: p.toArray(), r: [0, yaw * 180 / Math.PI, 0] }
}
