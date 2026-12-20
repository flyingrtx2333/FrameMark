// @ts-check
import { request } from './transport.js'

/** @typedef {{title:string,script:string,speakerId?:string,blockSpeakers?:Record<string,string>,blockIds?:string[],direction:string,speed:number,pause:number,style:'calm'|'soft'}} Draft */
/** @typedef {Draft & {id:string,revision:number,updated_at:string}} Work */
/** @typedef {import('../../shared/types/domain').JobRecord} Job */
/** @typedef {{id:string,speakerId?:string,speakerName?:string,voiceVersion?:string,style:Draft['style'],speed:number,direction:string}} Take */
/** @typedef {{id:string,title:string,updated_at:string,status?:string,jobId?:string}} Summary */
/** @typedef {{id:string,jobId:string,url:string,duration:number,created_at:string,revision:number,style:string}} Version */
/** @typedef {{voiceHost:string,voiceModel:string,state:string,preloading:boolean,idleSeconds?:number,error?:string}} ModelState */
/** @typedef {{id:string,name:string,version?:string,source:'builtin'|'design'|'import',description?:string,duration?:number,url?:string,peaks?:number[]}} Speaker */
const base = '/api/story/voice'

export const voiceApi = {
  /** @param {string} id @param {string} [action] @param {FormData | object} [data] @param {AbortSignal} [signal] */
  lab: (id,action='',data,signal) => request(base+'/lab/'+id+(action?'/'+action:''),{
    method:action?'POST':'GET',body:data instanceof FormData?data:JSON.stringify(data),signal,
  }),
  /** @returns {Promise<{items:Speaker[]}>} */
  speakers: () => request(base+'/speakers'),
  /** @param {{name:string,description:string,pcm:string}} data @returns {Promise<Speaker>} */
  addSpeaker: data => request(base+'/speakers',{method:'POST',body:JSON.stringify(data)}),
  /** @param {string} id @param {string} name @returns {Promise<Speaker>} */
  renameSpeaker: (id,name) => request(base+'/speakers/'+id,{method:'PUT',body:JSON.stringify({name})}),
  /** @param {string} id */
  removeSpeaker: id => request(base+'/speakers/'+id,{method:'DELETE'}),
  /** @param {{builtin?:boolean,description?:string}} data @param {AbortSignal} signal @returns {Promise<{wav:string}>} */
  speakerSample: (data,signal) => request(base+'/speakers/sample',{method:'POST',body:JSON.stringify(data),signal}),
  /** @returns {Promise<ModelState>} */
  modelState: () => request(base+'/model'),
  /** @param {ModelState} model @param {'preload'|'unload'} action @returns {Promise<ModelState>} */
  controlModel: ({voiceHost,voiceModel},action) => request(base+'/model',{method:'POST',body:JSON.stringify({voiceHost,voiceModel,action})}),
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
  /** @param {Work} work @returns {Promise<{clips:Record<string,Take & {url:string,duration:number,peaks:number[],takes?:Take[]}>}>} */
  clips: work => request(base+'/'+work.id+'/clips',{method:'POST',body:JSON.stringify({revision:work.revision})}),
  /** @param {Work} work @param {string} block @param {string} clipId */
  selectTake: (work,block,clipId) => request(base+'/'+work.id+'/take',{method:'POST',body:JSON.stringify({revision:work.revision,block,clipId})}),
  /** @param {Work} work @param {{preview?:string,start?:number,end?:number,block?:string,redo?:boolean}} options @returns {Promise<Job>} */
  generate: (work,options) => request(base+'/'+work.id+'/generate',{method:'POST',body:JSON.stringify({...options,revision:work.revision})}),
  /** @param {Work} work @param {string} jobId @param {string} block @returns {Promise<Job>} */
  dequeue: (work,jobId,block) => request(base+'/'+work.id+'/dequeue',{method:'POST',body:JSON.stringify({jobId,block,revision:work.revision})}),
  /** @param {string} id @param {string} jobId @returns {Promise<Job>} */
  cancel: (id,jobId) => request(base+'/'+id+'/cancel',{method:'POST',body:JSON.stringify({jobId})}),
}
