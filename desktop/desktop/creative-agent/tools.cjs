// @ts-check
/** @import * as T from '../services/types' */
const { projectAspectRatios, snake } = require('../domain.cjs')
const { estimateTokens } = require('../estimate-tokens.mjs')
const stageAssistant = require('../stage/assistant.cjs')

/** @type {Record<string, {label: string, fields: string, needs?: string}>} */
const tools = {
  stage3d: { label: '三维演播厅', fields: stageAssistant.fields, needs: 'shot' },
  list_projects: { label: '我的项目', fields: '无参数，读取已有项目' },
  create_project: { label: '新建项目', fields: '仅建项目档案；name=项目名，text=项目简介或想法（可空）' },
  create_story: { label: '创作剧本与分镜', fields: 'name=片名，text=创作简报，ratio=画幅（可空），duration=全片目标秒数（可空）' },
  import_script: { label: '导入剧本', fields: '用户要将现成稿件建成新项目；name=片名，scriptSource=message（可选 scriptStart、scriptEnd），ratio=画幅，duration=全片目标秒数（可空）' },
  set_project_aspect_ratio: { label: '修改项目画幅', fields: `ratio=${projectAspectRatios.join('、')} 中的一项`, needs: 'episode' },
  apply_script: { label: '应用剧本', fields: '新写或修订填 text=完整剧本；直接保存用户原文填 scriptSource=message，可选 scriptStart、scriptEnd；明确只保存时填 splitStoryboard=false', needs: 'episode' },
  storyboard: { label: '生成分镜', fields: 'text=分镜生成要求，只用于空的分镜列表', needs: 'episode' },
  remove_shots: { label: '移除分镜', fields: 'remove=要移除的原镜号数组。同步改其他镜头时加 updates=[{shot:原镜号,duration:修改后的整镜秒数或null,text:完整提示词，仅改时长可省略}]。只列明确移除或修改的镜头', needs: 'shot' },
  regroup_shots: { label: '调整分场', fields: 'splitBefore=从这些镜头开始新场的原镜号数组，mergeBefore=取消这些原场首、并入前场的原镜号数组。至少填一项，镜号均取调整前的工作台。其余分界保留，后续自动连续编号', needs: 'shot' },
  replace_storyboard: { label: '重做整集分镜', fields: 'shots=[{scene,location,time,duration,cast,framing,action,dialogue,effects,screenText}]，按新稿顺序列出全片所有镜头；shotCount=原稿指定的镜数（可空）；targetSeconds=原稿要求的精确总秒数（可空）；提供新稿时用 scriptSource=message 和原文边界 scriptStart、scriptEnd，或用 text 填自行创作的新稿', needs: 'episode' },
  insert_shots: { label: '插入分镜', fields: 'beforeShot 或 afterShot 二选一，填原镜头号，shots=[{text:单镜剧情、素材标记和逐句原对白,duration:整数秒,speakers:本镜说话人姓名或称谓数组，含临时出场人物}]。每镜按剧情节拍分配时长，由导演结合插入点前后成片设计机位。用户指定逐字插入现成分镜稿时填 verbatim=true', needs: 'episode' },
  apply_shot_prompt: { label: '应用镜头提示词', fields: 'shot=界面镜头号，duration=新稿整镜秒数，沿用时填 null。调优或重写选 mode=polish，text 只交代剧情目标和用户点名的约束，由导演查看实图和已有成片定稿。按指定改字、局部微调或原样保存选 mode=edit，text 为完整正文。把本镜改成独立起镜填 fromShot=false；改回与指定前镜接戏填 fromShot=镜头号', needs: 'shot' },
  revise_scene: { label: '更新整场分镜', fields: 'scene=工作台场次整数，shotCount=新稿总镜数，targetSeconds=本场总秒数，shots=[{shot:新镜号,duration:整数秒,text:完整提示词,scriptText:本镜剧本正文含对白，不重复镜号}]。已有镜头原样沿用提示词可用 useCurrent=true 代替 text。同步剧本时填 script={start:原剧本本场首行,until:原剧本下一场首行（末场为null）,heading:新场标题}，两行逐字引用，按剧情和镜号定位。仅改分镜省略 script', needs: 'episode' },
  rewrite_shot_prompts: { label: '批量改写提示词', fields: 'firstShot=起始镜号，lastShot=结束镜号或 end（到本集最后一镜）。shots=[{shot:界面镜头号,duration:新稿整镜秒数或 null,text:本镜完整提示词}]，范围内逐镜提交，保留原对白与素材标记，每镜正文最多 4000 字', needs: 'episode' },
  cast: { label: '整理角色设定', fields: 'text=从剧本批量提取角色，或整理已有角色、别名和造型的要求', needs: 'episode' },
  create_character: { label: '新建角色', fields: 'name=新角色档案名称，text=角色设定，默认建档并生成三视图，明确只建档时填 generateSheet=false；source=参考图来源，referenceUsage=参考图用于角色的哪部分（有图时填写）', needs: 'episode' },
  character: { label: '生成角色三视图', fields: 'name=项目角色的档案名称，castId=角色档案编号（可空），look=已有造型名称（可空），lookId=造型编号（可空），text=本次出图要求（可空）', needs: 'episode' },
  create_prop: { label: '生成道具图', fields: 'name=道具名，text=外形、材质、标识与视角。shots=引用的镜头号数组，单镜可用 shot，仅建道具时省略。source=参考图来源（可选），用户要求直接保存指定原图时填 useOriginal=true 和 source，免生图。重画已有道具填 propId，保留旧版', needs: 'episode' },
  bind_prop: { label: '绑定分镜道具', fields: 'propId=本集已有道具编号或 name=准确名称。shots=目标镜头号数组，单镜可用 shot，默认当前镜头。直接使用已有道具图', needs: 'shot' },
  scene: { label: '生成场景图', fields: 'name=场景名，text=空间、光线和画面要求，source=参考图来源（可空）；要把接受的结果追加到分镜图时填 shot=当前镜头号或 continueActionId=目标镜头的历史操作编号，二选一；单独出场景图可省略', needs: 'episode' },
  image: { label: '生成图片', fields: 'text=画面要求，ratio=16:9、9:16 或 1:1；为当前剧集制作封面时填 destination=episode_cover' },
  add_shot_image: { label: '添加原图', fields: 'shot=用户明确指定的镜头号，省略时用当前选中的镜头；source=要添加的已有图片来源（必填）', needs: 'shot' },
  shot_image: { label: '生成分镜图', fields: 'shot=当前镜头号，或 continueActionId=要续改的历史分镜操作编号，二选一；mode=generate 或 edit，save=append 或 replace，source=底图/参考图来源或 null，editReference=局部内容参考（可空），sceneReference=空间布局参考（可空），text=画面要求或要改的内容，characters=[{id:项目角色档案编号,name:本镜角色名}]，也可填无歧义的项目角色名', needs: 'shot' },
  video: { label: '生成视频', fields: 'shot=要制作的目标镜头号（可空），text=拍摄要求，duration=秒数（可空）。项目内默认由导演核对上一镜选用的成片。点名前镜填 fromShot=参考镜头号，要求沿用环境、场地或布景同时填 matchEnvironment=true。明确独立制作填 fromShot=false。仅明确要求从前镜末帧无缝续拍时填 matchTail=true。用户指定的视频模型和清晰度用 modelName、resolution。试拍对比或保留当前采用版时填 candidateOnly=true，单次生成后审看，等待用户决定是否采用。' },
  inspect_shot_appearance: { label: '审看镜头', fields: 'shot=镜头号，version=要检查的成片版本数字，默认当前采用版本。核对定装、场景、光影、受力、焦点和表演。', needs: 'shot' },
  post_shot: { label: '制作后期版', fields: 'shot=镜头号，version=来源版本数字，默认采用版，text=对已有视频的后期要求。按实际画面调冷暖、反差、高光柔化、水光、局部压暗和虚化，按关键帧移焦、保护肤色和纹理。仅当用户指定蓝光转场及确切帧范围时另用 lightCut={startFrame,endFrame}，从0计，含起点不含终点，2帧至半秒，用两侧画面和蓝光替换区间，单独执行。本机另存候选版，保留原剪辑。', needs: 'shot' },
  edit_film: { label: '精剪成片', fields: '用已有素材按剪辑表或自然语言重剪时间线、调色、配音轨、字幕、导出审片。仅改全局调整图层用 adjustmentOnly=true，versionName=版本名，adjustment={enabled,stock:16mm/35mm/65mm,saturation:-100到100,sharpness:-100到100,opacity:0到100,grain:0到100,scratches:0到100,dust:0到100,flicker:0到5,replace:布尔}，数值为百分数。全程原速填 originalSpeed=true，贯穿配乐填 continuousMusic=true，下黑边字幕填 captionDesign=letterbox，题字放上黑边时再填 titleInMatte=true。精剪自动核对对白时长、按混音对齐字幕、检查遮幅与可读性，关键缺陷须返修复审。仅审查现有成片时填 reviewOnly=true，视听审查原声与完整混音，不写入剪辑。text=补充上下文，用户本轮原文会完整传入。firstShot、lastShot=使用的原分镜范围（界面镜号），可省略。使用项目配乐默认不联网，明确要从音乐库选新曲时 musicQuery 填简短英文检索词。', needs:'shot' },
  produce_film: { label: '制作成片', fields: 'scope=scene（scene 填整数场号）、range（firstShot 和 lastShot 填起止镜头号）或 episode。episode 默认从待拍镜头续做，明确要求改动已有版本才填 rework=true。reviewFrom=起始镜号，之前沿用。跨镜指定同一实景时 sceneSourceShot=已采用的地点来源镜头号。需要改剧情、缩时或重拍时用 shotEdits=[{shot:镜头号,duration:目标整数秒,prompt:改后本镜完整剧情、出镜项目名、逐句原对白，每句单列}]。指定从这镜已有成片先审再用时在该条改稿加 version=实际数字版本。跨越空间、有已采用的到达地镜头时加 destinationShot=该镜号，取其实拍环境作落幅参考。只需补拍尾段时同条加 pickup={version:保留开头的实拍版本,start:原片入点秒,cut:原片剪出秒,seconds:补拍原片整数秒,prompt:仅尾段补拍内容}，将保留原片区间与新拍尾部按本镜目标时长剪合后审片。同场补拍默认从 pickup.version 的保留区间取场景参考；只有需要其他地点的实拍参考时才填写 destinationShot。不要填写同层 version；pickup.seconds 须覆盖目标时长减去保留区间。已有实拍尾段可在 pickup 加 tailVersion=本镜已有版本号，此时使用现有素材剪合。版本和剪辑指令只写在结构化参数，镜稿正文只写画面和声音；用户明确要改对白才填 changeDialogue=true。text=剧情和交付要求，modelName=模型编号，resolution=清晰度，maxRetakes=每镜追加重拍上限（0 至 2，用户明确给出次数才填，云端默认 0，本地默认 1）', needs: 'shot' },
  add_scene_title: { label: '添加场景题字', fields: 'shot=镜头号（当前镜头可省略），text=画面上显示的文字。按短片剪辑自动定位，左下角淡入淡出', needs: 'shot' },
  edit_scene_title: { label: '修改场景题字', fields: 'shot=镜头号，text=改后完整文字，original=要修改的原题字（多条时指定）。保留时间和样式', needs: 'shot' },
  delete_scene_title: { label: '删除场景题字', fields: 'shot=镜头号，original=要删除的原题字（多条时指定）。仅移除该镜的场景题字', needs: 'shot' },
  score_film: { label: '自动配乐与音效', fields: 'mode=both（配乐和音效）、music（BGM）或 effects（音效），captions=add（同时添加原声字幕）/align（同时对齐）/none（默认）。musicForm=continuous（默认整首）/sections（明确分段或指定起止时）。text 仅写用户提出的声音要求', needs: 'episode' },
  transcribe_subtitles: { label: '添加原声字幕', fields: '无需参数。识别本集当前剪辑原声，直接写入可编辑字幕轨，保留已有字幕', needs: 'episode' },
  align_subtitles: { label: '对齐原声字幕', fields: '无需参数。按当前剪辑原声逐条校准已有对白字幕的起止时间，保留文字和样式', needs: 'episode' },
  list_subtitles: { label: '查看成片字幕', fields: 'cueNumbers=字幕编号的整数数组（可空），startSeconds/endSeconds=按成片秒数筛选（可空）', needs: 'episode' },
  edit_subtitles: { label: '编辑成片字幕', fields: 'edits=[{operation:add|update|delete,cue:原字幕编号,startSeconds:开始秒数,endSeconds:结束秒数,text:字幕}]；新增须给起止和文字，修改只填要改的字段，删除只填编号', needs: 'episode' },
}

