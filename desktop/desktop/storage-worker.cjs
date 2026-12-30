// Run directory walks and history indexing off the Electron main thread.
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { parentPort, workerData } = require('node:worker_threads')
const { directory, clean, policy, projectId, names: purgeNames } = workerData
const {cacheFolder,entryName} = require('./film-export-cache.cjs')
const join = path.join
// A render task can remove its scratch directory during the scan.
function readDirectory(dir, options) {
  try { return fs.readdirSync(dir, options) }
  catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}
const entries = dir => readDirectory(dir, { withFileTypes: true })
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
const sizeOf = files => files.reduce((sum, file) => sum + file.size, 0)
const day = 86400000

// Only publishable cache generations are disposable. Never follow links or
// sweep a directory recursively, even if it looks like a cache key.
function cacheEntries() {
  const items = []
  for (const kind of ['thumbnails', 'stage-geometry', cacheFolder]) {
    if (clean === 'proxy' && kind !== 'thumbnails') continue
    const root = join(directory, kind)
    if (!stat(root)?.isDirectory()) continue
    for (const entry of entries(root)) {
      if (clean === 'proxy' && !entry.name.startsWith('proxy-')) continue
      const file = join(root, entry.name)
      const info = stat(file)
      if (kind === cacheFolder) {
        if (entryName.test(entry.name) && info?.isFile() && info.nlink===1)
          items.push({kind,files:[file],size:info.size,time:info.mtimeMs})
      } else if (kind === 'thumbnails') {
        if (!/^(?:[a-f0-9-]{36}\.(mp4|webm)\.jpg|proxy-[a-f0-9]{64}\.mp4)$/i.test(entry.name) || !info?.isFile() || info.nlink !== 1) continue
        items.push({ kind, files: [file], size: info.size, time: info.mtimeMs })
      } else {
        if (!/^v[12]-[a-f0-9]{64}$/.test(entry.name) || !info?.isDirectory()) continue
        const names = readDirectory(file)
        if (!names.includes('index.json') || names.some(name => !/^(index\.json|levels\.json|proxy\.glb|\d+\.bin)$/.test(name))) continue
        const files = names.map(name => join(file, name))
        const stats = files.map(stat)
        if (stats.some(s => !s?.isFile() || s.nlink !== 1)) continue
        items.push({ kind, dir: file, files, size: sizeOf(stats), time: info.mtimeMs })
      }
    }
  }
  return items
}

function purge(items) {
  let remaining = sizeOf(items), removed = 0, failed = 0
  const cutoff = Date.now() - policy.days * day
  for (const item of items.sort((a, b) => a.time - b.time)) {
    if (clean === 'proxy' && (remaining <= 2 * 1024 ** 3 || item.time > Date.now() - 3600000)) break
    if (clean === 'auto' && item.time > cutoff && remaining <= policy.limitMiB * 1024 ** 2) break
    try {
      if (!stat(join(directory, item.kind))?.isDirectory()) throw Error()
      if (item.dir && !stat(item.dir)?.isDirectory()) throw Error()
      for (const file of item.files) {
        const info = stat(file)
        if (!info?.isFile() || info.nlink !== 1) throw Error()
        fs.unlinkSync(file)
        removed += info.size
        remaining -= info.size
      }
      if (item.dir) fs.rmdirSync(item.dir)
    } catch { failed++ }
  }
  return { removed, failed, ...(clean === 'proxy' ? {overLimit:remaining > 2 * 1024 ** 3} : {}) }
}

function loadFiles() {
  const files = new Map()
  const root = join(directory, 'media')
  if (!stat(root)?.isDirectory()) return files
  for (const name of readDirectory(root)) {
    const info = stat(join(root, name))
    if (info?.isFile()) files.set(name, info.size)
  }
  return files
}

