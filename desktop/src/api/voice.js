// @ts-check
import { request } from './transport.js'

/** @typedef {{title:string,script:string,blockIds?:string[],direction:string,speed:number,pause:number,style:'calm'|'soft'}} Draft */
/** @typedef {Draft & {id:string,revision:number,updated_at:string}} Work */
/** @typedef {import('../../shared/types/domain').JobRecord} Job */
/** @typedef {{id:string,title:string,updated_at:string,status?:string,jobId?:string}} Summary */
/** @typedef {{id:string,jobId:string,url:string,duration:number,created_at:string,revision:number,style:string}} Version */
const base = '/api/story/voice'

export const voiceApi = {
  /** @param {{voiceHost:string,voiceModel:string}} config @returns {Promise<{gpu:string,free:number}>} */
  probe: config => request(base+'/probe',{method:'POST',body:JSON.stringify(config)}),
  /** @returns {Promise<{items:Summary[]}>} */
  list: () => request(base),
  /** @param {string} id @returns {Promise<{work:Work,task:Job|null,versions:Version[]}>} */
  read: id => request(base+'/'+id),
  /** @param {Draft & {id?:string,revision?:number}} draft @returns {Promise<Work>} */
  save: draft => request(base+(draft.id ? '/'+draft.id : ''),{method:draft.id?'PUT':'POST',body:JSON.stringify(draft)}),
  /** @param {Work} work */
  remove: work => request(base+'/'+work.id,{method:'DELETE',body:JSON.stringify({revision:work.revision})}),
  /** @param {Work} work @returns {Promise<{clips:Record<string,{id:string,url:string,duration:number,peaks:number[]}>}>} */
  clips: work => request(base+'/'+work.id+'/clips',{method:'POST',body:JSON.stringify({revision:work.revision})}),
  /** @param {Work} work @param {{preview?:string,start?:number,end?:number,block?:string,redo?:boolean}} options @returns {Promise<Job>} */
  generate: (work,options) => request(base+'/'+work.id+'/generate',{method:'POST',body:JSON.stringify({...options,revision:work.revision})}),
  /** @param {Work} work @param {string} jobId @param {string} block @returns {Promise<Job>} */
  dequeue: (work,jobId,block) => request(base+'/'+work.id+'/dequeue',{method:'POST',body:JSON.stringify({jobId,block,revision:work.revision})}),
  /** @param {string} id @param {string} jobId @returns {Promise<Job>} */
  cancel: (id,jobId) => request(base+'/'+id+'/cancel',{method:'POST',body:JSON.stringify({jobId})}),
}
