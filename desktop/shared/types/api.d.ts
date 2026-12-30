import type { EpisodeSummary, VideoTakeRecord, EpisodeView, ProjectRecord, MediaAssetRecord, SegmentRecord, JobRecord, CastMemberRecord, CreativeChatRecord } from './domain'
import type { LibraryAsset, MediaTask, VoicePreview } from './workbench'
import type { LegacyAuth, LegacyEditing, LegacyAssets, LegacyGeneration } from './legacy-api'
import type { TakeTarget } from './domain'

type Payload = Record<string, unknown>
export type H3Input = Payload & {
  segmentId?: string, versionNo?: number
  referenceImageUrls?: string[]
  referenceVideos?: Array<{ url: string, durationSeconds: number }>
  aspectRatio?: string
}
export type H3Status = {
  configured: boolean, enabled: boolean, validation_status: string, credential_mode: string,
  validation_error?: string, provider_key?: string, updated_at?: string
}
export type H3Task = {
  id: string, status?: string, resolution?: string, duration?: number, ratio?: string,
  content?: { url?: string }, error?: { message?: string }
}

export type H3Request = (path: string, options?: RequestInit) => Promise<Partial<H3Status> & {
  task_id?: string, task?: H3Task, id?: string, version_no?: number, status?: string
}>

type Item = Payload & { id: string }
type Items<T = Item> = { items: T[], total?: number }
type Deleted = { deleted: boolean }
type Creator = { id: string, nickname: string, avatar_key: string, tenant_name: string, stats: Record<string,number>, wallet: Record<string,string> }
export type LibraryVersion = Item & {status: string, version_no: number, preset_key?:string, description?: string, reference_url?: string, role_type?: string}
export type LibraryItem = Item & {name: string, description?: string, preview_url?:string, preset_key?:string, versions: LibraryVersion[]}
type FilmAsset = MediaAssetRecord & { kind:string, duration?: number, name:string }
type VideoPage = Items<VideoTakeRecord> & { total: number }
type PromptPreview = Payload & { prompt:string, signature?:string, segment?:SegmentRecord }
type StageDocument = { revision:number, shots: Record<string,Payload> }
type Credentials = { configured:boolean, enabled:boolean, credential_mode:string, validation_status?:string }
type Login = { access_token:string, tenant_id?:string | number, user?:Creator }
type AiSettings = Payload & {
  imageBackend:string, imageBaseUrl:string, imagePort:number, imageHost:string, minimaxBaseUrl:string, useMinimaxIr:boolean,
  vgenvTier:string, upscaleHost:string, rifeHost:string, rifeDevice:string, maskedKeys:Record<string,string>,
  textKeyMasks:Record<string,string>, imageKeyMasks:Record<string,string>,
  hasApiKey:boolean, hasImageApiKey:boolean, hasVideoApiKey:boolean, hasCompshareApiKey:boolean, hasVgenvApiKey:boolean
}
type MasterManifest = Payload & {
  frames:Array<{bytes:number, samples?:number}>, resolution:[number,number], proxy:string,
  objects?:Record<string,Payload>, auxiliary?:string[]
}
type ModelList<T> = { models: T[], default_model: string }
export type VideoModel = {
  model_name: string, display_name: string, provider_key?: string, default_resolution: string,
  supports_audio: boolean, aspect_ratios?: string[], resolutions: string[], duration_seconds?: number[],
  supports_video_reference?: boolean, supports_first_last_frame?: boolean
}
export type ImageOptions = ModelList<{model_name:string, display_name:string, seedance_text_to_image_compatible?:boolean}>
export type VideoOptions = ModelList<VideoModel> & {default_resolution:string, duration_seconds:number}
type ProductionRules = { revision:number, rules:Payload[] }
type StudioApi = ReturnType<typeof import('../contracts/studio.mjs').createStudioClient>

export interface AuthApi extends LegacyAuth {
  login(userName: string, password: string): Promise<Login>
  sendStoryLoginSms(phone: string): Promise<{retry_after_seconds:number}>
  storySmsLogin(phone: string, smsCode: string): Promise<Login>
  me(): Promise<Creator>
}

