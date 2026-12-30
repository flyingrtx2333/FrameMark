import type { Store } from '../store.cjs'
import type { Domain } from '../domain.cjs'
import type { TakeTarget, JobRecord, MediaAssetRecord, EpisodeView, SegmentRecord, VideoTakeRecord, CreativeChatRecord } from '../../shared/types/domain'

type Fields = Record<string, unknown>
type Media = MediaAssetRecord & { name: string }
type VideoLocal = ReturnType<typeof import('./video-local.cjs').createVideoLocalService>
type Assets = ReturnType<typeof import('./asset-production.cjs').createAssetProduction>
type Direction = ReturnType<typeof import('./creative-direction.cjs').createCreativeDirection>
type FilmPost = ReturnType<typeof import('./film-post-jobs.cjs').createFilmPostJobs>
type VideoCloud = ReturnType<typeof import('./video-cloud.cjs').createVideoCloudService>
type VideoOrchestrator = ReturnType<typeof import('./video-orchestrator.cjs').createVideoOrchestrator>
type Comic = ReturnType<typeof import('./comic-pipeline.cjs').createComicPipeline>

// Concrete entry points shared by the HTTP routes and application services.
// The composition root passes a subset to each factory.
interface Server {
  UNHANDLED: symbol
  store: InstanceType<typeof Store>
  domain: InstanceType<typeof Domain>
  directory: string
  ffmpeg: string
  types: Record<string, string>
  filmAudioTypes: Record<string, string>
  styleFamilies: Map<string, string>
  vault: { load(): Promise<Record<string, string>>, save(keys: Record<string, string>): Promise<void> }
  settings(): Record<string, string>
  isClosing(): boolean
  failure(message: string, status?: number): Error & { status: number }
  job(episodeId: string | null, type: string, action: (job: JobRecord, update: (fields: Partial<JobRecord>) => void, signal:AbortSignal) => unknown, payload?: Fields): JobRecord
  rulesFor(stage: string, prompt: string, segment?: Fields): { instruction: string }[]
  saveMedia(bytes: Uint8Array, extension: string, type: string, metadata?: Fields): Promise<Media>
  upload(data: Fields): Promise<Media & { asset_id: string, filename: string }>
  ai: ReturnType<typeof import('../ai.cjs').aiClient>
  frameLibrary: ReturnType<typeof import('../frame-library.cjs').createFrameLibrary>
  scheduler: ReturnType<typeof import('../media-scheduler.cjs').mediaScheduler>
  storage: ReturnType<typeof import('../storage.cjs').storageCenter>
  proxies: ReturnType<typeof import('../film-proxy.cjs').previewProxies>
  h3: ReturnType<typeof import('../local-h3.cjs').createLocalH3>
  cloudH3: ReturnType<typeof import('../cloud-h3.cjs').createCloudH3>
  minimaxContextIr: ReturnType<typeof import('../minimax-context-ir.cjs').createMinimaxContextIr>
  filmProduction: ReturnType<typeof import('../agent-film-production.cjs').createFilmProduction>
  mediaController: AbortController
  pendingThumbnails: Map<string, Promise<string>>
  getVideoHelpers(): VideoLocal
  getAssetProduction(): Assets
  getExportComicWhenReady(): Comic['exportComicWhenReady']
  getAgent(): Pick<ReturnType<typeof import('../creative-agent.cjs').creativeAgent>, 'trackUpscale'>
  scheduledExport(options: Fields): ReturnType<typeof import('../film.cjs').exportFilm>
  comicOptions(): { vision: boolean, edit: boolean }
  cloudPollMs: number
  sameProvider(a: string, b: string): boolean
  updateEntity(kind: string, id: string, data: Fields, parent?: string): Fields
  getProfile(): Fields
  textConnection(data: Fields): Promise<{baseUrl: string, apiKey: string, textModel: string, textReasoningEffort: string}>
  validateTextReasoningEffort(value: string): string
  providerKeys: Record<string, string>
  checkUpdate(): Promise<unknown>
  performanceSnapshot(): unknown
  fetchPublic: typeof fetch
  onVideoCompleted?(video: { id: string, projectTitle: string, episodeId: string, segmentId: string, shotNumber: string }): void
}

type Services = Server & Direction & Assets & FilmPost & VideoLocal & VideoCloud & VideoOrchestrator & Comic

