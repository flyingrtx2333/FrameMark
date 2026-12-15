// @ts-check
/** @import * as W from '../types/workbench' */
/** @import {RevisionSummary, SegmentRecord, JobRecord} from '../types/domain' */
import { clientFor, endpoint, object, requireInput } from './endpoint.mjs'
import { document } from './studio.mjs'

/** @param {unknown} value @returns {value is {id:string} & Record<string,unknown>} */
const identified = value => object(value) && typeof value.id === 'string' && !!value.id
/** @param {unknown} value @returns {value is W.Revision} */
const revision = value => identified(value) && typeof value.scope === 'string' && typeof value.episode_id === 'string'
/** @param {unknown} value @returns {value is {items:RevisionSummary[]}} */
const history = value => object(value) && Array.isArray(value.items) && value.items.every(item =>
  identified(item) && typeof item.scope === 'string' && typeof item.updated_at === 'string')
/** @param {unknown} value @returns {value is {url:string, id?:string, characterVersionId?:string}} */
const attachment = value => object(value) && typeof value.url === 'string' && (identified(value) || typeof value.characterVersionId === 'string')
/** @param {unknown} value @returns {value is SegmentRecord} */
const segment = value => identified(value) && typeof value.episode_id === 'string' && typeof value.segment_index === 'number'
/** @param {unknown} value @returns {value is JobRecord} */
const exportJob = value => identified(value) && value.job_type === 'VIDEO_EXPORT' && typeof value.status === 'string'
/** @param {unknown} value @returns {value is W.FilmPreview} */
const preview = value => object(value) && ['width','height','duration','fps','clipCount'].every(key => Number.isFinite(value[key]))
  && ['clipIds','clipEnds','clipRates','cueRanges'].every(key => Array.isArray(value[key]))
  && (value.exportMode === 'quality' || value.exportMode === 'fast')

/** @param {unknown} body */
function validateFilm(body) {
  requireInput(object(body) && (body.film == null || (object(body.film)
    && (body.film.clips == null || Array.isArray(body.film.clips)))), '剪辑草稿无效')
}

/** @param {unknown} value @returns {value is {rows:W.ShotImport[],base:string,removed:string[]}} */
const sheetPreview = value => object(value) && Array.isArray(value.rows) && typeof value.base === 'string' && Array.isArray(value.removed)
/** @param {unknown} value @returns {value is {undoRevisionId:string}} */
const imported = value => object(value) && typeof value.undoRevisionId === 'string'
/** @param {unknown} value @returns {value is JobRecord} */
const cancelled = value => identified(value) && value.status === 'CANCELLED' && typeof value.message === 'string'
const base = 'episodes/:id/workbench/'
export const workbenchRoutes = {
  shotTemplate: endpoint('GET', 'workbench/import-template', value => value instanceof Blob),
  previewShotImport: endpoint('POST', base+'import/preview', sheetPreview),
  importShots: endpoint('POST', base+'import', imported, body=>{
    requireInput(object(body) && body.confirmReplace===true && Array.isArray(body.rows)
      && typeof body.base === 'string' && Number.isSafeInteger(body.revision),'请重新预览并确认导入')
  }),
  cancelWorkbenchMedia: endpoint('POST', base+'media-jobs/:item/cancel', cancelled),
  applyWorkbenchMedia: endpoint('POST', base+'media/:item/apply', identified),
  workbenchHistory: endpoint('GET', base + 'history', history),
  workbenchRevision: endpoint('GET', base + 'history/:item', revision),
  saveWorkbenchRevision: endpoint('POST', base + 'history', identified, body => {
    requireInput(object(body) && typeof body.scope === 'string' && ['shots','script','film','assets'].includes(body.scope)
      && (body.label == null || typeof body.label === 'string')
      && (body.content == null || typeof body.content === 'string'), '历史版本参数无效')
  }),
  restoreWorkbenchRevision: endpoint('POST', base + 'history/:item/restore', document, body => {
    requireInput(object(body) && Number.isSafeInteger(body.revision) && Number(body.revision) >= 0, '请提供当前工作台版本')
  }),
  saveWorkbenchAppearances: endpoint('PUT', base + 'characters/:item/appearances', document, body => {
    requireInput(object(body) && Number.isSafeInteger(body.revision) && Number(body.revision) >= 0
      && Array.isArray(body.segmentIds) && body.segmentIds.every(id => typeof id === 'string' && id), '分镜选择无效')
  }),
  attachWorkbenchAsset: endpoint('POST', base + 'assets/attach', attachment, body => {
    requireInput(identified(body) && typeof body.category === 'string', '请选择素材')
  }),
  bindWorkbenchImage: endpoint('POST', base + 'images/:item', value => segment(value) || document(value), body => {
    requireInput(object(body) && (body.kind == null || body.kind === 'frame' || body.kind === 'position' || body.kind === 'storyboard'), '图片类型无效')
  }),
  previewFilmExport: endpoint('POST', 'episodes/:id/export-preview', preview, validateFilm),
  createVideoExport: endpoint('POST', 'episodes/:id/exports', exportJob, body => {
    validateFilm(body)
    requireInput(object(body) && body.confirmExport === true, '请确认导出')
  }),
}

