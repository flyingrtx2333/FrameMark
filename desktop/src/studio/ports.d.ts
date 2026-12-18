import type { Ref, UnwrapNestedRefs } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { EpisodeView, ProjectRecord, Shot, Cast, Video, Job, ShotImageRef, Payload, Settings, Cut,
  Clip, Frame, VideoPicker, Picker, Model, PasteImages, FilmDraft, FilmOutput, VideoConfirmation } from '../../shared/types/studio'
export type * from '../../shared/types/studio'

type Player = { playing: boolean, pause(): void, play(): Promise<void>, seek(seconds: number): void }
type History = { segment: Shot, mode: string, items: Video[], preview: Video | null, upscaleStatus?: Payload }
type Edit = {
  videoId: string, duration: number, playhead: number, startSeconds: number, endSeconds: number,
  mode: string, previewing: boolean, saving: boolean, progress: number, message: string, error: string
}
type SavedFrame = Payload & { media_asset_id?: string, url?: string, source_video_id?: string, source_key?: string, label?: string, source_asset_id?: string }
type Workbench = UnwrapNestedRefs<ReturnType<typeof import('../composables/useWorkbench.js').useWorkbench>>
// Named ports keep dependencies explicit. No object contains the whole workspace.
type SessionPort = {
  project: Ref<Partial<ProjectRecord>>
  segments: Ref<Shot[]>
  filteredSegments: Ref<Shot[]>
  error: Ref<string>
  notice: Ref<string>
  episode: Ref<EpisodeView>
  imagePreview: Ref<Payload | null>
  wb: Workbench
  route: RouteLocationNormalizedLoaded
  signal: AbortSignal
  activeStep: Ref<string>
  activeJob: Ref<Job>
  jobRunning: Ref<boolean>
  load(opts?: {showLoading?: boolean, preserveDrafts?: boolean}): Promise<void>
  sceneFilter: Ref<string>
  openWorkbenchStep(step: string): void
  scrollToRequestedShot(segmentId: string): void
  scrollToSegment(segment: Shot): void
  currentShot: Ref<Shot>
  selectedShotId: Ref<string>
  agentPanel: Ref<{
    shortcutBusy: boolean
    workspaceChatId(): string | undefined
    sendWorkspaceRequest(text: string, workspace: Payload, attachments?: Payload[]): Promise<void>
    sendShotRequest(text: string, workspace: Payload): Promise<void>
  }>
  creatingAllCharacterAssets: Ref<boolean>
  refreshCreatorProfile(): Promise<void>
}

type DraftsPort = {
  segmentSettings: Ref<Record<string, Settings>>
  supportsFrameInputs(settings: Settings): boolean
  previousSegment(segment: Shot): Shot | undefined
  savingSegmentId: Ref<string>
  usesCloudVideo(settings: Settings): boolean
  modelForSegment(id: string): Model
  segmentTimeline: Ref<Record<string, { durationSeconds: number }>>
  storyboardPromptText(segment: Shot): string
  exportableStoryboardText: Ref<string>
  storyboardTextItems: Ref<string[]>
  segmentDrafts: Ref<Record<string, {videoPrompt: string}>>
  frameSettings: Ref<Record<string, Payload>>
  shotPromptEditor: Ref<Array<{ focus(): void, revealText(offset: number): void }>>
  savingVideoModelId: Ref<string>
  onModelChange(segmentId: string): void
  videoConfirmation: Ref<VideoConfirmation | null>
  savingCombatId: Ref<string>
  savingSegmentDurationId: Ref<string>
  aiWritingScope: Ref<string>
  supportedVideoDurations(model: Model): number[]
  supportsVideoReference(settings: Settings): boolean
  usesCompshareH3Direct(settings: Settings): boolean
  segmentDraftChanged(segment: Shot): boolean
  segmentMissingReferenceCharacters(segment: Shot): Cast[]
  characterReferenceReady(character: Cast): boolean
  videoOptions: Ref<{ models: Model[], default_model: string, default_resolution: string }>
}

type PickersPort = {
  continuityFramePicker: Ref<Picker | null>
  continuityFrameVideo: Ref<HTMLVideoElement>
  promptPreviousFrameReferences(segment: Shot, settings?: Settings): Frame[]
  shotImageKey(image: ShotImageRef): string
  syncLegacyPreviousFrameFields(settings: Settings): void
  customReferenceUploader: Ref<Payload & {segment: Shot, files: File[]} | null>
  customReferenceFileInput: Ref<HTMLInputElement>
  customReferenceDragSegmentId: Ref<string>
  pastingPromptImages: Ref<string>
  savingShotImageReference: Ref<string>
  shotImageBusy: Ref<boolean>
  shotImages(segment: Shot): ShotImageRef[]
  shotStrip: Ref<HTMLElement>
  canSortFilmstrip: Ref<boolean>
  shotImageTab: Ref<string>
  selectedShotImage: Ref<ShotImageRef>
  filmstripDrag: Ref<{id: string, order: string[], reference?: Payload & { video?: Video, url?: string, sourceLabel?: string }} | null>
  filmstripDropIndex: Ref<number>
  savingFilmstripOrder: Ref<boolean>
  draggingShotImage: Ref<boolean>
  addingFilmstripFrame: Ref<string>
  videoReferencePicker: Ref<VideoPicker | null>
  videoReferenceDialog: Ref<HTMLElement>
  videoReferencePlayer: Ref<HTMLVideoElement>
  videoReferenceFileInput: Ref<HTMLInputElement>
  selectedShotImageNumber: Ref<number>
}