interface ProjectContext {
  step?: string
  episode: EpisodeView
  shot: SegmentRecord
  selectedCharacters: Array<{castId: string, lookId: string | null, name: string}>
  labels: Map<string, string>
  castByName?: Map<string, import('../../shared/types/domain').CastMemberRecord>
  byNumber: Map<string, SegmentRecord>
  draft: string
  unsavedScript?: boolean
  continuations?: Map<string, string>
  research?: ReturnType<typeof import('../agent-project-research.cjs').projectResearch>
  sceneTitles?: Map<string, Array<{text:string, start:number, end:number}>>
  subtitleTrack?: Awaited<ReturnType<FilmPost['readFilmSubtitles']>>
  summary: Fields & { currentShot?: { number: string } }
}

interface AgentBoundary {
  kind: string
  runningTurns: Set<string>
  executing: Set<string>
  readableImage(media: { url: string }): boolean
  imageAsset: Direction['shotReferenceImage']
  imageInput: Direction['shotImageInput']
  invoke(path: '/api/story/comic-projects', data: Fields): Promise<EpisodeView>
  invoke(path: `/api/story/projects/${string}/cast`, data: Fields): Promise<import('../../shared/types/domain').CastMemberRecord>
  invoke(path: string, data: Fields, options?: Fields): Promise<Media>
  projectStyle: Direction['projectVisualStyle']
  saveCover(bytes: Uint8Array, ratio: string): Promise<Media>
  savePhotoReference(input: Fields, source: unknown): Promise<Media>
  sampleImageVideo(video: VideoTakeRecord): Promise<Media>
  chatProject(chat: CreativeChatRecord): { projectId: string, episodeId: string }
  chatSummary(chat: ChatHistory, projects?: Map<string, unknown>): Fields
  projectContext(data: Fields): ProjectContext
  conversationImages(messages: Fields[], attachments: Fields[]): Array<{ id: string, url: string, label: string }>
}

type SourceResolver = ReturnType<typeof import('../creative-agent/source-resolver.cjs').createSourceResolver>
type Presentation = ReturnType<typeof import('../creative-agent/presentation.cjs').createPresentation>
type Executor = ReturnType<typeof import('../creative-agent/executor.cjs').createExecutor>
type Agent = Services & AgentBoundary & SourceResolver & Presentation & Executor
  & ReturnType<typeof import('../creative-agent/action-builder.cjs').createActionBuilder>
  & ReturnType<typeof import('../creative-agent/decision-handler.cjs').createDecisionHandler>

export type AssetProductionDeps = Pick<Server & Direction,
  'store' | 'domain' | 'ffmpeg' | 'types' | 'settings' | 'isClosing' | 'ai' | 'saveMedia' | 'frameLibrary' |
  'fetchPublic' | 'job' | 'projectVisualStyle' | 'shotReferenceImage' | 'shotImageInput' | 'getVideoHelpers' |
  'failure'>

export type ComicPipelineDeps = Pick<Server & VideoLocal,
  'store' | 'domain' | 'directory' | 'ffmpeg' | 'failure' | 'settings' | 'isClosing' | 'ai' | 'comicOptions' |
  'h3Asset' | 'saveMedia' | 'job' | 'generateLocalVideo' | 'videoPending' | 'scheduledExport'>

export type CreativeDirectionDeps = Pick<Server,
  'store' | 'domain' | 'directory' | 'ffmpeg' | 'settings' | 'isClosing' | 'ai' | 'saveMedia' | 'rulesFor' |
  'scheduledExport' | 'getVideoHelpers' | 'getAssetProduction' | 'failure'>

export type FilmPostJobsDeps = Pick<Server & VideoLocal & Direction,
  'store' | 'domain' | 'directory' | 'ffmpeg' | 'failure' | 'settings' | 'isClosing' | 'mediaController' |
  'saveMedia' | 'saveVideoTail' | 'nextVideoVersion' | 'h3Asset' | 'job' | 'writeDirection' | 'reviewCandidate'
  | 'getAgent'>

export type VideoCloudServiceDeps = Pick<Server & Direction & Assets & VideoLocal,
  'store' | 'domain' | 'directory' | 'ffmpeg' | 'vault' | 'settings' | 'isClosing' | 'cloudH3' | 'cloudPollMs' |
  'ai' | 'saveMedia' | 'saveVideoTail' | 'preferredVgenvTier' | 'videoPending' | 'nextVideoVersion' |
  'completeGeneratedVideo' | 'shotImageReferences' | 'shotImageLabels' | 'shotReferenceImage' |
  'videoIdentityUrl' | 'identityMetadata' | 'appendProjectStyle' | 'getExportComicWhenReady' | 'failure'>

