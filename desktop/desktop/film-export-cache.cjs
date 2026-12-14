const fs = require('node:fs/promises')
const path = require('node:path')
const {createHash} = require('node:crypto')

const GB = 1024 ** 3
const maximumBytes = 4 * GB
const reserveBytes = 2 * GB
const cacheFolder = 'film-export-cache'
// Immutable entries. The filename stores size and interpolation metadata so
// a power loss can never leave a published partial file or an orphan sidecar.
const entryName = /^v1-([a-f0-9]{64})-(\d+)-(\d+)-(\d+)\.(clip|motion)$/

function cacheKey(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

async function fileStamp(file) {
  if (!file) return null
  const {ino,size,mtimeMs,ctimeMs} = await fs.stat(file)
  return [file,ino,size,mtimeMs,ctimeMs]
}

async function openFilmCache(directory) {
  const root = path.join(directory,cacheFolder)
  const entries = new Map()
  let enabled = true, total = 0
  async function prune() {
    if (!enabled) return
    try {
      if (!(await fs.lstat(root)).isDirectory()) throw Error()
      const space = await fs.statfs(root)
      const limit = Math.min(maximumBytes,total+space.bavail*space.bsize-reserveBytes)
      // Prefer small finished clips over large reusable motion intermediates.
      const ranked = [...entries.values()].sort((a,b)=>a.priority-b.priority || a.time-b.time)
      for (const entry of ranked) {
        if (total <= limit) break
        const info = await fs.lstat(entry.file).catch(()=>null)
        if (info && (!info.isFile() || info.nlink!==1)) continue
        if (info) await fs.unlink(entry.file)
        total -= entry.size
        entries.delete(entry.key)
      }
      enabled = limit > 0
    } catch { enabled = false }
  }
  try {
    await fs.mkdir(root,{recursive:true})
    if (!(await fs.lstat(root)).isDirectory()) throw Error()
    for (const name of await fs.readdir(root)) {
      const match = name.match(entryName)
      if (!match) continue
      const [,key,size,frames,cuts,kind] = match
      const file = path.join(root,name)
      const stat = await fs.lstat(file).catch(()=>null)
      if (!stat?.isFile() || !stat.size || stat.size!==Number(size)) continue
      entries.set(key,{key,file,size:stat.size,time:stat.mtimeMs,frames:Number(frames),cuts:Number(cuts),priority:kind==='motion'?0:1})
      total += stat.size
    }
    await prune()
  } catch { enabled = false }
  return {
    get enabled() { return enabled && total<maximumBytes },
    async read(key,target) {
      const entry=entries.get(key)
      if (!enabled || !entry) return null
      try {
        await fs.link(entry.file,target)
        const now = new Date()
        entry.time = now.getTime()
        await fs.utimes(target,now,now).catch(()=>{})
        const {frames,cuts} = entry
        return {motion:frames ? {frames,cuts} : null}
      } catch { return null }
    },
    async save(key,source,motion,kind='clip') {
      if (!enabled || entries.has(key)) return
      try {
        const {size} = await fs.stat(source)
        if (!size || size > maximumBytes/2) return
        const {frames=0,cuts=0} = motion || {}
        const file = path.join(root,`v1-${key}-${size}-${frames}-${cuts}.${kind}`)
        await fs.link(source,file)
        entries.set(key,{key,file,size,time:Date.now(),frames,cuts,priority:kind==='motion'?0:1})
        total += size
        if (total>maximumBytes) await prune()
      } catch { /* Cache contention or a volume without hard links must not break an export. */ }
    },
    prune,
  }
}
module.exports={cacheKey,fileStamp,openFilmCache,cacheFolder,entryName}
