import { blankShot, object3d } from '../desktop/stage/timeline.mjs'

// The same asymmetric pattern as a repeated 1K texture and one 4K image.
// Compare samples across tile boundaries, then move to a different UV region.
async function texture(pid, count) {
  const source = new OffscreenCanvas(1024 * count, 1024 * count)
  const ctx = source.getContext('2d')
  for (let j = 0; j < count; j++)
    for (let i = 0; i < count; i++) {
      ctx.setTransform(1, 0, 0, 1, 1024 * i, 1024 * j)
      const ramp = ctx.createLinearGradient(0, 0, 1024, 512)
      ramp.addColorStop(0, '#a53a18')
      ramp.addColorStop(0.6, '#436a72')
      ramp.addColorStop(1, '#91c3a8')
      ctx.fillStyle = ramp
      ctx.fillRect(0, 0, 1024, 1024)
      ctx.fillStyle = '#f3da76'
      for (let x = 0; x < 1024; x += 16) ctx.fillRect(x, 0, 3, 1024)
      ctx.fillStyle = '#10192b'
      for (let y = 0; y < 1024; y += 64) ctx.fillRect(0, y, 1024, 4)
    }
  const res = await fetch('/api/story/projects/' + pid + '/assets-3d?name=grid.png', {
    method: 'POST',
    body: await source.convertToBlob(),
  })
  if (!res.ok) throw Error('贴图上传失败')
  return res.json()
}

export async function measureMaterials(pid, view, draw, frame, difference) {
  const report = {},
    references = []
  const shot = blankShot(),
    [cam, sun, plane] = shot.nodes
  Object.assign(plane, { s: [8, 1, 8], color: '#ffffff' })
  for (const count of [1, 4]) {
    const asset = await texture(pid, count)
    Object.assign(plane, { map: asset.id, repeat: 4 / count })
    for (const [i, x] of [0, 2.55].entries()) {
      cam.p = [x, 1.35, x + 0.05]
      cam.target = [x, 0, x]
      await view.sync(structuredClone(shot), [asset], 1, 0, 16 / 9)
      let { tiles } = draw()
      if (count === 4) {
        const start = performance.now()
        while (tiles && (tiles.reading || !tiles.requested || tiles.ready < tiles.requested)) {
          if (performance.now() - start > 10000) throw Error('贴图分页超时 ' + JSON.stringify(tiles))
          await new Promise((resolve) => setTimeout(resolve, 10))
          tiles = draw().tiles
        }
        if (!tiles?.ready) throw Error('未加载贴图页')
      }
      const image = frame('map_' + count + '_' + i)
      if (count === 1) references.push(image)
      else {
        const error = difference(references[i], image)
        report['map' + i] = { tiles, error }
        if (error.meanAbsRGB > 1) throw Error('分页像素偏差 ' + JSON.stringify(report))
      }
    }
  }
  const room = blankShot()
  room.ambient = 0
  room.sky = '#000000'
  Object.assign(room.nodes[0], { p: [0, 3, 0.25], target: [0, 0, 0], lens: 50 })
  Object.assign(room.nodes[1], { color: '#ffffff', power: 3, p: [5, 4, 0] })
  Object.assign(room.nodes[2], { color: '#bbbbbb', rough: 1 })
  const wall = { ...object3d('box', 'wall'), color: '#ff0000', p: [-1.22, 0.65, 0], s: [0.1, 1.3, 1.6] }
  room.nodes.push(wall)
  let prior
  for (const n of [1, 2, 3]) {
    await view.sync({ ...structuredClone(room), sunBounce: 2, sunBounces: n }, [], 1, 0, 16 / 9)
    if (draw().tiles) throw Error('贴图缓存未释放')
    const current = frame('bounce_' + n)
    if (prior) {
      const error = difference(prior, current)
      report['bounce' + n] = error
      if (error.meanAbsRGB === 0) throw Error('额外日光反弹没有作用')
    }
    prior = current
  }
  return report
}
