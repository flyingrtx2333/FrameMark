import type { Ref, UnwrapNestedRefs } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { ProjectRecord, EpisodeView, SegmentRecord as Shot, CastMemberRecord as Cast,
  VideoTakeRecord as Video, JobRecord as Job, ShotImageRef } from './domain'

// Extensible server payloads are narrowed at the fields the editor consumes.
type Payload = Record<string, unknown>
type Player = { playing: boolean, pause(): void, play(): Promise<void>, seek(seconds: number): void }
type Model = { model_name: string, provider_key: string, default_resolution: string, supports_audio: boolean, aspect_ratios: string[], resolutions: string[] }
type Settings = Payload & {
  shotImageReferenceIds?: string[], previousFrames?: Frame[], firstFrameKey?: string, lastFrameKey?: string,
  modelName: string, continuityMode: string, firstFrameUrl: string, lastFrameUrl: string,
  videoReferenceUrl?: string, videoReferenceDuration?: number,
  useVideoReference: boolean, usePreviousTail: boolean, durationSeconds: number
}
type Cut = { left: Clip, right: Clip, time: number, half: number, effect?: { fromClipId: string, toClipId: string, type: string, duration: number } }
type Clip = Payload & { label?: string, speed?: number, trimStart?: number, end?: number, limit?: number, source?: { url: string, name?: string }, id: string, segmentId?: string, segment?: Shot, index: number, start: number, duration: number }
type History = { segment: Shot, mode: string, items: Video[], preview: Video | null, upscaleStatus?: Payload }
type Edit = {
  videoId: string, duration: number, playhead: number, startSeconds: number, endSeconds: number,
  mode: string, previewing: boolean, saving: boolean, progress: number, message: string, error: string
}
type SavedFrame = Payload & { media_asset_id: string, url: string, source_video_id?: string, source_key?: string }
type Frame = Payload & { id: string, url: string, sourceVideoId?: string, timeSeconds?: number }
type VideoPicker = Payload & {
  segment: Shot, projectId: string, keyword: string, sourceRequestId: number, localObjectUrl: string,
  durationSeconds: number, timeSeconds: number, startSeconds: number, endSeconds: number,
  selectedSource: { id: string, duration_seconds: number, label?: string, url: string, source_type: string, file?: File, is_default_previous?: boolean } | null
}
type Picker = Payload & {
  segment: Shot, previous?: Shot, selectedVideo: Video, videos: Video[], sourceRequestId: number,
  durationSeconds: number, timeSeconds: number, projectId: string, keyword: string
}
type Workbench = UnwrapNestedRefs<ReturnType<typeof import('../../src/composables/useWorkbench.js').useWorkbench>> & { batchAssetKind: string, data: { film?: FilmDraft, scenes?: Record<string, Payload> } }
type Studio = {
  route: RouteLocationNormalizedLoaded
  wb: Workbench
  project: Ref<ProjectRecord>
  episode: Ref<EpisodeView>
  segments: Ref<Shot[]>
  currentShot: Ref<Shot>
  segmentSettings: Ref<Record<string, Settings>>
  segmentDrafts: Ref<Record<string, {videoPrompt: string}>>
  frameSettings: Ref<Record<string, Payload>>
  completedVideoSegments: Ref<Shot[]>
  currentStyle: Ref<Payload>
  styleVersions: Ref<Payload[]>
  filteredCast: Ref<Cast[]>
  filteredSceneGroups: Ref<Array<Payload & { sceneKey: string }>>
  videoOptions: Ref<{ models: Model[], default_model: string, default_resolution: string }>
  videoHistory: Ref<History | null>
  videoEdit: Ref<Edit | null>
  continuityFramePicker: Ref<Picker | null>
  videoHistoryPlayer: Ref<HTMLVideoElement>
  videoReferencePlayer: Ref<HTMLVideoElement>
  continuityFrameVideo: Ref<HTMLVideoElement>
  videoHistoryList: Ref<HTMLElement>
  videoEditTrack: Ref<HTMLElement>
  videoReferenceDialog: Ref<HTMLElement>
  videoReferenceFileInput: Ref<HTMLInputElement>
  customReferenceFileInput: Ref<HTMLInputElement>
  selectedShotImage: Ref<ShotImageRef>
  shotStrip: Ref<HTMLElement>
  shotPromptEditor: Ref<Array<{ focus(): void, revealText(offset: number): void }>>
  agentPanel: Ref<{ shortcutBusy: boolean, workspaceChatId(): string }>
  filmPlayer: Ref<Player>
  filmTrack: Ref<{
    selectVideo(clip: Clip): Promise<void>, readSubtitles(): Promise<Array<Payload & { id: string }>>, clearSelection(): void,
    activeCaptions: Payload[], selectAdjacent(step: number): void, scrollContainer: HTMLElement
  }>
  filmSound: Ref<HTMLAudioElement>
  filmDimensions: Map<string, {width: number, height: number}>
  filmPlayback: Ref<{ playing: boolean, muted: boolean }>
  inlineFilmClips: Ref<Clip[]>
  baseFilmClips: Ref<Clip[]>
  visibleFilmClips: Ref<Clip[]>
  currentFilmClip: Ref<Clip>
  filmTimeline: Ref<{ clips: Clip[], duration: number }>
  filmCuts: Ref<Cut[]>
  filmSources: Ref<Map<string, Payload>>
  bypassedFilmShots: Ref<Set<string>>
  missingFilmClipIds: Ref<Set<string>>
  failedShotPosters: Ref<Set<string>>
  quickFilmCut: Ref<Cut>
  segmentTimeline: Ref<Record<string, { durationSeconds: number }>>
  activeJob: Ref<Job>
  rifeTask: Ref<Job>
  latestExport: Ref<Job>
  savedExport: Ref<Job>
  pollingVideoIds: Ref<string[]>
  persistingCompshareVideoIds: Ref<string[]>
  storyboardTextItems: Ref<string[]>
  coverDesignerVideo: Ref<HTMLVideoElement>

  previousSegment(segment: Shot): Shot | undefined
  segmentMissingReferenceCharacters(segment: Shot): Cast[]
  modelForSegment(id: string): Model
  supportedVideoDurations(model: Model): number[]
  supportsFrameInputs(settings: Settings): boolean
  supportsVideoReference(settings: Settings): boolean
  usesCloudVideo(settings: Settings): boolean
  usesCompshareH3Direct(settings: Settings): boolean
  shotVideoProcessing(segment: Shot): boolean
  segmentDraftChanged(segment: Shot): boolean
  hasSelectedPreviousFrame(segment: Shot): boolean
  videoReferenceCount(segment: Shot, settings?: Settings): number
  previousTailReady(video: Video): boolean
  h3ProviderSucceeded(video: Video): boolean
  characterReferenceReady(character: Cast): boolean
  promptPreviousFrameReferences(segment: Shot, settings?: Settings): Frame[]
  promptFrameInput(segment: Shot, key: string, url: string, role: string): Payload
  directReferenceImageUrls(segment: Shot, settings: Settings): string[]
  directReferenceAssets(segment: Shot, settings: Settings): Payload[]
  storyboardPromptText(segment: Shot): string
  shotImages(segment: Shot): ShotImageRef[]
  videoRequestSettings(segment: Shot, settings: Settings): Payload
  videoUsesPreviousTail(video: Video): boolean
  videoHasPlayableOutput(video: Video): boolean
  videoContinuityMode(video: Video): string
  videoContinuityReferences(video: Video): SavedFrame[]
  videoCustomReference(video: Video): SavedFrame
  videoMotionReference(video: Video): SavedFrame
  videoFrameInputs(video: Video): SavedFrame[]
  videoUsesCurrentFrame(video: Video): boolean
  videoUsesSceneReference(video: Video): boolean
  syncLegacyPreviousFrameFields(settings: Settings): void
  openVideoConfirmation(segment: Shot, remaining?: Shot[]): Promise<void>
  refreshCreatorProfile(): Promise<void>
  refreshProjectVideoStats(): Promise<void>
  pollExportJob(job: Job): Promise<void>
  load(opts?: {showLoading?: boolean}): Promise<void>
  refreshEpisodeInPlace(): Promise<void>
  applyEpisodePayloadInPlace(episode: EpisodeView): void
  refreshRifeHistory(task: Job): Promise<void>
  closeVideoHistory(): void
  closeContinuityFramePicker(): void
  startRife(targets: Payload[], fps: number): Promise<void>
  shotImageKey(image: ShotImageRef): string
  shotImageTarget(segment: Shot, kind?: string): { projectId: string, episodeId: string, segmentId: string, kind: string, expectedUrl: string }
  saveWorkbenchShotFrame(target: Payload, mediaId: string, remove?: boolean, url?: string): Promise<unknown>
  setShotImageReference(segment: Shot, enabled: boolean, number?: number, insert?: PasteImages['insert']): Promise<void>
  openVideoReferencePicker(segment: Shot, draggedVideo?: Payload): Promise<void>
  washWorkbenchShotImage(segment: Shot, image: ShotImageRef, skipConfirm?: boolean): Promise<unknown>
  drawVideoFrame(canvas: HTMLCanvasElement, media: HTMLVideoElement): void
  dropCustomReferenceOnShot(segment: Shot, event: DragEvent): void
  analyzeScript(): Promise<void>
  run(action: () => Promise<unknown>): Promise<void>
  onModelChange(segmentId: string): void
  generateCharacterImages(casts: Cast[]): void
  needsVideoPromptSave(targets: Shot[], resume: () => void): boolean
  openWorkbenchStep(step: string): void
  scrollToSegment(segment: Shot): void
  scrollToRequestedShot(segmentId: string): void
  timelinePreview(segment: Shot): string
  filmClipTitle(clip: Clip): string
  missingFilmSource(clip: Clip): boolean
  seekFilmPreview(value: number, play?: boolean, continuous?: boolean): Promise<void>
  quickFilmDraft(metadataOnly?: boolean): FilmDraft
  saveQuickFilm(change: (draft: FilmDraft) => void, options?: {metadataOnly?: boolean, backupLabel?: string}): Promise<boolean>
  activeStep: Ref<string>
  addingFilmstripFrame: Ref<string>
  aiWritingScope: Ref<string>
  assetTab: Ref<string>
  batchUpscaling: Ref<Payload | null>
  canAddFilmSubtitles: Ref<boolean>
  canSortFilmstrip: Ref<boolean>
  completedExport: Ref<Payload | null>
  completedExportMatchesCurrentVideos: Ref<boolean>
  completedVideos: Ref<number>
  coverDesigner: Ref<Payload & {timeSeconds: number, title: string} | null>
  creatingAllCharacterAssets: Ref<boolean>
  customReferenceDragSegmentId: Ref<string>
  customReferenceUploader: Ref<Payload & {segment: Shot, file?: File} | null>
  draggingShotImage: Ref<boolean>
  error: Ref<string>
  exportConfirmation: Ref<Payload & {position: number, output?: FilmOutput, film: Payload & {revision?: string | number}} | null>
  exportRunning: Ref<boolean>
  exportableStoryboardText: Ref<string>
  filmExportTime: Ref<number>
  filmInsert: Ref<Payload | null>
  filmLibraryError: Ref<string>
  filmLibraryLoading: Ref<boolean>
  filmPlayhead: Ref<number>
  filmPlayheadOffset: Ref<number>
  filmScrubTime: Ref<number>
  filmScrubbing: Ref<boolean>
  filmSeekRevision: Ref<number>
  filmSelectedClipId: Ref<string>
  filmShotVideoId: Ref<string>
  filmSourceTime: Ref<number>
  filmTrim: Ref<Payload & {sourceTime: number, range: {start: number, end: number}} | null>
  filmstripDrag: Ref<{id: string, order: string[], reference?: Payload & { video?: Video, url?: string, sourceLabel?: string }} | null>
  filmstripDropIndex: Ref<number>
  imagePreview: Ref<Payload | null>
  inlineFilmEnabled: Ref<boolean>
  jobRunning: Ref<boolean>
  latestCoverPoster: Ref<Payload & {title: string} | null>
  notice: Ref<string>
  pastingPromptImages: Ref<string>
  pollingCoverJobId: Ref<string>
  pollingExportJobId: Ref<string>
  previewExport: Ref<{ output_url: string }>
  productionPreview: Ref<Payload | null>
  productionPreviewRequestId: Ref<number>
  quickFilmBackup: Ref<string>
  quickFilmCutId: Ref<string>
  quickFilmError: Ref<string>
  quickFilmLook: Ref<string | false>
  quickFilmSaving: Ref<boolean>
  quickFilmSpeed: Ref<boolean>
  rifeBusy: Ref<boolean>
  rifeComparison: Ref<FilmOutput | null>
  savingCombatId: Ref<string>
  savingFilmstripOrder: Ref<boolean>
  savingSegmentDurationId: Ref<string>
  savingSegmentId: Ref<string>
  savingShotImageReference: Ref<string>
  savingVideoModelId: Ref<string>
  sceneFilter: Ref<string>
  segmentDuration: Ref<number>
  selectedShotId: Ref<string>
  selectedShotImageNumber: Ref<number>
  selectingVideoId: Ref<string>
  shotImageBusy: Ref<boolean>
  shotImageTab: Ref<string>
  startingRife: Ref<boolean>
  subtitleBurnError: Ref<string>
  subtitleBurning: Ref<boolean>
  targetDuration: Ref<number>
  videoConfirmation: Ref<VideoConfirmation | null>
  videoEditActiveHandle: Ref<string>
  videoEditDragging: Ref<string>
  videoHistoryLoading: Ref<boolean>
  videoReferencePicker: Ref<VideoPicker | null>
  videoUpscaleTarget: Ref<number | null>
}

