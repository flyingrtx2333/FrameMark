const width = 960
const height = 540

export function drawCameraDemo(context, pose) {
  const cosYaw = Math.cos(pose.yaw)
  const sinYaw = Math.sin(pose.yaw)
  const cosPitch = Math.cos(pose.pitch)
  const sinPitch = Math.sin(pose.pitch)
  function local([x, y, z]) {
    const right = (x - pose.x) * cosYaw - (z - pose.z) * sinYaw
    const forward = (x - pose.x) * sinYaw + (z - pose.z) * cosYaw
    const up = y - pose.y
    return [right, up * cosPitch - forward * sinPitch, forward * cosPitch + up * sinPitch]
  }
  function project([x, y, z]) {
    return [width / 2 + x * pose.focal / z, height / 2 - y * pose.focal / z]
  }
  function polygon(color, points) {
    const near = 0.2
    const corners = points.map(local)
    const visible = corners.flatMap((corner, index) => {
      const previous = corners[(index + corners.length - 1) % corners.length]
      const crossing = (corner[2] >= near) !== (previous[2] >= near)
      const amount = (near - previous[2]) / (corner[2] - previous[2])
      const edge = crossing ? [previous.map((value, axis) => value + (corner[axis] - value) * amount)] : []
      return corner[2] >= near ? [...edge, corner] : edge
    })
    if (!visible.length) return
    context.beginPath()
    visible.map(project).forEach(([x, y], index) => index ? context.lineTo(x, y) : context.moveTo(x, y))
    context.closePath()
    context.fillStyle = color
    context.fill()
  }
  function facade(color, x, y, z, unitWidth, unitHeight) {
    polygon(color, [[x, y, z], [x + unitWidth, y, z], [x + unitWidth, y + unitHeight, z], [x, y + unitHeight, z]])
  }
  function floor(color, x, y, z, unitWidth, depth) {
    polygon(color, [[x, y, z], [x + unitWidth, y, z], [x + unitWidth, y, z + depth], [x, y, z + depth]])
  }
  function block(x, y, z, unitWidth, unitHeight, depth, [front, side, top]) {
    facade(front, x, y, z, unitWidth, unitHeight)
    const edge = pose.x < x ? x : x + unitWidth
    polygon(side, [[edge, y, z], [edge, y, z + depth], [edge, y + unitHeight, z + depth], [edge, y + unitHeight, z]])
    floor(top, x, y + unitHeight, z, unitWidth, depth)
  }
  function person(x, adult, walking = false) {
    const z = 8
    const size = adult ? 1 : 0.76
    const stride = walking ? Math.sin(pose.childX * 7) * 0.13 : 0
    const suit = adult ? ['#995d43', '#77432d', '#bf8764'] : ['#d69a53', '#a97136', '#edb46d']
    floor('#a6a598', x - 0.28, 0.008, z - 0.11, 0.66, 0.31)
    block(x - 0.15 * size, 0.06, z - stride, 0.12 * size, 0.68 * size, 0.16, ['#405359', '#2d3d43', '#586f76'])
    block(x + 0.04 * size, 0.06, z + stride, 0.12 * size, 0.68 * size, 0.16, ['#405359', '#2d3d43', '#586f76'])
    block(x - 0.18 * size, 0.69 * size, z, 0.37 * size, 0.54 * size, 0.22, suit)
    block(x - 0.26 * size, 0.82 * size, z + stride, 0.10, 0.34 * size, 0.12, suit)
    block(x + 0.18 * size, 0.83 * size, z - stride, 0.10, 0.32 * size, 0.12, suit)
    block(x - 0.13 * size, 1.22 * size, z, 0.28 * size, 0.34 * size, 0.21, ['#deb48e', '#ac7655', '#e9bc97'])
    block(x - 0.14 * size, 1.49 * size, z - 0.015, 0.30 * size, 0.13 * size, 0.24, ['#2c3535', '#46514f', '#535955'])
    if (!adult) block(x + 0.14, 0.72 * size, z + 0.11, 0.12, 0.34, 0.2, ['#6f9a96', '#4a7577', '#98b3a3'])
  }
  function bicycle() {
    for (const x of [2.19, 3.12]) {
      const wheel = (radius) => Array.from({ length: 24 }, (_, index) => {
        const angle = index * Math.PI / 12
        return [x + radius * Math.cos(angle), 0.3 + radius * Math.sin(angle), 7.76]
      })
      polygon('#394a4b', wheel(0.27))
      polygon('#b8ae96', wheel(0.21))
    }
    polygon('#557573', [[2.19, 0.3, 7.75], [2.64, 0.66, 7.75], [3.12, 0.3, 7.75], [2.71, 0.24, 7.75]])
    facade('#394a4b', 2.56, 0.65, 7.75, 0.21, 0.045)
    facade('#394a4b', 3.04, 0.76, 7.75, 0.17, 0.04)
  }

  context.clearRect(0, 0, width, height)
  const sky = context.createLinearGradient(0, 0, 0, height)
  sky.addColorStop(0, '#b6d6d1')
  sky.addColorStop(1, '#eee2b9')
  context.fillStyle = sky
  context.fillRect(0, 0, width, height)
  context.save()
  if (pose.blur > 0.3) context.filter = `blur(${pose.blur}px)`
  floor('#aaa798', -100, 0, -2, 200, 62)
  floor('#c5bda4', -100, 0.012, 5.2, 200, 14)
  for (let x = -19; x < 20; x += 1.7) floor('#b1aa95', x, 0.015, 5.2, 0.025, 14)
  facade('#9faa91', -25, 0, 24, 50, 4)
  block(-5.8, 0, 15, 11.6, 4.2, 3, ['#c7b893', '#aa9a79', '#efe3bf'])
  facade('#506b66', -3.9, 0, 14.96, 7.8, 2.86)
  facade('#89958a', -3.66, 0.08, 14.9, 7.32, 2.35)
  for (let x = -3.65; x <= 3.72; x += 0.3) facade('#526d65', x, 0.08, 14.8, 0.052, 2.35)
  facade('#526d65', -3.66, 0.9, 14.8, 7.32, 0.04)
  facade('#5b7770', -2, 3.12, 14.96, 4, 0.65)
  const sign = local([0, 3.43, 14.9])
  if (sign[2] > 0.2) {
    const [x, y] = project(sign)
    context.fillStyle = '#f6ecce'
    context.font = `600 ${0.31 * pose.focal / sign[2]}px sans-serif`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText('校 门', x, y)
  }
  for (const x of [-9, 7]) {
    block(x, 0, 12.5, 0.24, 3.4, 0.23, ['#887658', '#736349', '#9b8d6f'])
    block(x - 1.1, 2.1, 12.2, 2.55, 1.6, 1.0, ['#769184', '#58766a', '#a5b09a'])
    block(x - 0.62, 3.7, 12.4, 1.55, 0.72, 0.82, ['#89a18a', '#607e70', '#b0b89b'])
  }
  floor('#e2d6b8', -24, 0.018, 5.12, 48, 0.14)
  floor('#e2d6b8', -24, 0.018, 1.6, 48, 0.07)
  const child = -1.9 + pose.childX
  if (child < 1.9) person(child, false, pose.childX !== 0)
  person(1.9, true)
  bicycle()
  if (child >= 1.9) person(child, false, true)
  for (const x of [-3.25, 0.1, 3.55]) {
    block(x, 0, 4.8, 0.24, 0.72, 0.24, ['#3b625b', '#2f514b', '#78978a'])
    block(x - 0.005, 0.55, 4.79, 0.25, 0.12, 0.25, ['#ede6c4', '#bdb89c', '#f7efd6'])
  }
  context.restore()
}
