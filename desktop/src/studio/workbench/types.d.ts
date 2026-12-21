import type { EpisodeView, JobRecord, RevisionSummary } from '../../../shared/types/domain'
import type { Asset, AssetKind, ImageEditor, LibraryAsset, Revision, ShotImport, Variant, WorkbenchData } from '../../../shared/types/workbench'
export type { Asset, AssetKind, LibraryAsset, Prop, Revision, RevisionInput, Variant } from '../../../shared/types/workbench'

export type Context = {
  signal:AbortSignal, episode():EpisodeView | null, error(message:string):void, notice(message:string):void,
  refreshCast(id:string,selected?:string[]):Promise<void>
  applyChanges(patch:import('../../../shared/types/workbench').ShotChanges):void
  invalidateScenes():void
  reload():Promise<void>, openEpisode(id:string):Promise<unknown>, selectShot(id:string):void
}
export type Action = () => unknown
export type Confirmation = {title:string, message:string, action:Action, confirmLabel?:string, danger?:boolean, allowWhileBusy?:boolean}
export type State = {
  data:WorkbenchData, revision:number, ready:boolean, syncError:string,
  busy:boolean, confirming:boolean, error:string, modal:string, menu:string, confirm:Confirmation | null,
  historyScope:string, history:RevisionSummary[], historyPreview:Revision | null, historyLoading:boolean, historyPreviewLoading:boolean,
  importBase:string, importRemoved:string[], importRows:ShotImport[], importFilename:string, importUndoId:string,
  batchAssetKind:AssetKind | '', batchAssets:Asset[], selected:string[], batchType:string,
  asset:Asset | null, assetKind:AssetKind, assetVariantName:string, assetName:string, assetPrompt:string, assetMedia:Variant | null,
  voiceTab:string, voiceSearch:string, voiceGender:string, voiceAge:string, voiceSelection:{url:string} | null,
  presetTab:string, presetSearch:string, presetSelection:string[],
  imageEditor:ImageEditor | null, filmEditor:boolean, fullPrompt:boolean,
  libraryFocus:LibraryAsset | null,
  libraryCategory:string, librarySearch:string, libraryScope:string,
  modelSearch:string, modelTab:string, modelName:string, resolution:string, duration:number,
  sceneScope:string, pendingJobs:JobRecord[], appearanceSelection:string[]
}
export type Session = {
  state:State, context:Context, episodeId():string, projectId():string,
  ask(title:string, message:string, action:Action, danger?:boolean):void, guard(action:Action):Promise<unknown>
}
export type DocumentActions = ReturnType<typeof import('../session/workbenchDocument').workbenchDocument>