export type ContinuityFrameModalDeps = Pick<Studio,
  'project' | 'segments' | 'segmentSettings' | 'continuityFramePicker' | 'continuityFrameVideo' | 'error' |
  'notice' | 'supportsFrameInputs' | 'promptPreviousFrameReferences' | 'shotImageKey' | 'previousSegment' |
  'syncLegacyPreviousFrameFields' | 'closeContinuityFramePicker'>

export type ContinuityFramePickerDeps = Pick<Studio,
  'continuityFramePicker' | 'error'>

export type CustomReferenceUploaderDeps = Pick<Studio,
  'episode' | 'project' | 'segments' | 'segmentSettings' | 'customReferenceUploader' |
  'customReferenceFileInput' | 'customReferenceDragSegmentId' | 'pastingPromptImages' |
  'savingShotImageReference' | 'shotImageBusy' | 'savingSegmentId' | 'imagePreview' | 'error' | 'notice' | 'wb'
  | 'supportsFrameInputs' | 'usesCloudVideo' | 'modelForSegment' | 'videoReferenceCount' | 'shotImageTarget' |
  'saveWorkbenchShotFrame' | 'shotImages' | 'setShotImageReference'>

export type EpisodeExportAndCoverDeps = Pick<Studio,
  'route' | 'project' | 'episode' | 'segments' | 'activeStep' | 'activeJob' | 'jobRunning' | 'error' | 'notice'
  | 'wb' | 'bypassedFilmShots' | 'filmLibraryLoading' | 'filmLibraryError' | 'missingFilmSource' |
  'quickFilmDraft' | 'quickFilmSaving' | 'quickFilmError' | 'saveQuickFilm' | 'filmTrim' | 'filmPlayer' |
  'filmPlayheadOffset' | 'currentFilmClip' | 'seekFilmPreview' | 'segmentTimeline' | 'storyboardPromptText' |
  'exportableStoryboardText' | 'storyboardTextItems' | 'exportConfirmation' | 'pollingExportJobId' |
  'subtitleBurning' | 'subtitleBurnError' | 'canAddFilmSubtitles' | 'exportRunning' | 'savedExport' |
  'latestExport' | 'completedExport' | 'completedExportMatchesCurrentVideos' | 'completedVideoSegments' |
  'previewExport' | 'rifeComparison' | 'productionPreview' | 'productionPreviewRequestId' | 'coverDesigner' |
  'coverDesignerVideo' | 'pollingCoverJobId' | 'latestCoverPoster' | 'load' | 'refreshEpisodeInPlace'>