const submissionLabels = {
  produce_film: tools.produce_film.label,
  create_story: '创作剧本与分镜',
  import_script: '导入剧本',
  comic: '漫画转漫剧',
  quick_video: '生成短视频',
  polish_prompt: '优化视频提示词',
}

const activeStates = new Set(['PENDING', 'QUEUED', 'RUNNING', 'SUBMITTED', 'SUBMITTING'])
const workspaceChanged = '工作区内容已更新，请在对话中重新提出要求'
const sceneTitleTools = ['add_scene_title', 'edit_scene_title', 'delete_scene_title']
const timelineSubtitleTools = ['transcribe_subtitles', 'align_subtitles']
const shotTools = new Set(['apply_shot_prompt', 'shot_image', 'video', 'scene'])
const recentMessageCount = 10
const summaryBatchSize = 24
const maxSummaryLength = 3600
const defaultContextWindow = 128000
const scriptLimit = 100000

const limit = /** @param {unknown} value @param {number} length */ (value, length) => (typeof value === 'string' ? value.trim().slice(0, length) : '')

/** @param {{hasEpisode: boolean, hasSegments: boolean}} input */
function availableToolEntries({ hasEpisode, hasSegments }) {
  return Object.entries(tools)
    .filter(([, tool]) => tool.needs !== 'episode' || hasEpisode)
    .filter(([, tool]) => tool.needs !== 'shot' || hasSegments)
    .filter(([key]) => (key === 'storyboard'
      ? !hasSegments
      : !['insert_shots', 'rewrite_shot_prompts', 'revise_scene'].includes(key) || hasSegments))
}

