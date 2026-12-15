// @ts-check
const { scriptExcerptLength } = require('../../shared/contracts/agent-context.mjs')
/** @import { ProjectContext, Fields } from '../services/types' */
/** @typedef {Fields & {number:string, cast?:{name:string}[], prompt?:string}} ShotPreview */
/** @typedef {Fields & {id:string, name:string, hasReference?:boolean}} Person */
/** @typedef {{script?:string,scriptLength?:number,characters?:Person[],shots?:ShotPreview[],
 * currentShot?:ShotPreview,filmSubtitles?:{cues:unknown[]},
 * stage3d?:{open:boolean,layouts: Array<Fields & {shot:string}>,assets:Person[]}}} Preview */

// Only shrink the planning request. Image generation, approvals and execution
// retain the original summary and project records. Every omission is queryable.
/** @param {ProjectContext} context */
function workspaceForPrompt({ summary, research, episode, selectedCharacters }) {
  if (!summary || !research || !episode) return summary || {project:null}
  const {script,scriptLength,characters,shots,currentShot,filmSubtitles,stage3d} = /** @type {Preview} */ (summary)
  const focus = currentShot?.number
  const neighbors = shotWindow(shots || [],focus ? shots?.findIndex(item=>item.number === focus) : -1)
    .filter(item=>item.number !== focus)
  const cast = new Set([...(currentShot?.cast || []), ...(neighbors || []).flatMap(item=>item.cast || [])].map(person=>person.name))
  const explicit = new Set(selectedCharacters?.map(person=>person.castId))
  const excerpt = script?.slice(0,scriptExcerptLength(Boolean(focus)))
  const length = scriptLength ?? script?.length
  return {
    ...summary,
    script:excerpt,
    ...(length > excerpt?.length && {scriptLookup:{id:episode.id,length}}),
    ...(shots && {shotCount:episode.segments.length, shots:neighbors}),
    characters:characters?.map((person,i)=> {
      if (explicit.has(person.id) || cast.has(person.name) || (!focus && i < 3)) return person
      return {id:person.id,name:person.name,hasReference:person.hasReference}
    }),
    filmSubtitles:filmSubtitles && {...filmSubtitles,cues:filmSubtitles.cues.slice(0,8)},
    stage3d:stage3d && {
      ...stage3d,
      layouts:stage3d.layouts.map(item=>item.shot === focus ? item : {shot:item.shot,id:'layout:'+item.shot}),
      assets:stage3d.open ? stage3d.assets : stage3d.assets.map(({id,name,type})=>({id,name,type})),
    },
  }
}

/** @param {ProjectContext['research']} research @param {number} historyCount */
function directoryForPrompt(research, historyCount) {
  const recent = new Set(historyCount ? research.currentMessages.slice(-historyCount).map(item=>item.id) : [])
  const scenes = research.search({kinds:['scene']})
  const memory = research.search({kinds:['memory']})
  return {
    sceneCount:scenes.total, scenes:scenes.items.slice(0,4),
    memory:memory.items.filter(item=>!recent.has(item.id)).slice(0,3),
  }
}

/** @template T @param {T[]} items @param {number} index */
function shotWindow(items,index) {
  return index >= 0 ? items.slice(Math.max(0,index-2),index+3) : items.slice(0,5)
}

module.exports = {workspaceForPrompt,directoryForPrompt,shotWindow}