export type FilmClipMutationsDeps = Pick<Studio,
  'project' | 'episode' | 'segments' | 'sceneFilter' | 'wb' | 'notice' | 'visibleFilmClips' | 'inlineFilmClips'
  | 'inlineFilmEnabled' | 'baseFilmClips' | 'bypassedFilmShots' | 'filmSources' | 'filmTimeline' |
  'currentFilmClip' | 'missingFilmSource' | 'previewExport' | 'filmPlayer' | 'filmTrack' | 'filmTrim' |
  'filmInsert' | 'filmExportTime' | 'filmSourceTime' | 'filmPlayheadOffset' | 'quickFilmLook' | 'quickFilmSpeed'
  | 'quickFilmCutId' | 'quickFilmCut' | 'quickFilmSaving' | 'quickFilmBackup' | 'quickFilmError' |
  'filmClipTitle' | 'seekFilmPreview' | 'openWorkbenchStep' | 'scrollToRequestedShot'>

export type FilmTimelineControlsDeps = Pick<Studio,
  'project' | 'episode' | 'segments' | 'activeStep' | 'sceneFilter' | 'wb' | 'notice' | 'filmCuts' |
  'visibleFilmClips' | 'inlineFilmClips' | 'inlineFilmEnabled' | 'baseFilmClips' | 'bypassedFilmShots' |
  'filmSources' | 'filmTimeline' | 'currentFilmClip' | 'missingFilmClipIds' | 'missingFilmSource' |
  'previewExport' | 'exportConfirmation' | 'rifeComparison' | 'filmPlayer' | 'filmTrack' | 'filmSound' |
  'filmSelectedClipId' | 'filmTrim' | 'filmInsert' | 'filmPlayhead' | 'filmExportTime' | 'filmSourceTime' |
  'filmPlayback' | 'filmSeekRevision' | 'filmScrubbing' | 'filmScrubTime' | 'quickFilmLook' | 'quickFilmSpeed' |
  'quickFilmCutId' | 'quickFilmSaving' | 'quickFilmBackup' | 'quickFilmError' | 'scrollToSegment' |
  'openWorkbenchStep' | 'scrollToRequestedShot'>

