import type { CastMemberRecord, EpisodeView, RevisionSummary, SegmentRecord } from './domain'
import type { FilmDraft } from './studio'

export type ShotQuery = {segmentIds:string[], cast?:boolean}
export type ShotChanges = {id:string, segments:SegmentRecord[], cast?:CastMemberRecord[], stale_video_ids?:string[]}
export type AssetKind = 'character' | 'scene' | 'prop'
export type Variant = {
  id?:string, url?:string, name?:string, prompt?:string, characterVersionId?:string, sceneVersionId?:string,
  sceneId?:string, sourceVideoId?:string, sourceTimeSeconds?:number
}
export type Asset = {
  id?:string, name?:string, location?:string, extracted_name?:string, description?:string, prompt?:string,
  face_url?:string, face_media_id?:string, character_version_id?:string, mediaId?:string, url?:string,
  variants?:Variant[], sourceVideoId?:string, sourceTimeSeconds?:number, sceneKey?:string, sceneDescription?:string,
  custom?:boolean, segments?:SegmentRecord[],
  selectedScene?:{id?:string, sceneId?:string, sceneName?:string, reference_url?:string, reference_media_id?:string}
}
export type Prop = Asset & {id:string, name:string, url:string}
export type AssetCursor = {created:string,id:string}
export type AssetQuery = {
  category:'all'|'character'|'scene'|'frame'|'video', limit?:number, cursor?:AssetCursor,
  projectId?:string, keyword?:string, sceneKey?:string, favorites?:string[]
}
export type AssetPage = {items:LibraryAsset[], nextCursor:AssetCursor|null}
export type LibraryAsset = {
  id:string, url:string, sourceCategory?:string, sourceId?:string, title?:string, category?:string, variantId?:string,
  media_type?:string, mime_type?:string, favorite_id?:string, project_title?:string, owned?:boolean, variants?:Variant[],
  project_id?:string, media_id?:string, segment_id?:string, scene_key?:string, segment_index?:number,
  location?:string, label?:string, prompt?:string, model_name?:string, duration_seconds?:number, version_no?:number
}
export type ImageEditor = {url?:string, name?:string, kind?:AssetKind, asset?:Asset, aiMode?:string, imageFile?:File, saveError?:string}
export type ShotImport = {shot:string, duration:number, prompt:string}
export type RevisionInput = {scope:'script'|'shots'|'assets'|'film', label:string, content?:string}
export type Revision = Pick<RevisionSummary,'id'|'scope'> & Partial<RevisionSummary> & {
  episode_id:string, title?:string,
  data?:{segments?:SegmentRecord[], document?:{data:WorkbenchData}},
  content?:string, script?:string, scene_layout?:unknown, snapshot?:Partial<Pick<EpisodeView,'segments'|'cast'|'script'>> & {project?:Partial<EpisodeView['project']>}, workbench?:{data:WorkbenchData}
}
export type WorkbenchData = {
  preferences?:{directorStyle?:string, adaptive?:boolean}, film?:FilmDraft,
  cast?:Record<string,{variants?:Variant[]}>, scenes?:Record<string,Asset & {hidden?:boolean}>, props?:Prop[],
  voices?:Record<string,{url:string}>, images?:Record<string,{url:string}>,
  shotAssets?:Record<string,{props?:string[], voiceIds?:string[], excludedCharacters?:string[]}>
}

export type Attachment = {id:string, category:string, kind:AssetKind, variantId?:string|null}
export type FrameEdit = {
  kind:'frame', mediaId?:string|null, mediaUrl?:string, expectedUrl?:string, removeImageId?:string,
  replaceImageId?:string, append?:boolean, useCurrentFrame?:boolean
}
export type ImageEdit = {kind:'storyboard'|'position', mediaId:string}
export type ExportOptions = {rifeFps?:number, compareRife?:boolean, exportMode?:'fast'|'quality'}
export type FilmRequest = Partial<FilmDraft> & ExportOptions & {exportRange?:{start:number,end:number}}
export type FilmPreview = {
  width:number, height:number, duration:number, fps:number, clipCount:number, subtitleCount:number,
  clipIds:(string|null)[], clipRates:number[], clipEnds:number[], cueRanges:[number,number][],
  format:string, codec:string, crf:number, baseCrf:number, audio:string, sampleRate:number,
  hardware:string|null, exportMode:'fast'|'quality'
}

export type VoicePreview = {
  voice:string, text:string, description:string, requestId:string,
  speechRate:number, pitchRate:number, confirm:true
}
export type MediaTask = {idempotencyKey:string, confirm:true, target:string} & (
  | {operation:'image', targetKind:AssetKind|'position', segmentId?:string, name?:string, prompt:string,
     aspectRatio:string, referenceMediaIds?:string[], referenceVersionId?:string}
  | {operation:'extract_audio'|'remove_subtitles', segmentId:string, videoId:string, rectangle?:[number,number,number,number]}
)