export type VideoLocalServiceDeps = Pick<Server & Direction & Assets,
  'store' | 'domain' | 'directory' | 'ffmpeg' | 'settings' | 'isClosing' | 'scheduler' | 'pendingThumbnails' |
  'h3' | 'saveMedia' | 'onVideoCompleted' | 'shotImageReferences' | 'shotImageLabels' | 'shotReferenceImage' |
  'videoIdentityUrl' | 'identityMetadata' | 'appendProjectStyle' | 'inspectShotAppearance' | 'writeDirection' |
  'getExportComicWhenReady' | 'failure'> & {
    getAgent(): { decide(chatId: string, actionId: string, decision: string, token: string): Promise<unknown> }
  }

export type VideoOrchestratorDeps = Pick<Server & Direction & Assets & VideoLocal & VideoCloud,
  'store' | 'domain' | 'directory' | 'ffmpeg' | 'vault' | 'settings' | 'sameProvider' | 'ai' |
  'minimaxContextIr' | 'rulesFor' | 'saveMedia' | 'job' | 'h3Asset' | 'videoPending' | 'nextVideoVersion' |
  'completeGeneratedVideo' | 'localVideoConfig' | 'localVideoInput' | 'generateLocalVideo' | 'cloudVideoInput' |
  'generateCloudVideo' | 'shotImageReferences' | 'shotReferenceImage' | 'projectVisualStyle' | 'videoStyle' |
  'castDirection' | 'appendProjectStyle' | 'withProjectWritingInstruction' | 'writeDirection' | 'takeFrames' |
  'filmPortraits' | 'failure'>

export type EpisodesRoutesDeps = Pick<Services,
  'UNHANDLED' | 'store' | 'domain' | 'directory' | 'ffmpeg' | 'filmAudioTypes' | 'settings' | 'isClosing' | 'ai'
  | 'job' | 'upload' | 'saveMedia' | 'h3Asset' | 'rulesFor' | 'videoModels' | 'projectVisualStyle' |
  'withProjectWritingInstruction' | 'writeDirection' | 'directShotPrompt' | 'queueCastPortrait' |
  'sceneVersionForImage' | 'bindSceneReference' | 'produceSceneImage' | 'selectedCastImage' |
  'generateCharacterSheet' | 'bindWorkbenchImage' | 'nextVideoVersion' | 'submitShotRife' | 'submitVideoUpscale' |
  'startComicAnalysis' | 'requireFilmExport' | 'filmSubtitleSource' | 'hasSavedFilmSubtitles' | 'filmExportJobs'
  | 'completedFilmExport' | 'scheduledExport' | 'rifeRemote' | 'failure'>

export type SoundLibraryDeps = Pick<Server,
  'store' | 'domain' | 'directory' | 'ffmpeg' | 'upload' | 'failure' | 'filmAudioTypes'>

export type LibraryRoutesDeps = Pick<Services,
  'UNHANDLED' | 'store' | 'domain' | 'directory' | 'ffmpeg' | 'filmAudioTypes' | 'styleFamilies' |
  'selectedCastImage' | 'updateEntity' | 'job' | 'projectVisualStyle' | 'generateCharacterSheet' |
  'characterSourceImage' | 'produceSceneImage' | 'ai' | 'upload' | 'h3Asset' | 'proxies' | 'frameLibrary' | 'storage' |
  'isClosing' | 'failure'>

export type ProjectsAndQuickRoutesDeps = Pick<Services,
  'UNHANDLED' | 'store' | 'domain' | 'settings' | 'ai' | 'cloudH3' | 'vault' | 'createComicProject' | 'cancelVgenvVideo' |
  'updateEntity' | 'selectedCastImage' | 'saveCastImage' | 'projectVisualStyle' | 'generateVideo' |
  'videoPending' | 'failure'>

export type SegmentsRoutesDeps = { videoLocal: Pick<VideoLocal, 'h3Asset' | 'nextVideoVersion' | 'reviewCompletedCut'> } & Pick<Services,
  'UNHANDLED' | 'store' | 'domain' | 'directory' | 'ffmpeg' | 'types' | 'ai' | 'saveMedia' | 'saveVideoTail' |
  'bindSceneReference' | 'sceneVersionForImage' | 'shotImageReferences' | 'submitShotPost'
  | 'submitShotRife' | 'videoUpscaleInput' | 'renderVideoUpscale' | 'generateVideo' | 'prepareVideoPrompt' |
  'shotSourcePrompt' | 'shotReferenceImage' | 'shotImageInput' | 'shotCreativeContext' | 'characterSourceImage'
  | 'appendProjectStyle' | 'bindGeneratedFrame' | 'rulesFor' | 'job' | 'failure'>