/** @param {T.Action[]} actions @param {T.Action} action */
function precedingShotPrompt(actions, action) {
  if (action.tool !== 'video' || !action.segmentId || !action.episodeId) return
  const index = actions.findIndex(item => item.id === action.id)
  if (index <= 0) return
  return actions.slice(0, index).findLast(item => item.tool === 'apply_shot_prompt'
    && item.episodeId === action.episodeId && item.segmentId === action.segmentId)
}

/** @param {T.Shot} shot @param {T.Input} selection @param {boolean} independent @param {string} [provider] */
function shotVideoInputs(shot, selection, independent, provider) {
  const settings = { ...snake(shot.video_settings_json), ...snake(selection) }
  // An independent opening drops the previous shot, not manually selected stills from earlier shots.
  const frames = settings.previous_frame_asset_ids
  const selected = independent && settings.continuity_mode === 'REFERENCE' && settings.use_previous_tail !== false
    && Array.isArray(settings.previous_frames) && Array.isArray(frames)
    ? frames.filter(id => settings.previous_frames.some(/** @param {T.Input} frame */ frame => frame?.id === id
      && frame.sourceSegmentId && frame.sourceSegmentIndex > 0 && frame.sourceSegmentIndex < shot.segment_index - 1))
    : []
  /** @type {Record<string, any>} */
  const inputs = {
    ...(provider === 'vgenv' && { deoil: settings.deoil }),
    ...(provider === 'vgenv' && settings.combat_enhancement && {
      combatEnhancement: true, motionSpeed: settings.motion_speed ?? 3,
    }),
    useCurrentFrame: settings.use_current_frame,
    useSceneReference: settings.use_scene_reference,
    useCharacterReferences: settings.use_character_references,
    shotImageReferenceIds: settings.shot_image_reference_ids,
    customReferenceAssetId: settings.custom_reference_asset_id,
    videoReferenceAssetId: settings.video_reference_asset_id,
    previousFrameAssetIds: independent ? selected : frames,
    generateAudio: settings.generate_audio,
    referenceAudioUrls: settings.reference_audio_urls,
    seed: settings.seed,
  }
  if (settings.continuity_mode === 'STRICT_FIRST_FRAME' && settings.first_frame_url && !(independent && settings.first_frame_key?.startsWith('previous'))) {
    inputs.firstFrameUrl = settings.first_frame_url
    inputs.firstFrameInput = { url: inputs.firstFrameUrl, sourceKey: settings.first_frame_key }
    inputs.lastFrameUrl = settings.last_frame_url || ''
    inputs.shotImageReferenceIds = []
    inputs.referenceAudioUrls = []
  }
  return Object.fromEntries(Object.entries(inputs).filter(([, value]) => value != null))
}

const normalizeShotNumber = /** @param {unknown} value */ (value) => String(value ?? '').normalize('NFKC').trim().replace(/\s*[-‐‑‒–—−]\s*/g, '-')

/** @param {string} model */
function contextWindowFor(model) {
  const name = typeof model === 'string' ? model.toLowerCase() : ''
  if (!name) return defaultContextWindow
  if (name.includes('claude')) return 200000
  if (name.includes('gemini')) return 1000000
  if (name.includes('gpt-3.5')) return 16385
  if (/\b32k\b/.test(name)) return 32768
  return defaultContextWindow
}

module.exports = {
  tools,
  submissionLabels,
  activeStates,
  workspaceChanged,
  precedingShotPrompt,
  shotTools,
  sceneTitleTools,
  timelineSubtitleTools,
  recentMessageCount,
  summaryBatchSize,
  maxSummaryLength,
  defaultContextWindow,
  scriptLimit,
  limit,
  availableToolEntries,
  shotVideoInputs,
  normalizeShotNumber,
  estimateTokens,
  contextWindowFor,
}
