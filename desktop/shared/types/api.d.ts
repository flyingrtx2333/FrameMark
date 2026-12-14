import type { VideoTakeRecord } from './domain'
import type { TakeTarget } from './services'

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

// Contextual argument types. @satisfies keeps the implementation's inferred return values.
type Response = Promise<unknown>

export interface AuthApi {
  login(userName: string, password: string): Response
  register(payload: Payload): Response
  sendStoryLoginSms(phone: string): Response
  storySmsLogin(phone: string, smsCode: string): Response
  me(): Response
  resetPassword(newPassword: string): Response
  storyMcpTokens(): Response
  createStoryMcpToken(payload: Payload): Response
  storyMcpTokenSecret(tokenId: string): Response
  updateStoryMcpTokenExpiry(tokenId: string, expiresInDays: number): Response
  revokeStoryMcpToken(tokenId: string): Response
}

export interface StoryApi {
  aiSettings(): Response
  saveAiSettings(payload: Payload): Response
  listAiModels(connection: Payload): Response
  readAiKey(kind: string): Response
  testTextConnection(connection?: Payload): Response
  testVgenvConnection(vgenvApiKey: string): Response
  productionRules(): Response
  saveProductionRules(payload: Payload): Response
  stage3d(id: string): Response
  stageCornea(project: string, asset: string, options: Payload): Response
  stageCharacter(project: string, asset: string): Response
  stageLibrary(id: string, project?: string): Response
  copyStageAsset(id: string, project: string, itemId: string): Response
  saveStage(id: string, payload: Payload): Response
  stageBackends(id: string): Response
  stageMaster(id: string, key: string): Response
  processMaster(id: string, key: string, action: string, data: Payload): Response
  stageHistory(id: string): Response
  restoreStage(id: string, version: string | number, payload: Payload): Response
  uploadStageAsset(projectId: string, file: File): Response
  saveStagePrefab(id: string, payload: Payload): Response
  deleteStagePrefab(id: string, item: string): Response
  renderStage(id: string, payload: Payload): Response
  controlStageRender(id: string, job: string, action: string): Response
  workbenchVoices(): Response
  workbenchVoicePreview(id: string, payload: Payload): Response
  workbenchVoiceUpload(id: string, file: File): Response
  workbench(episodeId: string): Response
  saveFilm(episodeId: string, revision: string | number, film: Payload): Response
  saveWorkbench(episodeId: string, payload: Payload): Response
  saveWorkbenchAppearances(episodeId: string, characterId: string, payload: Payload): Response
  workbenchRemoveBackground(episodeId: string, file: File): Response
  workbenchFilmAssets(episodeId: string): Response
  workbenchFilmExports(episodeId: string, scope?: string): Response
  uploadWorkbenchFilmAsset(episodeId: string, file: File, kind?: string): Response
  cancelWorkbenchMedia(episodeId: string, jobId: string): Response
  workbenchHistory(episodeId: string, scope: string): Response
  workbenchRevision(episodeId: string, id: string): Response
  saveWorkbenchRevision(episodeId: string, payload: Payload): Response
  restoreWorkbenchRevision(episodeId: string, id: string): Response
  previewShotImport(episodeId: string, file: File): Response
  importShots(episodeId: string, rows: Payload[]): Response
  copySegment(segmentId: string): Response
  createEpisode(projectId: string, title: string): Response
  renameProjectCast(projectId: string, id: string, name: string, description: string): Response
  projectCast(projectId: string): Response
  createProjectCast(projectId: string, payload: Payload): Response
  updateProjectCast(projectId: string, id: string, payload: Payload): Response
  deleteProjectCast(projectId: string, id: string): Response
  attachWorkbenchAsset(episodeId: string, payload: Payload): Response
  workbenchImageSource(episodeId: string, url: string): Response
  bindWorkbenchImage(episodeId: string, segmentId: string, payload: Payload): Response
  washShotFrame(segmentId: string, url: string): Response
  setFrameWashTag(mediaId: string, isWashed: boolean): Response
  workbenchMedia(episodeId: string, payload: Payload): Response
  applyWorkbenchMedia(episodeId: string, mediaId: string): Response
  cancelVideo(projectId: string, segmentId: string, videoId: string): Response
  assets(params?: Record<string, string>): Response
  profile(): Response
  updateProfile(payload: Payload): Response
  compshareH3Provider(): Response
  aiCredentials(): Response
  saveAiCredentials(payload: Payload): Response
  verifyAiCredentials(): Response
  setAiCredentialMode(enabled: boolean): Response
  deleteAiCredentials(): Response
  wallet(): Response
  walletTransactions(limit?: number): Response
  videoCostEstimate(payload: Payload): Response
  bootstrap(): Response
  projects(keyword?: string): Response
  projectCards(keyword?: string): Response
  projectNavigation(): Response
  project(projectId: string): Response
  episode(episodeId: string): Response
  shotVideoState(episodeId: string): Response
  createProject(payload: Payload): Response
  createComicProject(payload: Payload): Response
  comicOptions(): Response
  retryComicAnalysis(episodeId: string): Response
  updateProject(projectId: string, payload: Payload): Response
  deleteProject(projectId: string): Response
  saveScript(episodeId: string, content: string): Response
  analyzeScript(episodeId: string, payload: Payload): Response
  generateScript(episodeId: string, payload: Payload): Response
  generateStoryboard(episodeId: string, payload: Payload): Response
  reviewScriptCast(episodeId: string, payload: Payload): Response
  characters(options?: { latestOnly?: boolean }): Response
  createCharacter(payload: Payload): Response
  updateCharacter(characterId: string, payload: Payload): Response
  updateArkPresetPreview(characterId: string, payload: Payload): Response
  deleteCharacter(characterId: string): Response
  importArkPresetCharacter(payload: Payload): Response
  createCharacterVersion(characterId: string, payload: Payload): Response
  updateCharacterVersion(versionId: string, payload: Payload): Response
  generateCharacterView(versionId: string, view: string, projectId?: string): Response
  lockCharacterVersion(versionId: string, options?: { createVirtualAsset?: boolean }): Response
  createCharacterVirtualAsset(versionId: string): Response
  createAllCharacterVirtualAssets(): Response
  migrateCharacterVirtualAssets(): Response
  setCharacterArkAsset(versionId: string, payload: Payload): Response
  removeCharacterArkAsset(versionId: string): Response
  stylePresets(): Response
  styleLibrary(keyword?: string): Response
  createLibraryStyle(payload: Payload): Response
  updateLibraryStyle(styleId: string, payload: Payload): Response
  deleteLibraryStyle(styleId: string): Response
  createStyleVersion(styleId: string, payload: Payload): Response
  bindProjectStyle(projectId: string, styleVersionId: string): Response
  bindCast(projectId: string, castId: string, characterVersionId: string): Response
  generateCastCharacter(episodeId: string, castId: string, lookId?: string): Response
  createStyle(projectId: string, payload: Payload): Response
  updateStyle(styleId: string, payload: Payload): Response
  generateStyle(styleId: string): Response
  lockStyle(styleId: string): Response
  sceneLibrary(keyword?: string): Response
  createLibraryScene(payload: Payload): Response
  updateLibraryScene(sceneId: string, payload: Payload): Response
  deleteLibraryScene(sceneId: string): Response
  createSceneVersion(sceneId: string, payload: Payload): Response
  updateSceneVersion(versionId: string, payload: Payload): Response
  deleteSceneVersion(versionId: string): Response
  generateScene(versionId: string, options?: Payload): Response
  lockScene(versionId: string): Response
  previewProxy(url: string, signal?: AbortSignal): Response
  videoInfo(url: string): Response
  uploadMedia(file: File, assetType: string, projectId?: string): Response
  updateSegment(segmentId: string, payload: Payload): Response
  addSegmentCharacter(segmentId: string, projectCharacterId: string): Response
  removeSegmentCharacter(segmentId: string, projectCharacterId: string): Response
  bindSegmentScene(segmentId: string, sceneVersionId: string, mediaId?: string): Response
  bindEpisodeSegmentScenes(episodeId: string, segmentIds: string[], sceneVersionId: string, mediaId?: string): Response
  createSegment(episodeId: string, afterSegmentId?: string, durationSeconds?: number): Response
  deleteSegment(segmentId: string): Response
  reorderSegments(episodeId: string, segmentIds: string[], expectedOrder: string[]): Response
  mergeSegment(segmentId: string, direction: string): Response
  aiWriteSegments(episodeId: string, payload: Payload): Response
  agentChats(): Response
  submitAgentTask(payload: Payload): Response
  createAgentChat(context?: Payload): Response
  pollAgentChat(id: string, since?: string): Response
  agentChat(id: string): Response
  sendAgentMessage(id: string, payload: Payload): Response
  compactAgentChat(id: string): Response
  decideAgentAction(id: string, actionId: string, decision: string, retryToken?: string, referenceKey?: string, portraitIds?: string[]): Response
  generateStoryboards(episodeId: string): Response
  regenerateSegment(segmentId: string, chain?: boolean, payload?: Payload): Response
  approveFrame(segmentId: string): Response
  imageOptions(): Response
  videoOptions(): Response
  quickVideos(limit?: number): Response
  quickVideoConversation(options?: { limit?: number, cursor?: { created_at: string, id: string } }): Response
  quickVideoHistory(params?: Record<string, string>): Response
  generationHistory(params?: Record<string, string>): Response
  quickVideo(videoId: string): Response
  deleteQuickVideo(videoId: string): Response
  polishQuickVideo(payload: Payload, onEvent?: (event: Payload) => void): Response
  quickVideoPolishAudits(params?: Record<string, string>): Response
  generateQuickVideo(payload: Payload): Response
  generateVideo(segmentId: string, payload: Payload): Response
  previewVideoPrompt(segmentId: string, payload: Payload): Response
  optimizeVideoPrompt(segmentId: string, payload: Payload): Response
  generateCompshareH3Video(payload: H3Input): Response
  syncCompshareH3SegmentVideo(segmentId: string, task: VideoTakeRecord): Response
  selectContinuityFrame(segmentId: string, payload: Payload): Response
  continuityVideos(segmentId: string, options?: { projectId?: string, keyword?: string }): Response
  referenceVideos(segmentId: string, options?: { projectId?: string, keyword?: string }): Response
  selectReferenceVideoClip(segmentId: string, payload: Payload): Response
  updateSegmentVideoSettings(segmentId: string, payload: Payload): Response
  segmentVideoHistory(segmentId: string): Response
  saveVideoNote(segmentId: string, videoId: string, note: string): Response
  selectSegmentVideo(segmentId: string, videoId: string): Response
  interpolateSegmentVideo(segmentId: string, videoId: string, fps: number, historyOnly?: boolean): Response
  interpolateEpisodeVideos(episodeId: string, targets: TakeTarget[], fps: number): Response
  submitVideoUpscale(episodeId: string, payload: Payload): Response
  editSegmentVideo(segmentId: string, videoId: string, payload: Payload): Response
  video(videoId: string): Response
  job(jobId: string): Response
  exportStoryboardPreview(episodeId: string, settings: Payload): Response
  previewFilmExport(episodeId: string, film: Payload): Response
  createVideoExport(episodeId: string, film?: Payload): Response
  addFilmSubtitles(episodeId: string, exportId: string): Response
  episodeCovers(episodeId: string): Response
  generateEpisodeCover(episodeId: string, payload: Payload): Response
  exportManifest(episodeId: string): Response
}