export interface SettingsApi {
  aiSettings(): Promise<AiSettings>
  saveAiSettings(payload: Payload): Promise<{ saved:boolean } & Pick<AiSettings, 'maskedKeys' | 'textKeyMasks' | 'imageKeyMasks'>>
  listAiModels(connection: Payload): Promise<{ models:string[] }>
  readAiKey(kind: string, baseUrl?: string): Promise<{ key:string }>
  testTextConnection(connection?: Payload): Promise<{ ok:boolean }>
  testVgenvConnection(vgenvApiKey: string): Promise<{ ok:boolean }>
  productionRules(): Promise<ProductionRules>
  saveProductionRules(payload: Payload): Promise<ProductionRules>
}

export interface StageApi {
  stage3d(id: string): Promise<StageDocument & { backends:Payload[], prefabs:Item[], assets:Item[], jobs:JobRecord[] }>
  stageCornea(project: string, asset: string, options: Payload): Promise<Item>
  stagePhysics(project:string, asset:string): Promise<Payload>
  stageCharacter(project: string, asset: string): Promise<{report: Payload, look?:Payload}>
  stageLibrary(id: string, project?: string): Promise<Items>
  copyStageAsset(id: string, project: string, itemId: string): Promise<{item:Item, assets:Item[]}>
  saveStage(id: string, payload: Payload): Promise<StageDocument>
  stageBackends(id: string): Promise<Items<Payload> & { available:number }>
  stageMaster(id: string, key: string): Promise<MasterManifest>
  processMaster(id: string, key: string, action: string, data: Payload): Promise<JobRecord>
  stageHistory(id: string): Promise<Items>
  restoreStage(id: string, version: string | number, payload: Payload): Promise<StageDocument>
  uploadStageAsset(projectId: string, file: File): Promise<Item>
  saveStagePrefab(id: string, payload: Payload): Promise<Item>
  deleteStagePrefab(id: string, item: string): Promise<Deleted>
  renderStage(id: string, payload: Payload): Promise<JobRecord | {revision:number, job:JobRecord}>
  controlStageRender(id: string, job: string, action: string): Promise<JobRecord | {cancelled:boolean}>
}

type WorkbenchClient = ReturnType<typeof import('../contracts/workbench.mjs').createWorkbenchClient>
export interface WorkbenchApi extends WorkbenchClient {
  workbenchVoices(): Promise<Items>
  workbenchVoicePreview(id: string, payload: VoicePreview): Promise<{output_url?:string, url?:string, voice?:string, speechRate?:number, pitchRate?:number}>
  workbenchVoiceUpload(id: string, file: File): Promise<MediaAssetRecord>
  workbenchRemoveBackground(episodeId: string, file: File): Promise<Blob>
}

export interface SoundApi {
  sounds(): Promise<Items>
  uploadSound(file: File): Promise<Item>
  shareSound(mediaId: string): Promise<Item>
  editSound(id: string, fields: Payload): Promise<Item>
  removeSound(id: string): Promise<{id:string}>
  useSound(id: string, episodeId: string): Promise<FilmAsset>
}

export interface EditingApi {
  workbenchFilmAssets(episodeId: string): Promise<Items<FilmAsset>>
  workbenchFilmExports(episodeId: string, scope?: string): Promise<Items<FilmAsset>>
  uploadWorkbenchFilmAsset(episodeId: string, file: File, kind?: string): Promise<FilmAsset>
  copySegment(segmentId: string): Promise<SegmentRecord>
}

export interface ProjectCastApi {
  createEpisode(projectId: string, title: string): Promise<EpisodeView>
  renameProjectCast(projectId: string, id: string, name: string, description: string): Promise<CastMemberRecord>
  projectCast(projectId: string): Promise<CastMemberRecord[]>
  createProjectCast(projectId: string, payload: Payload): Promise<CastMemberRecord>
  updateProjectCast(projectId: string, id: string, payload: Payload): Promise<CastMemberRecord>
  deleteProjectCast(projectId: string, id: string): Promise<Deleted>
}