// Match the documents removed by deleteProjectDocuments so size estimates and
// cleanup targets stay aligned with the actual project deletion.
function deletedProjectDocs(nodes, id) {
  const episodes = new Set(), segments = new Set()
  for (const [docId, record] of nodes) if (record.kind === 'episode' && record.parent === id) episodes.add(docId)
  for (const [docId, record] of nodes) if (record.kind === 'segment' && episodes.has(record.parent)) segments.add(docId)
  const parents = new Set([id, ...episodes, ...segments])
  const deleted = new Set([id])
  for (const [docId, record] of nodes) {
    if (parents.has(record.parent) || record.projectId === id) deleted.add(docId)
  }
  return deleted
}

// Media files remain in use when another document references them directly or
// through a media record. Media records themselves do not keep their own file.
function remainingReferences(nodes, excluded) {
  const refs = new Set(), linked = new Set()
  for (const [id, record] of nodes) {
    if (excluded?.has(id) || record.kind === 'media') continue
    for (const name of record.files) refs.add(name)
    for (const link of record.links) {
      if (nodes.get(link)?.kind === 'media') linked.add(link)
    }
  }
  for (const id of linked) {
    const target = nodes.get(id)
    if (target && !excluded?.has(id)) for (const name of target.files) refs.add(name)
  }
  return refs
}

function reachableFiles(graph, id) {
  const seen = new Set([id]), names = new Set()
  for (const current of seen) {
    const record = graph.nodes.get(current)
    if (!record) continue
    for (const link of record.links) seen.add(link)
    for (const name of record.files) {
      names.add(name)
      const media = graph.registered.get(name)
      if (media) seen.add(media.id)
    }
  }
  return names
}

function mediaIndex(files) {
  const db = new DatabaseSync(join(directory, 'story.sqlite'), { readOnly: true })
  const nodes = new Map(), projects = [], referenced = new Set(), registered = new Map()
  // Stage masters reference a sequence ID, not individual /media/ URLs.
  const sequences = new Map()
  for (const name of files.keys()) {
    const key = name.match(/^([a-f0-9-]{36})(?:-(?:a-)?\d{6}\.exr|\.json)$/i)?.[1]
    if (!key) continue
    if (!sequences.has(key)) sequences.set(key, [])
    sequences.get(key).push(name)
  }
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { links: new Set(), files: new Set() })
    return nodes.get(id)
  }
  try {
    db.exec('BEGIN')
    for (const { id, kind, parent } of db.prepare('SELECT id,kind,parent FROM documents').iterate()) {
      const record = node(id)
      record.kind = kind
      record.parent = parent || null
      if (parent) node(parent).links.add(id)
    }
    for (const { id, kind, body } of db.prepare('SELECT id,kind,body FROM documents').iterate()) {
      const data = JSON.parse(body), current = node(id)
      current.projectId = typeof data?.project_id === 'string' ? data.project_id : ''
      if (kind === 'project') projects.push({ id, title: data.title })
      if (kind === 'media' && typeof data.url === 'string') registered.set(path.basename(data.url), { id, name: data.name })
      // Include archived cuts, library versions and nested workbench snapshots.
      const stack = [data]
      while (stack.length) {
        const value = stack.pop()
        if (typeof value === 'string') {
          if (sequences.has(value)) {
            for (const name of sequences.get(value)) {
              current.files.add(name)
              referenced.add(name)
            }
          }
          if (files.has(value) && kind !== 'media') {
            current.files.add(value)
            referenced.add(value)
          }
          if (value !== id && nodes.has(value) && nodes.get(value).kind !== 'project') {
            current.links.add(value)
            if (nodes.get(value).kind === 'media') referenced.add(value)
          }
          for (const match of value.matchAll(/\/media\/([\w.-]+)/g)) {
            const name = match[1]
            current.files.add(name)
            if (kind !== 'media' || value !== data.url) referenced.add(name)
          }
        } else if (value && typeof value === 'object') {
          for (const child of Object.values(value)) stack.push(child)
        }
      }
    }
  } finally { db.close() }
  const graph = { nodes, registered }
  const owners = new Map()
  for (const project of projects) {
    const names = reachableFiles(graph, project.id)
    const remaining = remainingReferences(nodes, deletedProjectDocs(nodes, project.id))
    project.bytes = 0
    project.count = 0
    project.masters = 0
    project.exclusiveBytes = 0
    project.exclusiveCount = 0
    for (const name of names) {
      if (!files.has(name)) continue
      const bytes = files.get(name)
      project.bytes += bytes
      if (name.endsWith('.exr')) project.masters += bytes
      project.count++
      owners.set(name, (owners.get(name) || 0) + 1)
      if (!remaining.has(name)) {
        project.exclusiveBytes += bytes
        project.exclusiveCount++
      }
    }
    project.sharedBytes = project.bytes - project.exclusiveBytes
    project.sharedCount = project.count - project.exclusiveCount
  }
  let shared = 0
  const candidates = []
  for (const [name, size] of files) {
    if (owners.get(name) > 1) shared += size
    const media = registered.get(name)
    if (!name.startsWith('.') && !/\.(exr|json)$/i.test(name) && !owners.has(name) && !referenced.has(name) && !referenced.has(media?.id))
      candidates.push({ name, label: media?.name || name, size, registered: Boolean(media) })
  }
  return { shared, projects: projects.sort((a,b) => b.bytes - a.bytes), candidates: candidates.sort((a,b) => b.size - a.size), graph }
}

