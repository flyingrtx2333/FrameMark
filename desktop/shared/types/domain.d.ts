/**
 * Canonical domain types for FrameMark (帧章) Desktop.
 * Shared across Node CJS/ESM backend services, creative-agent modules,
 * Stage3D contracts, and Vue renderer composables via JSDoc `@import` / `@typedef`.
 */

export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4'

export type DocumentKind =
  | 'project'
  | 'episode'
  | 'segment'
  | 'video'
  | 'cast'
  | 'media'
  | 'sound-asset'
  | 'voice-work'
  | 'voice-version'
  | 'voice-clip'
  | 'voice-speaker'
  | 'voice-training'
  | 'voice-choice'
  | 'voice-material'
  | 'film-asset'
  | 'job'
  | 'revision'
  | 'export'
  | 'cover'
  | 'style'
  | 'scene'
  | 'workbench'
  | 'creative-agent-chat'
  | 'desktop-settings'
  | (string & {})

export interface StoreDocument {
  id: string
  created_at?: string
  updated_at?: string
  [key: string]: any
}

export interface EpisodeSummary {
  id: string
  title: string
  episode_no: number
  segment_count: number
  production_status: 'EMPTY' | 'WORKING' | 'COMPLETED'
  cover_url?: string
  auto_cover?: ProjectRecord['auto_cover']
}

export interface ProjectRecord extends StoreDocument {
  resume_episode?: EpisodeSummary
  production_status?: 'WORKING' | 'COMPLETED'
  completed_episode_count?: number
  title: string
  summary?: string
  idea?: string
  aspect_ratio: AspectRatio | string
  entry_mode?: 'AI_CREATE' | 'IMPORT' | 'COMIC' | string
  target_duration_seconds?: number
  segment_duration_seconds?: number
  episodes?: Array<{id: string, title: string, segment_count?: number, planned_duration_seconds?: number, produced_design_seconds?: number}>
  active_style_version_id?: string
  style_version_id?: string | null
  default_video_model_name?: string
  default_video_resolution?: string
  cover_url?: string
  auto_cover?: {
    frame_url?: string
    video?: Partial<VideoTakeRecord>
    pending?: boolean
  }
}

export interface CharacterLookRecord {
  id: string
  name: string
  description?: string
  face_url?: string
  full_body_url?: string
  [key: string]: any
}

export interface CastMemberRecord extends StoreDocument {
  project_id: string
  extracted_name: string
  library_name?: string
  look_name?: string
  ark_asset_id?: string
  ark_asset_ids?: string[]
  aliases?: string[]
  role_type?: 'LEAD' | 'SUPPORTING' | 'EXTRA' | string
  description?: string
  face_url?: string
  full_body_url?: string
  looks?: CharacterLookRecord[]
  character_version_id?: string | null
  reference_name?: string
}

export interface ShotImageRef {
  number: number
  media_id?: string
  url: string
  [key: string]: any
}

export type VideoPrice = { currency: 'CNY' | 'USD', amount_micros: number }

export interface VideoTakeRecord extends StoreDocument {
  provider_price?: VideoPrice
  consumed_points?: number
  segment_id?: string | null
  episode_id?: string | null
  project_id?: string | null
  credential_mode?: string
  version_no: number
  status: 'PENDING' | 'SUBMITTING' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'STALE' | 'CANCELLED' | 'REJECTED' | string
  model_name?: string
  resolution?: string
  aspect_ratio?: string
  duration_seconds?: number
  actual_duration_seconds?: number
  output_url?: string
  first_frame_url?: string
  last_frame_url?: string
  source_prompt?: string
  prompt_snapshot?: string
  error_message?: string
  is_current?: boolean
  reference_assets_json?: Array<Record<string, any>>
  production_review?: Record<string, any>
  appearance_review?: Record<string, any>
  continuity_review?: Record<string, any>
}

export interface SegmentRecord extends StoreDocument {
  episode_id: string
  project_id: string
  segment_index: number
  scene_key?: string
  scene_version_id?: string
  scene_order?: number
  location?: string
  time_of_day?: string
  duration_seconds: number
  framing?: string
  camera_angle?: string
  movement?: string
  description?: string
  action_text?: string
  video_prompt?: string
  dialogue?: string
  frame_url?: string
  shot_images?: ShotImageRef[]
  current_video_id?: string | null
  video?: VideoTakeRecord | null
  scene?: { name?: string; reference_url?: string; [key: string]: any } | null
  characters?: CastMemberRecord[]
  character_ids?: string[]
  manual_character_ids?: string[]
  excluded_character_ids?: string[]
  character_look_ids?: Record<string, string>
  independent_opening?: boolean
  video_settings?: Record<string, any>
  video_settings_json?: Record<string, any>
  status?: string
}

export type SubtitleSource = {subtitle_source?: string, subtitle_url?: string, burned_subtitle_url?: string}

export interface JobRecord extends StoreDocument {
  episode_id?: string | null
  production_shots?: ProductionShot[]
  job_type: string
  status: 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED' | string
  progress?: number
  message?: string
  error_message?: string
  payload_json?: Record<string, any> & { targets?: Array<{segmentId: string, videoId: string}> }
  result_json?: Record<string, any> & SubtitleSource & {
    id?:string, url?:string, sceneId?:string, sceneVersionId?:string
    results?: Array<{segmentId: string, video_id: string, adopted?: boolean}>
    output_url?: string
    proposals?: Array<Record<string, unknown> & {segment_id:string}>
    timeline?: Array<{segment_id?:string, label?:string, duration_seconds:number}>
    failures?: Array<{segmentId: string, error?: string}>
  }
}