/** @param {string} method @param {string[]} parts */
export function workbenchRoute(method, parts) {
  return Object.values(workbenchRoutes).find(route => route.matches(method, parts))
}

/** @param {import('./endpoint.mjs').Request} request */
export function createWorkbenchClient(request) {
  const call = clientFor(request)
  const routes = workbenchRoutes
  /** @overload @param {string} id @param {string} item @param {W.FrameEdit} body @returns {Promise<SegmentRecord>} */
  /** @overload @param {string} id @param {string} item @param {W.ImageEdit} body @returns {Promise<import('./studio.mjs').WorkbenchDocument>} */
  /** @param {string} id @param {string} item @param {W.FrameEdit|W.ImageEdit} body */
  async function bindWorkbenchImage(id, item, body) {
    const result = await call(routes.bindWorkbenchImage, id, {item,body})
    if (result.episode_id !== id || (body.kind === 'frame' ? !segment(result) || result.id !== item : !document(result))) throw new Error('图片绑定目标已变化')
    return result
  }
  return {
    bindWorkbenchImage,
    /** @param {string} id @param {File} file */
    previewShotImport(id,file) {
      const body = new FormData()
      body.append('file',file)
      return call(routes.previewShotImport,id,{body})
    },
    /** @param {string} id @param {W.ShotImport[]} rows @param {string} base @param {number} revision */
    importShots: (id,rows,base,revision)=>call(routes.importShots,id,{body:{rows,base,revision,confirmReplace:true}}),
    /** @param {string} id @param {string} item */
    cancelWorkbenchMedia: (id,item)=>call(routes.cancelWorkbenchMedia,id,{item}),
    /** @param {string} id @param {string} item */
    applyWorkbenchMedia: (id,item)=>call(routes.applyWorkbenchMedia,id,{item}),
    /** @param {string} id @param {string} scope */
    workbenchHistory: (id, scope) => call(routes.workbenchHistory, id, {query:{scope:scope ?? '', summary:'true'}}),
    /** @param {string} id @param {string} item */
    workbenchRevision: (id, item) => call(routes.workbenchRevision, id, {item}),
    /** @param {string} id @param {W.RevisionInput} body */
    saveWorkbenchRevision: (id, body) => call(routes.saveWorkbenchRevision, id, {body, query:{summary:'true'}}),
    /** @param {string} id @param {string} item @param {number} revision */
    restoreWorkbenchRevision: (id, item, revision) => call(routes.restoreWorkbenchRevision, id, {item,body:{revision},query:{document:'true'}}),
    /** @param {string} id @param {string} item @param {{revision:number,segmentIds:string[]}} body */
    saveWorkbenchAppearances: (id, item, body) => call(routes.saveWorkbenchAppearances, id, {item,body}),
    /** @param {string} id @param {W.Attachment} body */
    attachWorkbenchAsset: (id, body) => call(routes.attachWorkbenchAsset, id, {body}),
    /** @param {string} id @param {W.FilmRequest} film */
    previewFilmExport: (id, film) => call(routes.previewFilmExport, id, {body:{film}}),
    /** @param {string} id @param {W.FilmRequest} [film] */
    createVideoExport: (id, film) => call(routes.createVideoExport, id, {
      body:{confirmExport:true, generateSrt:true, ...(film ? {film} : {})},
    }),
  }
}
