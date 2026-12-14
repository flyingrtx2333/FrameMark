import * as T from 'three'
import { occlusionQueries } from './occlusion.js'

// Only use page descriptors from our own derived files. An imported GLB can
// contain arbitrary extras, and must never get to choose a request URL.
export async function loadModel(asset, loader, original = false, signal) {
  if (!original && asset.project_id && asset.streamable !== false && !asset.clips?.length && !asset.joints?.length) {
    const base =
      '/api/story/projects/' +
      encodeURIComponent(asset.project_id) +
      '/assets-3d/' +
      encodeURIComponent(asset.id) +
      '/geometry/'
    try {
      const response = await fetch(base + 'proxy.glb', { signal })
      if (response.status === 200) {
        const item = await loader.parseAsync(await response.arrayBuffer(), '')
        item.geometryURL = base
        return item
      }
    } catch (error) {
      if (signal?.aborted) throw error
      // The source remains usable if preparation or the local cache fails.
    }
  }
  const item = await loader.loadAsync(asset.url)
  item.originalRequired = original
  return item
}

async function read(page, signal, verify = false) {
  const { meta, owner } = page
  const coarse = owner.coarse
  const response = await fetch(page.url + (verify ? '?verify' : ''), { signal })
  if (response.status === 404 && !verify) return read(page, signal, true)
  if (response.status !== 200) throw Error('高模分块读取失败')
  const buffer = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
  signal.throwIfAborted()
  if (
    buffer.byteLength !== meta.bytes ||
    digest.some((n, i) => n !== parseInt(meta.hash.slice(2 * i, 2 * i + 2), 16))
  ) {
    if (!verify) return read(page, signal, true)
    throw Error('高模分块校验失败')
  }
  const fine = new T.BufferGeometry()
  fine.setIndex(new T.BufferAttribute(new Uint32Array(buffer, 0, meta.indices), 1))
  let offset = meta.indices * 4
  for (const key of owner.meta.order) {
    const attr = coarse.attributes[key]
    const data = new attr.array.constructor(buffer, offset, meta.vertices * attr.itemSize)
    offset += (data.byteLength + 3) & ~3
    fine.setAttribute(key, new T.BufferAttribute(data, attr.itemSize, attr.normalized))
  }
  if (offset !== buffer.byteLength) throw Error('高模分块布局错误')
  fine.boundingSphere = coarse.boundingSphere
  fine.boundingBox = coarse.boundingBox
  return fine
}

function visible(part) {
  for (let node = part; node; node = node.parent) if (!node.visible) return false
  return true
}