export type FilmstripDragDropDeps = Pick<Studio,
  'route' | 'episode' | 'segments' | 'currentShot' | 'selectedShotId' | 'segmentSettings' | 'shotStrip' |
  'canSortFilmstrip' | 'shotImageTab' | 'selectedShotImage' | 'shotImageBusy' | 'failedShotPosters' |
  'filmstripDrag' | 'filmstripDropIndex' | 'savingFilmstripOrder' | 'draggingShotImage' | 'addingFilmstripFrame'
  | 'savingShotImageReference' | 'error' | 'notice' | 'wb' | 'shotVideoProcessing' | 'timelinePreview' |
  'videoHasPlayableOutput' | 'modelForSegment' | 'supportsFrameInputs' | 'usesCloudVideo' |
  'videoReferenceCount' | 'shotImages' | 'shotImageTarget' | 'saveWorkbenchShotFrame' | 'setShotImageReference'
  | 'applyEpisodePayloadInPlace' | 'syncLegacyPreviousFrameFields' | 'openVideoReferencePicker' |
  'dropCustomReferenceOnShot'>

export type MediaLibraryPanelDeps = Pick<Studio,
  'project' | 'episode' | 'segments' | 'currentShot' | 'selectedShotId' | 'activeStep' | 'assetTab' |
  'sceneFilter' | 'filteredCast' | 'filteredSceneGroups' | 'segmentDrafts' | 'segmentSettings' | 'frameSettings'
  | 'shotPromptEditor' | 'targetDuration' | 'segmentDuration' | 'savingVideoModelId' | 'agentPanel' | 'error' |
  'notice' | 'wb' | 'shotImages' | 'shotImageTarget' | 'saveWorkbenchShotFrame' | 'setShotImageReference' |
  'openVideoReferencePicker' | 'openWorkbenchStep' | 'analyzeScript' | 'run' | 'load' | 'onModelChange' |
  'generateCharacterImages' | 'needsVideoPromptSave' | 'openVideoConfirmation'>