type ContinuityPort = {
  closeContinuityFramePicker(): void
}

type InputsPort = {
  videoReferenceCount(segment: Shot, settings?: Settings): number
  hasSelectedPreviousFrame(segment: Shot): boolean
  promptFrameInput(segment: Shot, key: string, url: string, role: string): Payload
  directReferenceImageUrls(segment: Shot, settings: Settings): string[]
  directReferenceAssets(segment: Shot, settings: Settings): Payload[]
  videoRequestSettings(segment: Shot, settings: Settings): Payload
}

type FramesPort = {
  shotImageTarget(segment: Shot, kind?: string): { projectId: string, episodeId: string, segmentId: string, kind: string, expectedUrl: string }
  saveWorkbenchShotFrame: Modules['frames']['saveWorkbenchShotFrame']
  setShotImageReference(segment: Shot, enabled: boolean, number?: number, insert?: PasteImages['insert']): Promise<void>
  washWorkbenchShotImage(segment: Shot, image: ShotImageRef, skipConfirm?: boolean): Promise<unknown>
}

type StatusPort = {
  bypassedFilmShots: Ref<Set<string>>
  completedVideoSegments: Ref<Shot[]>
  failedShotPosters: Ref<Set<string>>
  shotVideoProcessing(segment: Shot): boolean
  setVideoError(id: string, message?: string): void
  timelinePreview(segment: Shot): string
  videoHasPlayableOutput(video: Video): boolean
  completedVideos: Ref<number>
  pollingVideoIds: Ref<string[]>
  persistingCompshareVideoIds: Ref<string[]>
  previousTailReady(video: Video): boolean
  h3ProviderSucceeded(video: Video): boolean
  videoUsesPreviousTail(video: Video): boolean
  refreshProjectVideoStats(): Promise<void>
  videoHistory: Ref<History | null>
  videoUpscaleTarget: Ref<number | null>
  batchUpscaling: Ref<Payload | null>
  videoHistoryLoading: Ref<boolean>
  videoHistoryPlayer: Ref<HTMLVideoElement>
  videoHistoryList: Ref<HTMLElement>
  videoEdit: Ref<Edit | null>
  videoEditTrack: Ref<HTMLElement>
  videoEditDragging: Ref<string>
  videoEditActiveHandle: Ref<string>
  selectingVideoId: Ref<string>
  videoContinuityMode(video: Video): string
  videoContinuityReferences(video: Video): SavedFrame[]
  videoUsesSceneReference(video: Video): boolean
  videoCustomReference(video: Video): SavedFrame
  videoMotionReference(video: Video): SavedFrame
  videoFrameInputs(video: Video): SavedFrame[]
  videoUsesCurrentFrame(video: Video): boolean
}