// One resident copy per source page, even if the asset occurs many times.
// The budget counts vertex and index buffers, not textures or total GPU memory.
export function geometryStream(renderer, invalidate, issue) {
  const occlusion = occlusionQueries(renderer, invalidate)
  const pages = new Map(),
    tracked = new Map(),
    detailed = new Set()
  const preparing = new Map()
  let pending = 0,
    tick = 0,
    budget = 0,
    bytes = 0,
    serial = 0,
    desired = [],
    selected = []
  const box = new T.Box3(),
    center = new T.Vector3(),
    inverse = new T.Matrix4()
  function level(page, meta, extension) {
    return { owner: page, meta, url: page.url + meta.id + extension, picks: 0, touched: 0 }
  }
  async function prepare(item, controller) {
    try {
      const response = await fetch(item.geometryURL + 'levels.json', { signal: controller.signal })
      if (response.status !== 200) return
      const levels = await response.json()
      if (controller.signal.aborted || !Array.isArray(levels)) return
      item.scene.traverse(({ geometry }) => {
        const page = pages.get(geometry)
        if (!page || page.mid) return
        const meta = levels[page.meta.id]
        if (!meta || !Number.isInteger(meta.id)) return
        page.mid = level(page, meta, '.mid')
        page.levels.push(page.mid)
      })
    } catch {
      // The original and preview remain available if this optional build fails.
    } finally {
      preparing.delete(item)
      if (!controller.signal.aborted) invalidate()
    }
  }
  function retain(item) {
    if (!item.geometryURL) return
    item.scene.traverse(({ geometry }) => {
      const meta = geometry?.userData.frameMarkPage
      if (!meta || pages.has(geometry)) return
      geometry.boundingBox = new T.Box3(new T.Vector3(...meta.min), new T.Vector3(...meta.max))
      geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new T.Sphere())
      const page = { meta, coarse: geometry, url: item.geometryURL, parts: [] }
      page.full = level(page, meta, '.bin')
      page.levels = [page.full]
      pages.set(geometry, page)
    })
    const controller = new AbortController()
    preparing.set(item, controller)
    void prepare(item, controller)
  }
  function track(part) {
    const page = pages.get(part.geometry)
    if (!page) return false
    page.parts.push(part)
    tracked.set(part, page)
    return true
  }
  // A paused ray camera needs the backs of objects and off-camera reflectors
  // too. Read each original page once without evicting the raster LOD cache.
  async function raySources(roots, signal) {
    if (!tracked.size) return { source: null, proxy: false }
    const needed = new Set()
    for (const root of roots)
      root.traverseVisible((mesh) => {
        const page = tracked.get(mesh)
        if (page) needed.add(page)
      })
    const pages = [...needed]
    const bytes = pages.reduce((sum, p) => sum + p.meta.bytes, 0)
    if (bytes > 160 * 1024 * 1024 || pages.reduce((sum, p) => sum + p.meta.indices, 0) > 12000000)
      return { source: (part) => tracked.get(part)?.coarse, proxy: true }
    const loaded = new Map()
    let next = 0
    const load = async () => {
      while (next < pages.length) {
        signal.throwIfAborted()
        const page = pages[next++]
        loaded.set(page, page.full.geometry || (await read(page.full, signal)))
      }
    }
    await Promise.all(Array.from({ length: Math.min(pages.length, 4) }, load))
    return { source: (mesh) => loaded.get(tracked.get(mesh)), proxy: false }
  }
  function drop(level) {
    if (!level.geometry) return
    level.geometry.dispose()
    level.geometry = null
    bytes -= level.meta.bytes
  }
  function release(item) {
    if (!item.geometryURL) return
    preparing.get(item)?.abort()
    item.scene.traverse(({ geometry }) => {
      const page = pages.get(geometry)
      if (!page) return
      pages.delete(geometry)
      for (const level of page.levels) {
        level.controller?.abort()
        drop(level)
      }
    })
  }
  function clear() {
    serial++
    occlusion.reset()
    for (const [part, page] of tracked) part.geometry = page.coarse
    for (const page of pages.values()) page.parts.length = 0
    tracked.clear()
    detailed.clear()
    desired = []
    selected = []
  }
  function fail(level, error) {
    if (!level.failed) issue('高模已保留预览 · ' + error.message)
    level.failed = true
  }
  function request(level) {
    if (!level.loading) {
      const controller = (level.controller = new AbortController())
      level.loading = read(level, controller.signal).finally(() => {
        level.loading = null
        level.controller = null
      })
    }
    return level.loading
  }
  function evict(limit) {
    if (bytes <= limit) return
    const old = []
    for (const page of pages.values())
      for (const level of page.levels) if (level.geometry && page.chosen !== level) old.push(level)
    old.sort((a, b) => a.touched - b.touched)
    for (const level of old) {
      drop(level)
      if (bytes <= limit) break
    }
  }
  async function load(level) {
    pending++
    const { owner } = level
    try {
      const buffer = await request(level)
      if (owner.chosen !== level || !pages.has(owner.coarse)) return buffer.dispose()
      evict(budget - level.meta.bytes)
      level.geometry = buffer
      bytes += level.meta.bytes
    } catch (error) {
      if (error.name !== 'AbortError' && pages.has(owner.coarse)) fail(level, error)
    } finally {
      pending--
      if (pages.has(owner.coarse)) invalidate()
      pump()
    }
  }
  function pump() {
    for (const level of selected) {
      if (pending >= 3) break
      if (!level.geometry && !level.loading && !level.failed && pages.has(level.owner.coarse)) void load(level)
    }
  }
  function update(views, quality, stamp) {
    if (!tracked.size) return false
    tick++
    const high = quality === 'high'
    budget = (high ? 384 : quality === 'draft' ? 0 : 192) * 1024 ** 2
    occlusion.begin(budget ? views : [], stamp)
    const cameras = views.map(([cam, h]) => ({
      cam,
      scale: h * cam.projectionMatrix.elements[5] * 0.5,
      frustum: new T.Frustum().setFromProjectionMatrix(
        new T.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse),
      ),
    }))
    desired = []
    detailed.clear()
    for (const page of pages.values()) {
      page.score = 0
      page.chosen = null
      page.exact = high
      const radius = page.coarse.boundingSphere.radius
      for (const part of page.parts) {
        if (!budget || !visible(part) || occlusion.hidden(part)) continue
        part.updateWorldMatrix(true, false)
        box.copy(page.coarse.boundingBox).applyMatrix4(part.matrixWorld)
        const scale = part.matrixWorld.getMaxScaleOnAxis()
        let pixels = 0
        for (const { cam, frustum, scale: projection } of cameras) {
          if (!frustum.intersectsBox(box)) continue
          const z = -box.getCenter(center).applyMatrix4(cam.matrixWorldInverse).z
          const depth = cam.isOrthographicCamera ? 1 : Math.max(cam.near, z - (high ? 0 : scale * radius))
          pixels = Math.max(pixels, (scale * projection) / depth)
        }
        // Hysteresis at both boundaries prevents flicker during slow dollies.
        if (!pixels || (!high && pixels * page.meta.deviation <= (part.geometry === page.coarse ? 1.1 : 0.8))) continue
        if (!page.mid || pixels * page.mid.meta.deviation > (part.geometry === page.full.geometry ? 0.8 : 1.1))
          page.exact = true
        detailed.add(part)
        page.score = Math.max(page.score, pixels * (high ? radius : page.meta.deviation))
      }
      if (page.score > 0) desired.push(page)
    }
    desired.sort((a, b) => b.score - a.score)
    if (views.length === 1 && detailed.size >= 8) {
      for (const part of detailed)
        occlusion.test(part, box.copy(tracked.get(part).coarse.boundingBox).applyMatrix4(part.matrixWorld))
    }
    selected = []
    let allocation = 0
    for (const page of desired) {
      let level = page.exact ? page.full : page.mid
      if (!level.geometry && page.parts.every((part) => !detailed.has(part) || occlusion.waiting(part))) continue
      if (level.failed || allocation + level.meta.bytes > budget) level = page.mid
      if (!level || level.failed || allocation + level.meta.bytes > budget) continue
      page.chosen = level
      level.touched = tick
      allocation += level.meta.bytes
      selected.push(level)
    }
    evict(budget)
    let changed = false
    for (const page of pages.values()) {
      for (const level of page.levels)
        if (level !== page.chosen) {
          if (!level.picks) level.controller?.abort()
          if (tick - level.touched > 90) drop(level)
        }
      const detail = page.chosen?.geometry || page.mid?.geometry || page.full.geometry
      for (const part of page.parts) {
        const next = page.chosen && detail && detailed.has(part) ? detail : page.coarse
        if (part.geometry !== next) {
          part.geometry = next
          changed = true
        }
      }
    }
    pump()
    return changed
  }
  // Raycast only the candidate pages at full resolution, even in draft mode.
  // Transient CPU reads do not promote a far-away page to a GPU resident one.
  async function intersections(ray, roots) {
    const token = ++serial
    const all = ray.intersectObjects(roots, true)
    if (!tracked.size) return all
    const hits = all.filter((hit) => !tracked.has(hit.object))
    const local = new T.Ray()
    for (const page of pages.values()) {
      const candidates = page.parts.filter(
        (part) =>
          visible(part) &&
          local
            .copy(ray.ray)
            .applyMatrix4(inverse.copy(part.matrixWorld).invert())
            .intersectsBox(page.coarse.boundingBox),
      )
      if (!candidates.length) continue
      let fine
      page.full.picks++
      try {
        fine = page.full.geometry || (await request(page.full))
        if (!page.full.geometry && page.chosen) invalidate()
      } catch (error) {
        if (token !== serial || error.name === 'AbortError') return
        fail(page.full, error)
        hits.push(...all.filter((hit) => candidates.includes(hit.object)))
        continue
      } finally {
        page.full.picks--
      }
      if (token !== serial) return
      for (const part of candidates) {
        const current = part.geometry
        try {
          part.geometry = fine
          part.raycast(ray, hits)
        } finally {
          part.geometry = current
        }
      }
    }
    return hits.sort((a, b) => a.distance - b.distance)
  }
  return {
    retain,
    track,
    release,
    update,
    clear,
    intersections,
    proxy: (part) => tracked.get(part)?.coarse,
    raySources,
    isPreview: (part) => pages.has(part.geometry),
    occlusion,
    stats() {
      if (!tracked.size) return
      let ready = 0,
        medium = 0
      for (const level of selected)
        if (level.geometry) {
          ready++
          if (level === level.owner.mid) medium++
        }
      return {
        ready,
        medium,
        preparing: preparing.size,
        selected: selected.length,
        needed: desired.length,
        bytes,
        total: pages.size,
        occluded: occlusion.culled,
        queries: occlusion.tested,
        pendingQueries: occlusion.pending,
      }
    },
  }
}