export type ShotVideoExecutionDeps = Pick<Studio,
  'project' | 'episode' | 'segments' | 'segmentSettings' | 'styleVersions' | 'currentStyle' | 'completedVideos'
  | 'videoConfirmation' | 'pollingVideoIds' | 'persistingCompshareVideoIds' | 'creatingAllCharacterAssets' |
  'pastingPromptImages' | 'savingCombatId' | 'savingSegmentId' | 'savingSegmentDurationId' |
  'savingVideoModelId' | 'savingShotImageReference' | 'addingFilmstripFrame' | 'aiWritingScope' | 'error' |
  'notice' | 'wb' | 'modelForSegment' | 'supportedVideoDurations' | 'supportsFrameInputs' |
  'supportsVideoReference' | 'usesCloudVideo' | 'usesCompshareH3Direct' | 'shotVideoProcessing' |
  'segmentDraftChanged' | 'previousSegment' | 'hasSelectedPreviousFrame' | 'segmentMissingReferenceCharacters' |
  'videoReferenceCount' | 'previousTailReady' | 'h3ProviderSucceeded' | 'characterReferenceReady' |
  'promptPreviousFrameReferences' | 'promptFrameInput' | 'directReferenceImageUrls' | 'directReferenceAssets' |
  'storyboardPromptText' | 'shotImages' | 'videoRequestSettings' | 'videoUsesPreviousTail' |
  'videoHasPlayableOutput' | 'openVideoConfirmation' | 'refreshCreatorProfile' | 'refreshProjectVideoStats' |
  'pollExportJob' | 'load'>