export interface MediaApi {
  workbenchImageSource(episodeId: string, url: string): Promise<Blob>
  washShotFrame(segmentId: string, url: string): Promise<{media:MediaAssetRecord}>
  setFrameWashTag(mediaId: string, isWashed: boolean): Promise<MediaAssetRecord>
  workbenchMedia(episodeId: string, payload: MediaTask): Promise<JobRecord>
  cancelVideo(projectId: string, segmentId: string, videoId: string): Promise<VideoTakeRecord>
  assetPage(query:import('./workbench').AssetQuery):Promise<import('./workbench').AssetPage>
  assets(params?: {category?:'all'|'image-library'|'frame'|'shot-image'|'shot-video', project_id?:string, limit?:number, offset?:number}): Promise<Items<LibraryAsset>>
}

export interface AccountApi {
  profile(): Promise<Creator>
  updateProfile(payload: Payload): Promise<Creator>
  compshareH3Provider(): Promise<H3Status>
  aiCredentials(): Promise<Credentials>
  saveAiCredentials(payload: Payload): Promise<Credentials>
  verifyAiCredentials(): Promise<Credentials>
  setAiCredentialMode(enabled: boolean): Promise<Credentials>
  deleteAiCredentials(): Promise<Credentials>
  wallet(): Promise<Record<string,string>>
  walletTransactions(limit?: number): Promise<unknown[]>
  videoCostEstimate(payload: {modelName:string,resolution:string,durationSeconds:number,framePair?:boolean,aspectRatio?:string,combatEnhancement?:boolean}): Promise<{
    sufficient:boolean, billing_mode:string, model_tier?:string, allowed_tiers?:string[], provider_name?:string,
    estimated_cost_cny?:number|null, reserve_amount?:number|null
  }>
}

export interface ProjectsApi {
  bootstrap(): Promise<{activeEpisode:EpisodeView|null}>
  projects(keyword?: string): Promise<ProjectRecord[]>
  projectCards(keyword?: string): Promise<Array<Partial<ProjectRecord> & {id:string,title:string,first_episode_id?:string,episode_count:number,segment_count:number}>>
  episodePicker(projectId: string): Promise<EpisodeSummary[]>
  resumeEpisode(projectId: string, episodeId: string, step: string): Promise<{saved: boolean}>
  completeEpisode(projectId: string, episodeId: string, completed: boolean): Promise<Awaited<ReturnType<ProjectsApi['projectCards']>>[number]>
  projectNavigation(): Promise<Array<Pick<ProjectRecord, 'id' | 'title'>>>
  project(projectId: string): Promise<ProjectRecord & {episodes:Array<Item & {segment_count:number}>, cast:CastMemberRecord[]}>
  episode(episodeId: string): Promise<EpisodeView>
  shotVideoState(episodeId: string): Promise<Array<{segment_id:string,active_id:string|null,current_id:string|null,duration_seconds:number|null}>>
  createProject(payload: Payload): Promise<EpisodeView>
  createComicProject(payload: Payload): Promise<EpisodeView>
  comicOptions(): Promise<{vision:boolean, edit:boolean}>
  retryComicAnalysis(episodeId: string): Promise<JobRecord>
  updateProject(projectId: string, payload: Payload): Promise<ProjectRecord>
  deleteProject(projectId: string): Promise<Deleted>
  saveScript(episodeId: string, content: string): Promise<{content:string,saved:boolean}>
  analyzeScript(episodeId: string, payload: Payload): Promise<JobRecord>
  generateScript(episodeId: string, payload: Payload): Promise<JobRecord>
  generateStoryboard(episodeId: string, payload: Payload): Promise<JobRecord>
  reviewScriptCast(episodeId: string, payload: Payload): Promise<JobRecord>
}

export interface CharacterModel {
  id: string
  projectId: string
  key: string
  name: string
  url: string
  poster: string
  characterId: string
  created: string
  joints: number
  shapes: number
  clips: string[]
}

