import type { ProjectRecord, EpisodeView, SegmentRecord as Shot, CastMemberRecord as Cast,
  VideoTakeRecord as Video, JobRecord as Job, ShotImageRef } from './domain'

// Extensible server payloads are narrowed at the fields the editor consumes.
type Payload = Record<string, unknown>
import type { VideoModel as Model } from './api'
export type { VideoOptions, ImageOptions, LibraryItem } from './api'
export type FrameRoles = Pick<Settings, 'firstFrameKey'|'lastFrameKey'|'firstFrameUrl'|'lastFrameUrl'|'continuityMode'>
type Settings = Payload & {
  resolution?: string, generateAudio?: boolean, deoil?: boolean, combatEnhancement?: boolean, motionSpeed?: number,
  useCharacterReferences?: boolean, useSceneReference?: boolean, useCustomReference?: boolean, useCurrentFrame?: boolean,
  customReferenceAssetId?: string, customReferenceUrl?: string, videoReferenceAssetId?: string,
  videoReferenceLabel?: string, videoReferenceSourceVideoId?: string, videoReferenceSourceAssetId?: string,
  previousFrameAssetId?: string, previousFrameUrl?: string, previousFrameTimeSeconds?: number,
  previousFrameSourceVideoId?: string, previousFrameSourceSegmentIndex?: number, referenceAudioUrls?: string[], seed?: number,
  shotImageReferenceIds?: string[], previousFrames?: Frame[], firstFrameKey?: string, lastFrameKey?: string,
  modelName: string, continuityMode: string, firstFrameUrl: string, lastFrameUrl: string,
  videoReferenceUrl?: string, videoReferenceDuration?: number,
  useVideoReference: boolean, usePreviousTail: boolean, durationSeconds: number
}
type Cut = { left: Clip, right: Clip, time: number, half: number, effect?: { fromClipId: string, toClipId: string, type?: string, duration: number } }
type Clip = Payload & { planned?: boolean, label?: string, speed?: number, trimStart?: number, end?: number, limit?: number, source?: { url: string, name?: string }, id: string, segmentId?: string, segment?: Shot, index: number, start: number, duration: number }
type Frame = Payload & { id: string, url: string, sourceVideoId?: string, timeSeconds?: number }
type VideoPicker = Payload & {
  shotFrame: boolean, sourceShotId: string
  projects?: Pick<ProjectRecord,'id'|'title'>[]
  segment: Shot, projectId: string, keyword: string, sourceRequestId: number, localObjectUrl: string,
  durationSeconds: number, timeSeconds: number, startSeconds: number, endSeconds: number,
  selectedSource: { id: string, duration_seconds: number, label?: string, url: string, source_type: string, file?: File, is_default_previous?: boolean } | null
}
export type Picker = Payload & {
  projects?: Pick<ProjectRecord,'id'|'title'>[]
  segment: Shot, previous?: Shot, selectedVideo: Video, videos: Video[], sourceRequestId: number,
  durationSeconds: number, timeSeconds: number, projectId: string, keyword: string
}
export type { WorkbenchData } from './workbench'
export type { EpisodeView, ProjectRecord, Cast, ShotImageRef }
export type Data = Record<string, unknown>
export type SceneGroup = { sceneOrder:number, timeOfDay:string, pickerMode?:string, segment?:Shot, sceneKey:string, location:string, segments:Shot[], versionId:string, sceneDescription:string, sceneImagePrompt:string, mixed:boolean, selectedScene?:Record<string,unknown> }
export type LibraryReference = { item: Payload & { id: string, url: string, media_id: string }, shot: Shot }
export type PasteImages = { files: File[], sources?: string[], insert?: (number: number, text: string) => boolean }

export type { Shot, Video, Job, Clip, Cut, Settings, Model, Frame, VideoPicker, Payload }
export type { TakeTarget } from './domain'
export type InputEvent = Event & { target: HTMLInputElement }
export type VideoEvent = Event & { target: HTMLVideoElement, currentTarget: HTMLVideoElement }
export type FilmDragEvent = DragEvent & { currentTarget: HTMLElement, relatedTarget: Node }

export type FilmDraft = Payload & {
  clips: Clip[], transitions: Array<NonNullable<Cut['effect']>>,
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
