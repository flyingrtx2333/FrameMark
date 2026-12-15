import { stageBinary } from './air-review.cjs'
import { stride } from './secondary.mjs'

// Shading edits, output range and delivery fps do not affect 30 Hz dynamics.
// Include the complete rig/target graph for directed takes and rigid contacts.
export function motionCache(shot, delivery, options, ratio, directionRevision) {
  const cache = new Map()
  const {directory, version, stats={}, signal} = options || {}
  const directed=shot.nodes.some(n=>n.direction)
  const nodes=shot.nodes.filter(n=>directed || !['sun','area','point','spot'].includes(n.kind))
    .map(n=>{
      const {finishes,characterLook,surfacePhysics,label,locked,...data}=n
      return data
    })
  const assets=new Set(nodes.flatMap(n=>[n.asset,...(n.actions||[]).map(a=>a.asset)]).filter(Boolean))
  const hashes=[...assets].map(id=>delivery?.hashes?.[id])
  const source=directory && version && hashes.every(Boolean) &&
    JSON.stringify([version, directionRevision, directed && ratio, hashes, nodes, shot.windField, shot.cuts, shot.camera,
      shot.gravity, shot.floor, shot.duration_seconds])
  return {
    cache,
    async load(n) {
      if (!source) return
      signal?.throwIfAborted()
      const entry=stageBinary(directory,'character-motion',source+n.id,'.motion')
      const bytes=await entry.read()
      const width=n.secondary.chains.reduce((sum,c)=>sum+c.bones.length*stride,0)
      if (bytes?.length && bytes.length%(width*4)===0) {
        const data=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4)
        if (data.every(Number.isFinite)) cache.set(n.id,data)
      }
      return entry
    },
    async save(id, entry, solver, requested) {
      cache.delete(id)
      if (!solver) return
      const {history,reused}=solver
      stats.secondaryCachedTicks=(stats.secondaryCachedTicks||0)+Math.min(reused,requested)
      stats.secondarySolvedTicks=(stats.secondarySolvedTicks||0)+history.length-reused
      if (!entry || history.length<=reused || history.length*history[0].byteLength>64*1024**2) return
      signal?.throwIfAborted()
      await entry.write(Buffer.concat(history.map(row=>Buffer.from(row.buffer,row.byteOffset,row.byteLength))))
    },
  }
}