export interface LibraryApi extends LegacyAssets {
  characterModels(): Promise<CharacterModel[]>
  consolidateCharacterModels(id: string, payload: { projectId: string, characterId: string, removeIds: string[] }):
    Promise<{ kept: string, removed: number, archived: number, trashed: number }>
  uploadCharacterModel(projectId: string, file: File): Promise<Item>
  characters(options?: { latestOnly?: boolean }): Promise<LibraryItem[]>
  createCharacter(payload: Payload): Promise<LibraryItem>
  updateCharacter(characterId: string, payload: Payload): Promise<Item & {name:string}>
  updateArkPresetPreview(characterId: string, payload: Payload): Promise<{versionNo:number}>
  deleteCharacter(characterId: string): Promise<Deleted>
  characterDuplicates(): Promise<{ groups: Array<{ id: string, reason: string, suggestedKeepId: string, characters: Array<any> }> }>
  mergeCharacters(payload: { keepId: string, removeIds: string[] }): Promise<{ kept: string, removed: number, reboundCast: number }>
  createCharacterVersion(characterId: string, payload: Payload): Promise<Item>
  updateCharacterVersion(versionId: string, payload: Payload): Promise<Item>
  generateCharacterView(versionId: string, view: string, projectId?: string): Promise<JobRecord>
  lockCharacterVersion(versionId: string, options?: { createVirtualAsset?: boolean }): Promise<Item>
  createCharacterVirtualAsset(versionId: string): Promise<JobRecord>
  createAllCharacterVirtualAssets(): Promise<{jobs:JobRecord[]}>
  migrateCharacterVirtualAssets(): Promise<{jobs:JobRecord[]}>
  setCharacterArkAsset(versionId: string, payload: Payload): Promise<Item>
  removeCharacterArkAsset(versionId: string): Promise<Item>
  stylePresets(): Promise<Array<{key:string,name:string,preview_url:string,category:string,description:string,prompt:string,palette:string[]}>>
  styleLibrary(keyword?: string): Promise<LibraryItem[]>
  createLibraryStyle(payload: Payload): Promise<LibraryItem>
  updateLibraryStyle(styleId: string, payload: Payload): Promise<Item & {name:string}>
  deleteLibraryStyle(styleId: string): Promise<Deleted>
  createStyleVersion(styleId: string, payload: Payload): Promise<Item>
  bindProjectStyle(projectId: string, styleVersionId: string): Promise<ProjectRecord>
  bindCast(projectId: string, castId: string, characterVersionId: string): Promise<CastMemberRecord>
  generateCastCharacter(episodeId: string, castId: string, lookId?: string): Promise<JobRecord>
  updateStyle(styleId: string, payload: Partial<LibraryVersion>): Promise<LibraryVersion>
  generateStyle(styleId: string): Promise<JobRecord>
  lockStyle(styleId: string): Promise<Item>
  sceneLibrary(keyword?: string): Promise<LibraryItem[]>
  createLibraryScene(payload: Payload): Promise<LibraryItem>
  updateLibraryScene(sceneId: string, payload: Payload): Promise<Item & {name:string}>
  deleteLibraryScene(sceneId: string): Promise<Deleted>
  createSceneVersion(sceneId: string, payload: Payload): Promise<Item>
  updateSceneVersion(versionId: string, payload: Payload): Promise<Item>
  deleteSceneVersion(versionId: string): Promise<Deleted>
  generateScene(versionId: string, options?: Payload): Promise<JobRecord>
  lockScene(versionId: string): Promise<Item>
}

export interface SegmentsApi {
  previewProxy(url: string, signal?: AbortSignal): Promise<{url:string|null}>
  videoInfo(url: string): Promise<{
    width:number, height:number, fps:number|null, duration:number, size:number, format:string,
    codec?:string, videoKbps:number|null, transfer?:string, hasAudio:boolean, audio?:string, sampleRate:number|null
  }>
  uploadMedia(file: File, assetType: string, projectId?: string): Promise<MediaAssetRecord>
  updateSegment(segmentId: string, payload: Payload): Promise<SegmentRecord>
  addSegmentCharacter(segmentId: string, projectCharacterId: string): Promise<SegmentRecord>
  removeSegmentCharacter(segmentId: string, projectCharacterId: string): Promise<SegmentRecord>
  bindSegmentScene(segmentId: string, sceneVersionId: string, mediaId?: string): Promise<SegmentRecord>
  bindEpisodeSegmentScenes(episodeId: string, segmentIds: string[], sceneVersionId: string, mediaId?: string): Promise<import('./workbench').ShotChanges>
  createSegment(episodeId: string, afterSegmentId?: string, durationSeconds?: number): Promise<EpisodeView>
  deleteSegment(segmentId: string): Promise<EpisodeView>
  reorderSegments(episodeId: string, segmentIds: string[], expectedOrder: string[]): Promise<EpisodeView>
  updateSceneLayout(episodeId: string, payload: Payload): Promise<EpisodeView>
  mergeSegment(segmentId: string, direction: string): Promise<EpisodeView>
  aiWriteSegments(episodeId: string, payload: Payload): Promise<JobRecord>
}