type FilmPort = {
  filmLibraryLoading: Ref<boolean>
  filmLibraryError: Ref<string>
  missingFilmSource(clip: Clip): boolean
  quickFilmSaving: Ref<boolean>
  quickFilmError: Ref<string>
  filmTrim: Ref<Payload & {sourceTime: number, range: {start: number, end: number}} | null>
  filmPlayer: Ref<Player>
  currentFilmClip: Ref<Clip>
  exportConfirmation: Ref<Payload & {position: number, output?: FilmOutput, film: Payload & {revision?: string | number}} | null>
  pollingExportJobId: Ref<string>
  subtitleBurning: Ref<boolean>
  subtitleBurnError: Ref<string>
  canAddFilmSubtitles: Ref<boolean>
  exportRunning: Ref<boolean>
  savedExport: Ref<Job>
  latestExport: Ref<Job>
  completedExport: Ref<Payload | null>
  completedExportMatchesCurrentVideos: Ref<boolean>
  previewExport: Ref<{ output_url?: string }>
  rifeComparison: Ref<FilmOutput | null>
  productionPreview: Ref<Payload | null>
  productionPreviewRequestId: Ref<number>
  coverDesigner: Ref<Payload & {timeSeconds: number, title: string} | null>
  coverDesignerVideo: Ref<HTMLVideoElement>
  pollingCoverJobId: Ref<string>
  latestCoverPoster: Ref<Payload & {title?: string} | null>
  visibleFilmClips: Ref<Clip[]>
  inlineFilmClips: Ref<Clip[]>
  inlineFilmEnabled: Ref<boolean>
  baseFilmClips: Ref<Clip[]>
  filmSources: Ref<Map<string, Payload>>
  filmTimeline: Ref<{ clips: Clip[], duration: number }>
  filmTrack: Ref<{
    selectVideo(clip: Clip): Promise<void>, readSubtitles(): Promise<Array<Payload & { id: string }>>, clearSelection(): void,
    activeCaptions: Payload[], selectAdjacent(step: number): void, scrollContainer: HTMLElement
  }>
  filmInsert: Ref<Payload | null>
  filmExportTime: Ref<number>
  filmSourceTime: Ref<number>
  quickFilmLook: Ref<string | false>
  quickFilmSpeed: Ref<boolean>
  quickFilmCutId: Ref<string>
  quickFilmBackup: Ref<string>
  filmCuts: Ref<Cut[]>
  missingFilmClipIds: Ref<Set<string>>
  filmSound: Ref<HTMLAudioElement>
  filmSelectedClipId: Ref<string>
  filmPlayhead: Ref<number>
  filmPlayback: Ref<{ playing: boolean, muted: boolean }>
  filmSeekRevision: Ref<number>
  filmScrubbing: Ref<boolean>
  filmScrubTime: Ref<number>
  filmShotVideoId: Ref<string>
  rifeTask: Ref<Job>
  startingRife: Ref<boolean>
  rifeBusy: Ref<boolean>
  filmDimensions: Map<string, {width: number, height: number}>
}

type TimelinePort = {
  quickFilmDraft(metadataOnly?: boolean): FilmDraft
  saveQuickFilm(change: (draft: FilmDraft) => void, options?: {metadataOnly?: boolean, backupLabel?: string}): Promise<boolean>
  filmPlayheadOffset: Ref<number>
  seekFilmPreview(value: number, play?: boolean, continuous?: boolean): Promise<void>
}

type JobsPort = {
  refreshChanges(query:import('../../shared/types/workbench').ShotQuery):Promise<void>
  refreshCast(id:string,selected?:string[]):Promise<void>
  refreshEpisodeInPlace(): Promise<void>
  applyEpisodePayloadInPlace(episode: EpisodeView): void
}

type PlaybackPort = {
  filmPlayheadOffset: Ref<number>
  quickFilmCut: Ref<Cut>
  filmClipTitle(clip: Clip): string
  seekFilmPreview(value: number, play?: boolean, continuous?: boolean): Promise<void>
}

type AttachmentsPort = {
  openVideoReferencePicker(segment: Shot, draggedVideo?: Payload): Promise<void>
  dropCustomReferenceOnShot(segment: Shot, event: DragEvent): void
}

type CatalogPort = {
  assetTab: Ref<string>
  filteredCast: Ref<Cast[]>
  filteredSceneGroups: Ref<Array<Payload & { sceneKey: string }>>
  styleVersions: Ref<Payload[]>
  currentStyle: Ref<Payload>
}

type ScriptPort = {
  targetDuration: Ref<number>
  segmentDuration: Ref<number>
  analyzeScript(): Promise<void>
  run(action: () => Promise<unknown>): Promise<boolean>
  generateCharacterImages(casts: Cast[]): void
}

type ReferencesPort = {
  openVideoReferencePicker(segment: Shot, draggedVideo?: Payload): Promise<void>
}

type ConfirmationPort = {
  needsVideoPromptSave(targets: Shot[], resume: () => void): boolean
  openVideoConfirmation(segment: Shot, remaining?: Shot[]): Promise<void>
}

type DeliveryPort = {
  pollExportJob(job: Job): Promise<void>
}

type CallbacksPort = {
  refreshRifeHistory(task: Job): Promise<void>
}

type EditorPort = {
  closeVideoHistory(): void
}

type RifePort = {
  startRife(targets: Payload[], fps: number): Promise<void>
}

export type Ports = {
  session: SessionPort
  drafts: DraftsPort
  pickers: PickersPort
  continuity: ContinuityPort
  inputs: InputsPort
  frames: FramesPort
  status: StatusPort
  film: FilmPort
  timeline: TimelinePort
  jobs: JobsPort
  playback: PlaybackPort
  attachments: AttachmentsPort
  catalog: CatalogPort
  script: ScriptPort
  references: ReferencesPort
  confirmation: ConfirmationPort
  delivery: DeliveryPort
  callbacks: CallbacksPort
  editor: EditorPort
  rife: RifePort
}