export type VoiceRoutesDeps = Pick<Server, 'vault'|'store'|'domain'|'directory'|'settings'|'failure'|'job'|'mediaController'|'saveMedia'|'ffmpeg'>
export type SettingsRoutesDeps = Pick<Services,
  'UNHANDLED' | 'store' | 'domain' | 'directory' | 'vault' | 'settings' | 'getProfile' | 'textConnection' |
  'validateTextReasoningEffort' | 'providerKeys' | 'localVideoConfig' | 'preferredVgenvTier' |
  'videoModels' | 'comicOptions' | 'h3' | 'cloudH3' | 'cloudKey' | 'ai' | 'storage' | 'scheduler' |
  'frameLibrary' | 'checkUpdate' | 'performanceSnapshot' | 'failure'>

export type ActionBuilderDeps = Pick<Services & Presentation & SourceResolver,
  'store' | 'domain' | 'videoModels' | 'failure' | 'shotReferenceLabel' | 'resolveShot' |
  'resolveShotImageSource' | 'requireSubtitleTrack' | 'submittedScript' | 'storyboardDraftError' |
  'validateStoryboardPrompt' | 'promptDuration'>

export type ActionEnricherDeps = Pick<Agent,
  'store' | 'ai' | 'failure' | 'savePhotoReference' | 'directShotPrompt' | 'directInsertedShots' |
  'sampleImageVideo' | 'fetchPublic'>

export type DecisionHandlerDeps = Pick<Services & AgentBoundary & Presentation & Executor,
  'kind' | 'store' | 'domain' | 'failure' | 'executing' | 'visibleAction' | 'visibleChat' | 'filmProduction' |
  'bindGeneratedFrame' | 'queueCastPortrait' | 'execute' | 'revertAction' | 'invoke'>

export type ExecutorDeps = { scheduledExport: Server['scheduledExport'], generateVideo: VideoOrchestrator['generateAgentVideo'] } & Pick<Services & AgentBoundary,
  'store' | 'domain' | 'ai' | 'invoke' | 'job' | 'failure' | 'imageAsset' | 'imageInput' | 'saveCover' |
  'projectStyle' | 'videoModels' | 'filmProduction' | 'inspectShotAppearance' |
  'editFilmSubtitles' | 'readFilmSubtitles' | 'directory' | 'ffmpeg'>

export type PresentationDeps = Pick<Server & AgentBoundary,
  'store' | 'domain' | 'executing' | 'chatSummary'>

export type SourceResolverDeps = Pick<Server & AgentBoundary,
  'store' | 'imageAsset' | 'readableImage' | 'failure'>

export type TurnPlannerDeps = Pick<Agent,
  'directory' | 'ffmpeg' | 'kind' | 'store' | 'domain' | 'ai' | 'failure' | 'runningTurns' | 'imageAsset' | 'savePhotoReference' |
  'directShotPrompt' | 'directInsertedShots' | 'sampleImageVideo' | 'videoModels' | 'readFilmSubtitles' |
  'fetchPublic' | 'readableImage' | 'chatProject' | 'projectContext' | 'conversationImages' | 'summaryContext' |
  'shotImageReply' | 'sceneImageReply' | 'visibleAction' | 'visibleChat' | 'historyFor' | 'resolveMessageImages'
  | 'listSubtitles' | 'storyboardDraftError' | 'actionFor' | 'decide'>