export interface AgentApi {
  agentBudget(): Promise<Record<string,number>>
  agentChats(): Promise<Array<Item & {title:string,projectId?:string}>>
  submitAgentTask(payload: Payload): Promise<CreativeChatRecord>
  createAgentChat(context?: Payload): Promise<CreativeChatRecord>
  pollAgentChat(id: string, since?: string): Promise<{stamp:string,chat?:CreativeChatRecord}>
  agentChat(id: string): Promise<CreativeChatRecord>
  sendAgentMessage(id: string, payload: Payload): Promise<CreativeChatRecord>
  compactAgentChat(id: string): Promise<CreativeChatRecord>
  decideAgentAction(id: string, actionId: string, decision: string, retryToken?: string, referenceKey?: string, portraitIds?: string[]): Promise<CreativeChatRecord>
}

export interface GenerationHistoryOverview {
  range: 'today' | '7d' | '30d' | 'all'
  granularity: 'hour' | 'day' | 'month'
  summary: {
    total: number
    succeeded: number
    active: number
    failed: number
    success_rate: number | null
    total_duration_seconds: number
    avg_duration_seconds: number
    cost_micros: Record<string, number>
    priced_count: number
    missing_price_count: number
    quick_count: number
    segment_count: number
    today_count: number
    today_duration_seconds: number
  }
  trend: Array<{
    key: string
    label: string
    total: number
    succeeded: number
    failed: number
    active: number
    duration_seconds: number
  }>
  models: Array<{
    model_name: string
    cost_micros: Record<string, number>
    count: number
    succeeded: number
    failed: number
    duration_seconds: number
    share: number
  }>
  projects: Array<{
    id: string
    title: string
    source_type: string
    cost_micros: Record<string, number>
    count: number
    succeeded: number
    duration_seconds: number
    share: number
  }>
}

export interface AiUsageOverview {
  range: 'today' | '7d' | '30d' | 'all'
  granularity: 'hour' | 'day' | 'month'
  summary: {
    total_calls: number
    success_calls: number
    failed_calls: number
    input_tokens: number
    output_tokens: number
    cached_tokens: number
    total_tokens: number
    estimated_calls: number
    estimated_tokens: number
    today_calls: number
    today_tokens: number
    avg_tokens_per_call: number
    cost_cny: number
    today_cost_cny: number
    unpriced_calls: number
  }
  trend: Array<{
    key: string
    label: string
    calls: number
    tokens: number
    input_tokens: number
    output_tokens: number
    cost_cny: number
    models: Array<{
      model: string
      calls: number
      input_tokens: number
      output_tokens: number
      tokens: number
      cost_cny: number
    }>
  }>
  models: Array<{
    model: string
    calls: number
    input_tokens: number
    output_tokens: number
    cached_tokens: number
    total_tokens: number
    failed_calls: number
    estimated_calls: number
    cost_cny: number
    unpriced_calls: number
    share: number
    token_share: number
  }>
  stages: Array<{
    stage: string
    calls: number
    input_tokens: number
    output_tokens: number
    cached_tokens: number
    total_tokens: number
    failed_calls: number
    estimated_calls: number
    cost_cny: number
    unpriced_calls: number
    share: number
    token_share: number
  }>
  recent: Array<{
    id: number
    time: string
    stage: string
    kind: string
    model: string
    input_tokens: number
    output_tokens: number
    cached_tokens: number
    total_tokens: number
    source: string
    duration_ms: number
    ok: boolean
    error: string
    units: number
    unit: string
    cost_cny: number
    priced: boolean
  }>
  catalog: AiPricingCatalog
}

export interface AiPricingModel {
  id: string
  name: string
  input_cny: number | null
  cached_cny: number | null
  output_cny: number | null
  image_cny: number | null
  second_cny: number | null
  note: string
}

export interface AiPricingCatalog {
  updated_at: string
  usd_to_cny: number
  providers: Array<{
    id: string
    name: string
    currency: string
    models: AiPricingModel[]
  }>
}