export type TakeTarget = { segmentId: string, videoId: string, historyOnly?: boolean }

export interface EpisodeView extends StoreDocument {
  project_id: string
  episode_no?: number
  title: string
  script?: string
  project: ProjectRecord
  segments: SegmentRecord[]
  styles?: Array<{id: string, style_name?: string, style_description?:string, reference_url?:string, preset_key?:string, version_no?:number}>
  cast: CastMemberRecord[]
  jobs?: JobRecord[]
  latest_export?: JobRecord | null
  cover_posters?: Array<Record<string, any>>
}

export interface MediaAssetRecord extends StoreDocument {
  project_id?: string | null
  url: string
  mime_type?: string
  size?: number
  category?: string
  title?: string
}

export interface RevisionSummary {
  id: string
  scope: string
  label: string | null
  version_no: number | null
  created_at: string | null
  updated_at: string
}

export interface ValidationResult {
  ok: boolean
  errors: string[]
}

export interface StagePoseSample {
  p: [number, number, number]
  q: [number, number, number, number]
  s: [number, number, number]
  lens?: number
  focus?: number
  aperture?: number
  power?: number
  [key: string]: unknown
}

export interface StageShotSpec {
  sceneVersion: 2
  space: {
    units: 'm'
    up: 'Y'
    handedness: 'right'
    rotation: 'xyzw'
    lens: 'mm'
    color: 'sRGB'
  }
  time: {
    ticksPerSecond: number
    rate: string
    first: number
    last: number
    ticksPerFrame: number
  }
  dependencies: Record<string, any>
  shot: {
    nodes: Array<{ id: string; kind: string; [key: string]: any }>
    [key: string]: any
  }
  resolution: [number, number]
  start: number
  end: number
  device: string
  samples: number
  profile: 'draft' | 'standard' | 'cinema' | 'feature'
  motion: Record<string, StagePoseSample[]>
  cameras: string[]
  rigSources?: Record<string, {
    source: string
    header: number
    bytes: number
    sha256: string
  }>
  [key: string]: any
}

export interface CreativeAction {
  id: string
  tool: string
  label: string
  status: 'PROPOSED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED' | string
  text?: string
  scope?: string
  episodeId?: string | null
  segmentId?: string | null
  shotNumber?: string | null
  propShotIds?: string[]
  propId?: string
  propUrl?: string
  castId?: string
  lookId?: string
  drafts?: Array<Partial<ShotDraft & SegmentRecord>>
  coverReferences?: Array<{id: string, usage: string, label: string}>
  submission?: DocumentInput & {referenceAssetIds?: string[]}
  sceneChanges?: { from: string, to: string }[]
  videoInputs?: { lookChoices?: { name: string, look: string }[], firstFrameUrl?: string, [key: string]: unknown }
  reviewStatus?: 'ACCEPTED' | 'REJECTED' | null
  task?: { kind: 'job' | 'video'; id: string } | null
  result?: Record<string, any> | null
  rollback?: Record<string, any> | null
  error?: string | null
  [key: string]: any
}

export interface CreativeChatMessage {
  id: string
  role: 'user' | 'assistant'
  text?: string
  actions?: CreativeAction[]
  images?: Array<{ id?: string; url: string; label?: string }>
  attachments?: Array<{ id: string; url: string; name?: string }>
  workspace?: {
    episodeId?: string
    segmentId?: string
    project?: string
    episode?: string
    shot?: string
  }
  [key: string]: any
}

export interface CreativeChatRecord extends StoreDocument {
  title: string
  project_id?: string | null
  episode_id?: string | null
  messages: CreativeChatMessage[]
  contextSummary?: { text: string; throughMessageId: string }
  contextUsage?: Record<string, any>
}

// Inputs used before a record has acquired its database id.
export type DocumentInput = Partial<StoreDocument>
export type CastInput = {
  name: string, aliases: string[], description?: string, role?: string, referenceVersionId?: string,
  referenceName?: string, referenceProject?: string,
  looks?: Array<Partial<CharacterLookRecord> & { name: string, shotNumbers?: number[] }>
}
export type ShotContext = {
  cast: CastMemberRecord[], castById: Map<string, CastMemberRecord>,
  shotAssets?: Record<string, { excludedCharacters?: string[] }>
}
export type ScriptInput = {
  script: string, characters: CastInput[], title?: string, expectedTitle?: string,
  targetSeconds: number, preferredSeconds: number
}
export type StoryboardInput = Omit<ScriptInput, 'characters'> & {
  characters?: CastInput[], shots: Array<Partial<SegmentRecord> & { cast_names: string[] }>,
  adjustment?: string, method?: string, expected?: { script: string, layout: string }
}
export type ShotDraft = { id?: string, text: string, duration: number, speakers?: string[] }
export type SceneRevision = {
  ratioChange?: {ratio: string, previousRatio: string}
  episodeId: string, drafts: ShotDraft[], existing: number, layoutBefore: string, scriptBefore: string
}
export type CoverOptions = { title?: string, frameTime?: number }
export type OrderInput = { segmentIds: string[], expectedOrder?: string[] }

export type ProductionShot = DocumentInput & {
  id: string, number: string, accepted?: string,
  attempts: Array<DocumentInput & {videoId: string, review?: DocumentInput}>
}
