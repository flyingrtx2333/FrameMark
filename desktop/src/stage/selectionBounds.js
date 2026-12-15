import * as T from 'three'

// Editor tools are hidden from camera passes. Keep the guide out of the
// selected hierarchy so it cannot affect picking, framing or light anchors.
export function selectionBounds(tools) {
  const bounds = new T.BoxHelper(new T.Object3D(), 0x46d9ff)
  const cube = new T.BoxGeometry(1, 1, 1)
  const box = new T.EdgesGeometry(cube)
  cube.dispose()
  const points = []
  for (let axis = 0; axis < 3; axis++) {
    for (let i = 0; i < 64; i++) {
      for (const step of [i, i + 1]) {
        const theta = step * Math.PI / 32
        const p = [0, 0, 0]
        p[(axis + 1) % 3] = Math.cos(theta) * .5
        p[(axis + 2) % 3] = Math.sin(theta) * .5
        points.push(...p)
      }
    }
  }
  const sphere = new T.BufferGeometry()
  sphere.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  const guides = [box, sphere].map(geometry => {
    const line = new T.LineSegments(geometry, new T.LineBasicMaterial({ color: 0x46d9ff, depthWrite: false }))
    line.matrixAutoUpdate = false
    line.raycast = () => {}
    return line
  })
  tools.add(bounds, ...guides)
  return (node, object) => {
    bounds.visible = !!object && !object.isLight && !['camera', 'group'].includes(node.kind)
    if (bounds.visible) bounds.setFromObject(object)
    for (const line of guides) line.visible = false
    if (!node?.air || !object) return
    for (let parent = object; parent; parent = parent.parent) if (!parent.visible) return
    const line = guides[node.air.shape === 'box' ? 0 : 1]
    object.updateWorldMatrix(true, false)
    line.matrix.copy(object.matrixWorld)
    line.matrixWorldNeedsUpdate = true
    line.visible = true
  }
}