export type ContinuityFrameModalDeps = Pick<Ports, 'session' | 'drafts' | 'pickers' | 'continuity'>
export type ContinuityFramePickerDeps = Pick<Ports, 'session' | 'pickers'>
export type CustomReferenceUploaderDeps = Pick<Ports, 'session' | 'drafts' | 'pickers' | 'inputs' | 'frames'>
export type EpisodeExportAndCoverDeps = Pick<Ports, 'session' | 'drafts' | 'status' | 'jobs' | 'film' | 'timeline'>
export type FilmClipMutationsDeps = Pick<Ports, 'playback' | 'session' | 'status' | 'film'>
export type FilmTimelineControlsDeps = Pick<Ports, 'session' | 'status' | 'film'>
export type FilmstripDragDropDeps = Pick<Ports, 'attachments' | 'session' | 'drafts' | 'status' | 'jobs' | 'pickers' | 'inputs' | 'frames'>
export type MediaLibraryPanelDeps = Pick<Ports, 'session' | 'drafts' | 'catalog' | 'script' | 'pickers' | 'frames' | 'references' | 'confirmation'>
export type ShotVideoExecutionDeps = Pick<Ports, 'session' | 'drafts' | 'status' | 'catalog' | 'pickers' | 'inputs' | 'delivery' | 'confirmation'>
export type StudioRifeDeps = Pick<Ports, 'callbacks' | 'session' | 'status' | 'jobs' | 'film' | 'timeline'>
export type StudioUpscaleDeps = Pick<Ports, 'editor' | 'session' | 'status' | 'jobs' | 'film'>
export type VideoHistoryAndEditDeps = Pick<Ports, 'session' | 'drafts' | 'status' | 'jobs' | 'film' | 'pickers' | 'rife'>
export type VideoReferencePickerDeps = Pick<Ports, 'session' | 'drafts' | 'pickers' | 'frames' | 'status'>

export type Modules = {
  session: ReturnType<typeof import('./session/useStudioSession.js').useStudioSession>
  drafts: ReturnType<typeof import('./shots/useShotDrafts.js').useShotDrafts>
  status: ReturnType<typeof import('./generation/useVideoStatus.js').useVideoStatus>
  catalog: ReturnType<typeof import('./assets/useAssetCatalog.js').useAssetCatalog>
  jobs: ReturnType<typeof import('./session/useEpisodeJobs.js').useEpisodeJobs>
  script: ReturnType<typeof import('./script/useScriptEditor.js').useScriptEditor>
  assets: ReturnType<typeof import('./assets/useAssetBindings.js').useAssetBindings>
  film: ReturnType<typeof import('./film/useFilmSession.js').useFilmSession>
  pickers: ReturnType<typeof import('./generation/useReferenceSelection.js').useReferenceSelection>
  continuity: ReturnType<typeof import('../composables/studio/useContinuityFramePicker.js').useContinuityFramePicker>
  roles: ReturnType<typeof import('../composables/studio/useContinuityFrameModal.js').useContinuityFrameModal>
  inputs: ReturnType<typeof import('./generation/useVideoInputs.js').useVideoInputs>
  shots: ReturnType<typeof import('./shots/useShotCommands.js').useShotCommands>
  frames: ReturnType<typeof import('./shots/useShotFrames.js').useShotFrames>
  uploads: ReturnType<typeof import('../composables/studio/useCustomReferenceUploader.js').useCustomReferenceUploader>
  references: ReturnType<typeof import('../composables/studio/useVideoReferencePicker.js').useVideoReferencePicker>
  prompt: ReturnType<typeof import('./generation/usePromptReferences.js').usePromptReferences>
  cast: ReturnType<typeof import('./shots/useShotCast.js').useShotCast>
  timeline: ReturnType<typeof import('../composables/studio/useFilmTimelineControls.js').useFilmTimelineControls>
  rife: ReturnType<typeof import('../composables/studio/useStudioRife.js').useStudioRife>
  delivery: ReturnType<typeof import('../composables/studio/useEpisodeExportAndCover.js').useEpisodeExportAndCover>
  history: ReturnType<typeof import('../composables/studio/useVideoHistoryAndEdit.js').useVideoHistoryAndEdit>
  confirmation: ReturnType<typeof import('./generation/useVideoConfirmation.js').useVideoConfirmation>
  execution: ReturnType<typeof import('../composables/studio/useShotVideoExecution.js').useShotVideoExecution>
  strip: ReturnType<typeof import('../composables/studio/useFilmstripDragDrop.js').useFilmstripDragDrop>
  library: ReturnType<typeof import('../composables/studio/useMediaLibraryPanel.js').useMediaLibraryPanel>
  local: ReturnType<typeof import('./session/useLocalMedia.js').useLocalMedia>
  resume: ReturnType<typeof import('./session/resumeEpisodeJobs.js').resumeEpisodeJobs>
  loader: ReturnType<typeof import('./session/useEpisodeLoad.js').useEpisodeLoad>
}
