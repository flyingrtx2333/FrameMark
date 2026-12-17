import { vgenvResolutions, vgenvUpscaleSource } from '../../desktop/vgenv-model.mjs'

const STATUS_LABELS = {
  DRAFT: '草稿',
  ANALYZED: '已分析',
  APPROVED: '已确认',
  STALE: '需更新',
  LOCKED: '已锁定',
  MATCHED: '已匹配',
  UNMATCHED: '未匹配',
  AMBIGUOUS: '待确认',
  PENDING: '排队中',
  SUBMITTING: '正在提交',
  QUEUED: '已进入队列',
  RUNNING: '处理中',
  GENERATING: '生成中',
  READY: '已生成',
  FAILED: '失败',
  CANCELLED: '已取消',
  SUCCEEDED: '已完成',
}

const VIDEO_MODEL_ICONS = new Map([
  ['FrameMark-H3-Q3', 'monitor'],
  ['MiniMax-H3', 'cloud'],
  ['AutoDL-MiniMax-H3', 'server'],
  ['local-h3', 'monitor'],
  ['compshare', 'cloud'],
  ['autodl', 'server'],
  ['vgenv', 'play'],
])

const VIDEO_PROVIDER_LOGOS = new Map([
  ['h3-split', '/provider-logos/comfyui.png'],
  ['h3-single', '/provider-logos/comfyui.png'],
  ['local-h3', '/provider-logos/comfyui.png'],
  ['compshare', '/provider-logos/compshare.png'],
  ['autodl', '/provider-logos/autodl.png'],
  ['vgenv', '/provider-logos/vgenv.png'],
  ['ark', '/provider-logos/ark.png'],
])
const VIDEO_MODEL_PROVIDERS = new Map([
  ['FrameMark-H3-Q3', 'local-h3'],
  ['MiniMax-H3', 'compshare'],
  ['AutoDL-MiniMax-H3', 'autodl'],
  ['vgenv-base', 'vgenv'],
])

export function videoProviderLogo(provider) {
  return VIDEO_PROVIDER_LOGOS.get(provider)
}

export function videoModelLogo(model) {
  return videoProviderLogo(model?.provider_key) || videoProviderLogo(VIDEO_MODEL_PROVIDERS.get(model?.model_name))
}

export function videoModelIcon(model) {
  return VIDEO_MODEL_ICONS.get(model?.model_name) || VIDEO_MODEL_ICONS.get(model?.provider_key) || 'play'
}

export function videoModelOption(model) {
  return { value: model.model_name, label: model.display_name || model.model_name, logo: videoModelLogo(model), icon: videoModelIcon(model) }
}

export function videoResolutionOptions(model) {
  const enabled = model?.resolutions || []
  const vgenv = model?.provider_key === 'vgenv'
  return (vgenv ? vgenvResolutions() : enabled).map(value => {
    const label = value.toUpperCase()
    const source = vgenv && vgenvUpscaleSource(value)
    if (!source) return { value, label }
    const disabled = !enabled.includes(value)
    const detail = disabled ? '需切换档位' : source.toUpperCase() + ' ×2'
    return { value, label, disabled, menuLabel: label + ' · ' + detail }
  })
}

const ROLE_LABELS = {
  PROTAGONIST: '主角',
  MAJOR: '主要角色',
  SUPPORTING: '次要角色',
  EXTRA: '群演',
}

const JOB_LABELS = {
  SCRIPT_GENERATE: '剧本创作',
  STORYBOARD_GENERATE: 'AI 分镜生成',
  CAST_ANALYSIS: '角色设定调整',
  CHARACTER_IMAGE: '角色设定图',
  SCRIPT_ANALYZE: '剧本分析',
  SCRIPT_CREATE: '剧本创作',
  SEGMENT_AI_WRITE: 'AI 编剧',
  CHARACTER_REFERENCE: '角色参考图',
  CHARACTER_FROM_SCRIPT: '剧本角色生成',
  CHARACTER_VIRTUAL_ASSET: '私域素材入库',
  STYLE_REFERENCE: '风格参考图',
  SCENE_REFERENCE: '场景参考图',
  STORYBOARD_FIRST_FRAME: '分镜首帧',
  STORYBOARD_FIRST_FRAMES: '分镜帧生成',
  VIDEO_EXPORT: '视频合并',
  STAGE_RENDER: '三维渲染',
  VIDEO_UPSCALE: '视频超分',
  COMIC_ANALYSIS: '漫画解析',
  EPISODE_COVER: '封面生成',
}

const STYLE_LABELS = {
  'cinematic-realism': '电影写实',
  'snapshot-realism': '现实级写实',
  'urban-realism': '国产都市写实',
  'suspense-noir': '悬疑冷调',
  'chinese-period': '东方古装电影',
  'wuxia-realism': '武侠江湖写实',
  'japanese-life': '日式生活自然',
  'anime-cinematic': '动画电影',
  'chinese-animation': '国漫电影',
  'retro-comic': '复古漫画电影',
  'stylized-3d': '3D 动画电影',
  'clay-3d': '定格粘土动画',
  'neo-noir': '新黑色电影',
  'anime-cel-modern': '现代赛璐璐',
  'anime-retro-cel': '90 年代赛璐璐',
  'anime-shonen-action': '热血动作日漫',
  'anime-ninja-shonen': '忍者热血番',
  'anime-shojo-romance': '少女漫画风',
  'anime-slice-of-life': '日常系动画',
  'anime-mecha-cel': '手绘机甲动画',
  'anime-urban-thriller': '都市悬疑日漫',
  'manga-monochrome': '黑白网点漫画',
  'ink-wash-2d': '国风水墨动画',
  'gongbi-2d': '国风工笔动画',
  'watercolor-storybook': '水彩绘本动画',
  'western-flat-animation': '欧美平涂动画',
  'pixel-animation': '像素动画',
  'chinese-semi-real-3d': '国漫半写实 3D',
  'photoreal-cg-3d': '电影写实 CG',
  'chibi-toy-3d': 'Q 版玩具 3D',
  'cel-shaded-3d': '三渲二动画',
  'low-poly-3d': '低多边形 3D',
  'felt-stop-motion-3d': '毛毡定格动画',
  'puppet-stop-motion-3d': '木偶定格动画',
  'paper-diorama-3d': '立体纸艺动画',
}

export function statusLabel(value) {
  return STATUS_LABELS[String(value || '').toUpperCase()] || value || '未知状态'
}

export function roleLabel(value) {
  return ROLE_LABELS[String(value || '').toUpperCase()] || value || '未分类'
}

export function jobLabel(value) {
  return JOB_LABELS[String(value || '').toUpperCase()] || 'AI 任务'
}

export function styleLabel(value) {
  return STYLE_LABELS[value] || value || '未选择'
}

export function roundSeconds(value) {
  return Math.round((Number(value) || 0) * 100) / 100 || 0
}

export function formatSeconds(value) {
  return roundSeconds(value).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')
}