type ImageRef = { url: string, label?: string }
type Turn = {
  context: ProjectContext
  options?: ReturnType<VideoLocal['videoModels']>
  autoConfirm: boolean
  history: unknown[]
  attachments: Array<ImageRef & { id: string }>
  visualImages: Array<ImageRef & { id: string }>
  text: string
}
export type PromptInput = Turn & {
  deferred?: string[][]
  durations: number[]
  actionLimit: number
  memory: { text: string }
  rawAttachmentIds: string[]
}
export type EnrichmentInput = Turn & {
  actions: import('../../shared/types/domain').CreativeAction[]
  reply: string
  data: { context?: { episodeId?: string, reviewShot?: boolean, shotSettings?: Record<string, string>, scriptDraft?: string } }
}
export type InsertDirection = {
  episode: EpisodeView, anchorId: string, before: boolean, drafts: Array<{text: string, duration: number, speakers?: string[]}>,
  instruction: string, supplied: ImageRef[]
}
export type ShotDirection = {
  episode: EpisodeView, shot: SegmentRecord, source: string, script?: string, instruction: string,
  proposal?: string, supplied?: ImageRef[], format?: string, preserveDialogue?: boolean,
  target?: Fields & { shotImageReferenceIds?: string[] }, continuityShotId?: string | false, requireTake?: boolean, matchTail?: boolean, matchEnvironment?: boolean,
  sceneLook?: string, reviewFrame?: { sample: number, seconds?: number, content?: string },
  allowReferenceChoice?: boolean, chooseLooks?: boolean, signal?: AbortSignal
}
export type SceneImage = {
  projectId: string, name: string, description?: string, instruction: string, aspectRatio: string,
  timeOfDay?: string, referenceVersionId?: string, referenceMediaId?: string, reuse?: boolean, searchPublic?: boolean
}
export type ShotTake = {
  segment: SegmentRecord, source: VideoTakeRecord, output: string, duration: number,
  edit: Fields, adopt?: boolean, review?: boolean
}
export type { TakeTarget } from '../../shared/types/domain'
export type RifeRequest = { targets: TakeTarget[], fps: number }
export type UpscaleInput = { source: VideoTakeRecord, file: string }
export type UpscaleRequest = { targets: TakeTarget[], targetHeight: number, adopt?: boolean, chatId?: string }
export type SubtitleEdit = { episodeId: string, exportId: string, subtitleUrl: string, edits: Fields[] }

export type { ProjectContext, Fields, Turn }
export type { JobRecord as Job, MediaAssetRecord as MediaAsset, EpisodeView as Episode,
  SegmentRecord as Shot, VideoTakeRecord as Video, CreativeChatRecord as Chat,
  CreativeAction as Action, CreativeChatMessage as Message, StoreDocument as Doc,
  DocumentInput as Input, CastMemberRecord as Cast, ProjectRecord as Project,
  CharacterLookRecord as Look, ShotImageRef } from '../../shared/types/domain'
export type CreativeAgentDeps = ExecutorDeps & Pick<Services & AgentBoundary,
  'savePhotoReference' | 'directShotPrompt' | 'directInsertedShots' | 'sampleImageVideo' |
  'bindGeneratedFrame' | 'queueCastPortrait' | 'fetchPublic' | 'readableImage'>
export type Progress = (patch: Partial<JobRecord>) => void
export type Workspace = {
  episodeId?: string, projectId?: string, segmentId?: string, sourcePrompt?: string, scriptDraft?: string,
  selectedCharacters?: ProjectContext['selectedCharacters'], stage3d?: Fields | boolean, step?:string
}

export type { StoryboardInput, OrderInput, SceneRevision, ProductionShot, CastInput, ShotDraft } from '../../shared/types/domain'
export type ChatHistory = Partial<CreativeChatRecord> & Pick<CreativeChatRecord, 'messages'>
export type VisibleAction = import('../../shared/types/domain').CreativeAction & {
  asset?: { id: string, url: string, mediaType: string }, portraits?: Array<{status: string}>
}
export type AgentPlan = import('../../shared/types/domain').DocumentInput & {
  tool?: string, mergeBefore?: string[], splitBefore?: string[], actions?: AgentPlan[]
}
export type VideoInput = import('../../shared/types/domain').DocumentInput & {
  previousFrameAssetIds?: string[], referenceAssetIds?: string[], referenceQuickVideoIds?: string[], shotImageReferenceIds?: string[]
}
export type Portrait = {id: string, name: string, versionId?: string, instruction?: string}
export type SubtitleCue = {number: number, startSeconds: number, endSeconds: number, text: string}


export type ComicCheckpoint = {
  panels: Array<import('../../shared/types/domain').DocumentInput & {
    id: string, cast: string[], dialogue: Array<{speaker: string, text: string}>
  }>
  characters: Array<import('../../shared/types/domain').DocumentInput & {id: string, name: string}>
  summaries: string[]
  referenceAssets?: Record<string, Record<string, {url: string, segment_id: string}>>
}
export type TemplateSlot = {assetId: string, label: string, replaceable?: boolean}


export type AgentSource = {
  kind: string, purpose?: string, shot?: string, imageId?: string, imageNumber?: number, name?: string, index?: number
}
export type SceneSource = {shotId: string, videoId: string, start?: number, end?: number}
export type CloudModel = {model_name: string, provider_key: string}
export type { SubtitleSource } from '../../shared/types/domain'
export type ShotLayout = Pick<EpisodeView, 'title' | 'segments'> & { labels: Map<string, string> }
export type LocalVideoRequest = {
  referenceImageUrls: string[], referenceVideoUrl?: string, aspectRatio: string, durationSeconds: number, useOriginalPrompt?: boolean
}