function projectPlan(id) {
  const files = loadFiles()
  const index = mediaIndex(files)
  const project = index.projects.find(item => item.id === id)
  if (!project) return { missing: true }
  const names = [...reachableFiles(index.graph, id)].filter(name => files.has(name))
  return { project: { id: project.id, title: project.title }, names }
}

function projectPurge(names) {
  const root = join(directory, 'media')
  if (!stat(root)?.isDirectory()) return { removed: 0, failed: 0, kept: 0, keptBytes: 0, removedNames: [] }
  const files = loadFiles()
  const remaining = remainingReferences(mediaIndex(files).graph.nodes)
  let removed = 0, failed = 0, kept = 0, keptBytes = 0
  const removedNames = []
  for (const name of Array.isArray(names) ? names : []) {
    if (typeof name !== 'string' || path.basename(name) !== name || name.startsWith('.')) continue
    const file = join(root, name)
    const info = stat(file)
    if (!info?.isFile() || info.nlink !== 1) continue
    if (remaining.has(name)) {
      kept++
      keptBytes += info.size
      continue
    }
    try {
      fs.unlinkSync(file)
      removed += info.size
      removedNames.push(name)
    } catch { failed++ }
  }
  return { removed, failed, kept, keptBytes, removedNames }
}

function report(items) {
  const disk = fs.statfsSync(directory)
  const files = new Map()
  const groups = { media: 0, masters: 0, database: 0, thumbnails: 0, proxies: 0, exports: 0, geometry: 0, stage: 0, other: 0 }
  const categories = new Map([['media','media'], [cacheFolder,'exports'], ['thumbnails','thumbnails'], ['stage-geometry','geometry'], ['stage-cache','stage']])
  let skipped = 0
  function walk(dir, group) {
    for (const entry of entries(dir)) {
      const file = join(dir, entry.name)
      const info = stat(file)
      const category = group || (categories.get(entry.name)
        || (/^story\.sqlite(-wal|-shm)?$/.test(entry.name) ? 'database' : 'other'))
      if (info?.isDirectory()) walk(file, category)
      else if (info?.isFile()) {
        if (category === 'media' && entry.name.endsWith('.exr')) groups.masters += info.size
        else if (category === 'thumbnails' && entry.name.startsWith('proxy-')) groups.proxies += info.size
        else groups[category] += info.size
        if (dir === join(directory, 'media')) files.set(entry.name, info.size)
      } else skipped++
    }
  }
  walk(directory)
  const index = mediaIndex(files)
  return {
    total: Object.values(groups).reduce((a,b) => a+b, 0), groups, skipped,
    available: disk.bavail * disk.bsize, capacity: disk.blocks * disk.bsize,
    cleanable: sizeOf(items), shared: index.shared, projects: index.projects, candidates: index.candidates
  }
}
if (clean === 'project-plan') parentPort.postMessage(projectPlan(projectId))
else if (clean === 'project-purge') parentPort.postMessage(projectPurge(purgeNames))
else {
  const items = cacheEntries()
  parentPort.postMessage(clean ? purge(items) : report(items))
}