export type StudioRifeDeps = Pick<Studio,
  'episode' | 'segments' | 'activeStep' | 'currentFilmClip' | 'filmShotVideoId' | 'filmPlayheadOffset' |
  'filmPlayer' | 'rifeTask' | 'startingRife' | 'rifeBusy' | 'videoHistory' | 'notice' | 'error' | 'wb' |
  'applyEpisodePayloadInPlace' | 'seekFilmPreview' | 'refreshRifeHistory'>

export type StudioUpscaleDeps = Pick<Studio,
  'route' | 'episode' | 'completedVideoSegments' | 'filmDimensions' | 'videoHistory' | 'videoUpscaleTarget' |
  'batchUpscaling' | 'agentPanel' | 'error' | 'wb' | 'refreshEpisodeInPlace' | 'videoHasPlayableOutput' |
  'closeVideoHistory'>

export type VideoHistoryAndEditDeps = Pick<Studio,
  'route' | 'episode' | 'segments' | 'segmentSettings' | 'videoOptions' | 'completedVideoSegments' |
  'filmDimensions' | 'videoHistory' | 'videoHistoryLoading' | 'videoHistoryPlayer' | 'videoHistoryList' |
  'videoEdit' | 'videoEditTrack' | 'videoEditDragging' | 'videoEditActiveHandle' | 'videoUpscaleTarget' |
  'batchUpscaling' | 'selectingVideoId' | 'activeJob' | 'agentPanel' | 'rifeBusy' | 'error' | 'notice' | 'wb' |
  'startRife' | 'refreshEpisodeInPlace' | 'videoHasPlayableOutput' | 'videoUsesPreviousTail' |
  'videoContinuityMode' | 'videoContinuityReferences' | 'syncLegacyPreviousFrameFields' |
  'videoUsesSceneReference' | 'videoCustomReference' | 'videoMotionReference' | 'videoFrameInputs' |
  'videoUsesCurrentFrame'>

export type VideoReferencePickerDeps = Pick<Studio,
  'project' | 'segments' | 'currentShot' | 'segmentSettings' | 'videoReferencePicker' | 'videoReferenceDialog' |
  'videoReferencePlayer' | 'videoReferenceFileInput' | 'shotImageBusy' | 'shotImageTab' |
  'selectedShotImageNumber' | 'notice' | 'error' | 'wb' | 'supportsVideoReference' | 'usesCloudVideo' |
  'modelForSegment' | 'shotImageTarget' | 'saveWorkbenchShotFrame' | 'setShotImageReference' | 'shotImages' |
  'washWorkbenchShotImage' | 'drawVideoFrame'>

export type LibraryReference = { item: Payload & { id: string, url: string, media_id: string }, shot: Shot }
export type PasteImages = { files: File[], insert?: (number: number, text: string) => boolean }

export type { Shot, Video, Job, Clip, Cut, Settings, Model, Frame, VideoPicker, Payload, Studio }
export type { TakeTarget } from './services'
export type InputEvent = Event & { target: HTMLInputElement }
export type VideoEvent = Event & { target: HTMLVideoElement, currentTarget: HTMLVideoElement }
export type FilmDragEvent = DragEvent & { currentTarget: HTMLElement, relatedTarget: Node }

export type FilmDraft = Payload & {
  clips: Clip[], transitions: Array<{fromClipId: string, toClipId: string}>,
  subtitles?: Array<Payload & {id: string}>, audio?: Array<{id: string}>,
  revision?: string | number, fps?: number
}
export type FilmOutput = Payload & {
  output_url: string, export_range?: {start: number, end: number},
  comparison?: {before_url: string, output_url: string, before_fps?: number}
}
export type VideoConfirmation = Payload & {
  segment: Shot, settings: Settings, finalPrompt: {prompt: string, signature: string, error?: string}, promptRequest: Payload, remaining: Shot[],
  savedPrompt: string, vgenvTier?: string, styleVersionId?: string
}