export interface GenerationApi extends LegacyGeneration {
  generateStoryboards(episodeId: string): Promise<JobRecord>
  regenerateSegment(segmentId: string, chain?: boolean, payload?: Payload): Promise<JobRecord>
  approveFrame(segmentId: string): Promise<SegmentRecord>
  imageOptions(): Promise<ImageOptions>
  videoOptions(): Promise<VideoOptions>
  quickVideos(limit?: number): Promise<VideoTakeRecord[]>
  quickVideoConversation(options?: { limit?: number, cursor?: { created_at: string, id: string } }): Promise<Items<VideoTakeRecord> & {has_more:boolean,next_cursor:Payload|null}>
  quickVideoHistory(params?: Record<string, string>): Promise<VideoPage>
  generationHistory(params?: Record<string, string>): Promise<VideoPage>
  syncGenerationPrices(manual?: boolean): Promise<{ updated: number }>
  generationHistoryOverview(params?: Record<string, string>): Promise<GenerationHistoryOverview>
  aiUsageOverview(params?: Record<string, string>): Promise<AiUsageOverview>
  quickVideo(videoId: string): Promise<VideoTakeRecord>
  deleteQuickVideo(videoId: string): Promise<Deleted>
  generateQuickVideo(payload: Payload): Promise<VideoTakeRecord>
  generateVideo(segmentId: string, payload: Payload): Promise<VideoTakeRecord>
  previewVideoPrompt(segmentId: string, payload: Payload): Promise<PromptPreview & {references: Array<Payload & {role: string}>}>
  optimizeVideoPrompt(segmentId: string, payload: Payload): Promise<PromptPreview>
  generateCompshareH3Video(payload: H3Input): Promise<VideoTakeRecord>
  syncCompshareH3SegmentVideo(segmentId: string, task: VideoTakeRecord): Promise<VideoTakeRecord>
  selectContinuityFrame(segmentId: string, payload: Payload): Promise<MediaAssetRecord & {time_seconds:number,source_video_id:string,source_segment_index:number}>
  continuityVideos(segmentId: string, options?: { projectId?: string, keyword?: string }): Promise<VideoTakeRecord[]>
  referenceVideos(segmentId: string, options?: { projectId?: string, keyword?: string }): Promise<Array<NonNullable<import('./studio').VideoPicker['selectedSource']>>>
  selectReferenceVideoClip(segmentId: string, payload: Payload): Promise<MediaAssetRecord>
  updateSegmentVideoSettings(segmentId: string, payload: Payload): Promise<SegmentRecord>
  importSegmentVideo(segmentId: string, payload: {outputUrl: string, durationSeconds: number}): Promise<VideoTakeRecord>
  segmentVideoHistory(segmentId: string): Promise<VideoTakeRecord[]>
  saveVideoNote(segmentId: string, videoId: string, note: string): Promise<{note:string}>
  selectSegmentVideo(segmentId: string, videoId: string): Promise<VideoTakeRecord>
  interpolateSegmentVideo(segmentId: string, videoId: string, fps: number, historyOnly?: boolean): Promise<JobRecord>
  interpolateEpisodeVideos(episodeId: string, targets: TakeTarget[], fps: number): Promise<JobRecord>
  submitVideoUpscale(episodeId: string, payload: Payload): Promise<JobRecord>
  editSegmentVideo(segmentId: string, videoId: string, payload: Payload): Promise<JobRecord>
  video(videoId: string): Promise<VideoTakeRecord>
  job(jobId: string): Promise<JobRecord>
}

export interface FilmApi extends Pick<LegacyEditing,'exportManifest'> {
  exportStoryboardPreview(episodeId: string, settings: Payload): Promise<JobRecord>
  addFilmSubtitles(episodeId: string, exportId: string): Promise<JobRecord>
  episodeCovers(episodeId: string): Promise<Items>
  generateEpisodeCover(episodeId: string, payload: Payload): Promise<JobRecord>
}

export interface StoryApi extends StudioApi, SettingsApi, StageApi, WorkbenchApi, SoundApi, EditingApi,
  ProjectCastApi, MediaApi, AccountApi, ProjectsApi, LibraryApi, SegmentsApi, AgentApi, GenerationApi, FilmApi {}
