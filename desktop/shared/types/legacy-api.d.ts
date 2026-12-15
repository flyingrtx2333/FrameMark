// 旧服务的兼容入口。本机没有对应处理器，只声明调用方实际用到的字段。
// 缺少可核实的返回结构时，调用方必须先检查响应。
import type { ShotImport } from './workbench'

export interface LegacyAuth {
  register(payload: {phone?:string, sms_code?:string, user_name?:string, password?:string}): Promise<unknown>
  resetPassword(newPassword: string): Promise<void>
  storyMcpTokens(): Promise<unknown>
  createStoryMcpToken(payload: {name?:string, expiresInDays?:number}): Promise<unknown>
  storyMcpTokenSecret(tokenId: string): Promise<unknown>
  updateStoryMcpTokenExpiry(tokenId: string, expiresInDays: number): Promise<unknown>
  revokeStoryMcpToken(tokenId: string): Promise<void>
}

export interface LegacyEditing {
  cancelWorkbenchMedia(episodeId: string, jobId: string): Promise<void>
  previewShotImport(episodeId: string, file: File): Promise<{rows:ShotImport[]}>
  importShots(episodeId: string, rows: ShotImport[]): Promise<{undoRevisionId:string}>
  exportManifest(episodeId: string): Promise<unknown>
}

export interface LegacyAssets {
  applyWorkbenchMedia(episodeId: string, mediaId: string): Promise<void>
  importArkPresetCharacter(payload: {
    name:string, aliases:string[], description:string, roleType:string,
    assetId:string, previewUrl:string, confirmAvailable:boolean
  }): Promise<void>
  createStyle(projectId: string, payload: {name?:string, description?:string, prompt?:string}): Promise<unknown>
}

export interface LegacyGeneration {
  polishQuickVideo(payload: {prompt:string}, onEvent?: (event: Record<string,unknown>) => void): Promise<unknown>
  quickVideoPolishAudits(params?: Record<string,string>): Promise<unknown>
}
