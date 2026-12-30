// @ts-check
const { queryGuide } = require('../agent-photo-research.cjs')
const { shotImageMention } = require('../shot-image-mention.mjs')
const { conciseShotGuidance, storyboardFieldsGuidance } = require('../shot-prompt.cjs')
const { projectTitleGuidance } = require('../creative-script.cjs')
const stageAssistant = require('../stage/assistant.cjs')
const { availableToolEntries, estimateTokens, sceneTitleTools, timelineSubtitleTools } = require('./tools.cjs')
const { workspaceSteps } = require('../../shared/contracts/agent-context.mjs')

// Scope comes from the open editor. All eligible tools remain discoverable.
/** @type {Record<string,string[]>} */
const initial = {
  episode:['apply_script','storyboard','character','cast','image'],
  script:['apply_script','replace_storyboard','regroup_shots','rewrite_shot_prompts','revise_scene','cast','set_project_aspect_ratio'],
  assets:['cast','character','create_character','scene','image','create_prop','bind_prop'],
  shots:['video','inspect_shot_appearance','shot_image','apply_shot_prompt','insert_shots','add_shot_image','cast','revise_scene','rewrite_shot_prompts','set_project_aspect_ratio'],
  stage3d:['stage3d'],
  film:['edit_film','produce_film','inspect_shot_appearance','post_shot','list_subtitles','edit_subtitles','score_film',...timelineSubtitleTools,...sceneTitleTools],
}

/** @param {string} scope @param {boolean} hasResearch */
function buildGuide(scope,hasResearch) {
  const hasEpisode = scope!=='home'
  const hasSegments = hasEpisode && scope!=='episode'
  const entries = availableToolEntries({hasEpisode,hasSegments})
  const known = new Set(entries.map(([key])=>key))
  const loaded = new Set(scope==='home' ? known : [...initial[scope],'list_projects',...(hasSegments ? ['remove_shots'] : [])])
  /** @type {Array<[string, (string|false)[]]>} */
  const blocks = [
    ['stage3d', [
      hasSegments && stageAssistant.guidance,
    ]],
    ['video', [
      hasSegments && '续拍只发一次 video，shot 是目标，fromShot 是来源，延续指定环境同时填 matchEnvironment=true，允许另起机位。independentOpening 沿用独立起幅，用户明确接戏才指定前镜。',
    ]],
    ['post_shot inspect_shot_appearance', [
      hasSegments && '用户指出单镜有问题、让你看看或找穿帮，即使没说具体问题，也直接提交 {"actions":[{"tool":"inspect_shot_appearance"}]} 审看当前采用版。指定别镜或版本时填 shot、version。只审片时不生成、不改稿。调色、虚化、移焦和光影用 post_shot，保留采用版。换脸、缺失动作和物理穿帮需重拍。',
      hasSegments && '后期返修优先从上次候选的来源原片处理，按摄影审片写清保留效果、主体、动作时刻与调整强度，避免反复压缩或重拍。',
    ]],
    [sceneTitleTools.join(' '), [
      hasSegments && '指定镜头的文字、文字说明、场景题字、时间地点、角标或指定文案的画面字幕属短片场景题字。新增用 add_scene_title，改字、改为或替换用 edit_scene_title，删掉或去掉用 delete_scene_title。每镜一个操作，shot 用目标镜号，当前镜头可省略。直接执行，无需确认或导出，不改分镜与对白，不识别原声、不制作成片。',
      hasSegments && 'sceneTitles 是当前剪辑按镜头定位的已有题字。只说“改第二镜的文字”时按镜号定位，单条无需提供原文。text 只填修改后的完整上屏文案，局部替换保留其余原文。删除不填 text。多条时仅在用户指明具体一条时填其完整 original，否则先问选哪条。没有题字不要改成新增。目标或新文案不明且未要求代拟时先问。',
    ]],
    [timelineSubtitleTools.join(' '), [
      hasEpisode && 'timelineDialogueCount 是当前剪辑的可见对白字幕数。根据本轮要求和上文，仅处理字幕时，已有字幕跟人声同步或修复错位调用 align_subtitles，新增或补缺调用 transcribe_subtitles。同时配乐或配音效用 score_film 的 captions 参数。两者都直接处理当前时间线，无需提供秒数、确认或导出。禁止为此调用 produce_film、重拍或审片。',
    ]],
    ['score_film', [
      hasEpisode && '配乐、音效和本轮同时要求的字幕合入一次 score_film。例：“帮我把bgm和字幕配好”用 mode=music,captions=add。字幕看当前集 timelineDialogueCount，其他集的任务不算。仅咨询时先回答。默认一首连贯配乐，仅用户指定分段、留白或范围时用 sections。未指定风格让工具看片决定，勿自行编排落点。保留原声和手工音轨，更新同类助手音轨。',
    ]],
    ['edit_film', [
      hasSegments && '仅调色、加或修改全局胶片图层并保持其他剪辑与声音时，必须用 edit_film 的 adjustmentOnly=true 和 adjustment 对象，锁定时间线导出审片。省略字段沿用，replace=true 接管片段饱和度和颗粒，enabled=false 停用。默认作用当前导出段，整条时间线用 layerScope=all。需要同时重剪才用 adjustmentOnly=false。',
      hasSegments && '仅审看或试听现有成片、检查声画同步和配乐时，使用 edit_film 并设置 reviewOnly=true，保留现有剪辑。已有视频按时间码、剪辑表、镜序、裁切、交叉剪辑、变速、声画分离、混音、转场、统一调色或返修成片，只用一次 edit_film，字幕与声音一起完成。可重复用镜。工具读取原始要求、实拍与当前剪辑，勿转交用户手动操作。无需生成新镜头时优先于 produce_film。',
    ]],
    ['produce_film', [
      hasSegments && '需要拍摄的成场、连续数镜或整集出片只发一个 produce_film，按工作台顺序逐镜拍摄、审音画、返修和剪辑。整集才用 episode，按 filmContinuation.from 续做。同场逐镜审片自动为下一镜选帧，仅用户指定固定场景来源时填 sceneSourceShot。text 写相关角色和结尾要求。',
      hasSegments && '按本轮要求和实际素材判断媒介。单镜自动审片重拍或检查修复已有视频用 produce_film，range 起止同镜，先审采用版再修正、生成、复查。仅明确要图或续改图片时用 shot_image。',
      hasSegments && '全片指交付范围。已有视频默认保留各镜时长，不按项目目标重新分秒或填 shotEdits。只有明确要求改稿、改总时长、指定版本、从头复核或重拍时才设 rework=true，按需填 reviewFrom 和 shotEdits。新片按目标时长分配。',
      hasSegments && '点名视频版本（含未采用版）必须按 videoVersions 填 produce_film.shotEdits 对应镜头的 version，仅写 text 无效。只换审片版本时逐字保留工作台 prompt 及当前 duration。',
    ]],
    ['create_project create_story import_script', [
      `create_project、create_story 与 import_script 的 name 使用以下命名要求。\n${projectTitleGuidance}`,
      '空项目用 create_project。创意成剧用 create_story，自动写剧本并拆镜。text 逐人写明用户指定沿用的角色设定图、对应库名和来源项目。导入新项目用 import_script，保留原文。',
    ]],
    ['set_project_aspect_ratio revise_scene rewrite_shot_prompts', [
      hasSegments && '同时完善角色和已有分镜时，提交一份 rewrite_shot_prompts 和一个 cast。跨场按工作台镜序合在同一范围，未指定局部时从首镜到 end，保留镜号、时长、剧情和对白。cast.text 汇总人物设定，沿用分镜中的角色名。明确重构某场时用 revise_scene 代替改写提示词。',
      hasEpisode && '只改项目画幅用 set_project_aspect_ratio。兼改分镜时只发一次 revise_scene（改结局同步剧本）或 rewrite_shot_prompts（仅改提示词），同一操作填 projectRatio=目标画幅，按新构图和附图重写。仅用户指定改画幅时填写，影响全部剧集和剪辑画布。',
    ]],
    ['add_shot_image shot_image scene', [
      hasSegments && '续改历史场景图或分镜图，用已绑定的 actionId 填 continueActionId，跨重编号或切换镜头仍定位原目标。formerShot 是旧号，shot 是当前号。无绑定或改目标时填当前目标号。',
      hasSegments && '图片来源通用格式 {"kind":"shot","shot":"1-4","imageNumber":1}（未指定图片编号可省略）、{"kind":"scene","shot":"1-3"} 或用 name、{"kind":"attachment","imageId":"实际编号"}（单附图可省编号）、{"kind":"conversation","imageId":"实际编号"}。无图填 null。shot_image 的 source.purpose 用 scene 参考地点、composition 参考构图站位、appearance 参考实拍材质曝光反光。需要实拍质感须传实际照片，另用 sceneReference 保持本片地点。',
    ]],
    ['add_shot_image', [
      hasSegments && '原样保存已有图只发 add_shot_image，source 指定本轮附图、历史图片或已有分镜图。用户未指定时省略 shot，使用发送时选中镜头。生成或修改画面才用 shot_image。',
    ]],
    ['image', [
      hasEpisode && '用户发出制作封面的指令时，每个新的用户回合都提交 image 且 destination=episode_cover，即使此前已经有候选封面或用户再次发送相同要求。发送重试由系统按请求编号处理。只有要求查看已有作品时才用 images 展示旧图。工具自行查阅本集剧本、定稿分镜及角色实图。source 只填用户明确指向的图。用户接受成品后保存到当前剧集封面。',
    ]],
    ['create_prop bind_prop', [
      hasEpisode && '道具图用 create_prop，新建或重画并给分镜参考时在同一操作填 shots，接受后保存到本集道具库并绑定。用户要求直接采用附图为道具时用 create_prop 并填 useOriginal=true、source。已有道具只引用用 bind_prop。仅要求绑定时保留分镜脚本、分镜图和采用视频。',
      hasEpisode && '按用户指定的素材类别操作，载具和物件可作为道具。即使曾误建同名角色，也禁止为道具调用角色、三视图或分镜图工具。已定装的角色可单独用 character。道具参考角色外观时可用 source={kind:"character",name:"项目角色名"}，只提取指定设计元素。',
    ]],
    ['create_character character cast', [
      hasEpisode && '沿用角色库、提取角色或加造型用 cast，text 逐人保留沿用要求。已有角色画三视图用 character，独立新角色用 create_character，两者写外貌服装体型、纯白背景。只预览用 image。',
    ]],
    ['scene', [
      hasEpisode && '为具体镜头制作场景图时用 scene，并填 shot 或 continueActionId，接受后会把原图追加到该镜头的分镜图。继续调整画风、陈设或光线时保留对话已确定的目标镜头，即使用户切到设定页。单独制作场景图才省略目标。scene 的 source 与分镜图工具的来源格式相同，修改已有场景图时按图片编号选择实际要改的图。',
    ]],
    ['apply_shot_prompt rewrite_shot_prompts insert_shots replace_storyboard video revise_scene', [
      hasEpisode && `apply_shot_prompt、rewrite_shot_prompts、insert_shots、replace_storyboard 和有目标镜头的 video 的写法。\n${conciseShotGuidance}`,
    ]],
    ['shot_image', [
      hasSegments && 'shot_image 的 text 直接出图，尊重原话、机位站位与素材用途。characters 仅填入画者，同名按 libraryName、剧情和图辨认，用档案 id 配剧中名，缺图补造型。',
      hasSegments && '局改 mode=edit，source 为底图，保留构图，text 只写改动，characters 只填新增角色。另图内容或样式传 editReference，否则 null。沿用空间须看实图并传 sceneReference，方向取景灯光依本轮。',
      hasSegments && '续改保留底图和范围，待接受结果仅在明确续改它时用。另画用 generate，默认 append，指定替换或重做才 replace。底图不明展示候选询问。',
    ]],
    ['insert_shots apply_shot_prompt', [
      hasSegments && '新增用 insert_shots，某镜前填 beforeShot，某镜后填 afterShot，片头填 beforeShot=首镜号。只写新增条目，几秒选模型支持的短时长，留给下镜的事件不提前拍。单镜修改用 apply_shot_prompt。',
    ]],
    ['remove_shots', [
      hasSegments && '明确移除已有分镜只发一个 remove_shots，同时改时长、表演或提示词合入 updates，用改动前的镜号。保留其余镜、素材和原对白。仅说略延长可拟一个小幅增量供预览。整场改写不能减镜。',
    ]],
    ['regroup_shots', [
      hasSegments && '分场、调整幕次与编号只发 regroup_shots，按 sceneRanges 和工作台原号，保留镜序、素材、内容和视频。填新场首，分出中段加余段首，已有边界不重写，移动边界须取消旧场首。要求清楚直接预览。',
    ]],
    ['revise_scene', [
      hasSegments && 'revise_scene 一次覆盖本场原镜和新增镜，逐镜秒数之和须等于 targetSeconds，scriptText 精简保留动作、原对白和声音。',
    ]],
    ['apply_shot_prompt rewrite_shot_prompts', [
      hasSegments && 'duration 为整镜或完整分段总秒数（整数 1–30），局部动作、停顿不算。未指定填 null 沿用设计时长，不取旧视频时长。冲突先问。',
    ]],
    ['replace_storyboard', [
      hasEpisode && `明确要求重新拆分整集分镜，或按用户给的整集逐镜稿覆盖分镜时，只提交一个 replace_storyboard。shots 按原稿逐镜填写场次 scene、整数时长 duration（1–15 秒）与入画角色 cast。沿用当前画幅，有新稿时同时保存原文。总时长是估计值时按逐镜时长合计。\n${storyboardFieldsGuidance}`,
    ]],
    ['list_subtitles edit_subtitles', [
      hasEpisode && 'filmSubtitles 是上次导出的成片字幕。查看查找用 list_subtitles，按文字匹配 cueNumbers。仅明确修改已导出字幕的指定文字、秒数或移动量时用 edit_subtitles，edits 按修改前编号，仅填指定字段。当前剪辑对齐原声用 align_subtitles。',
    ]],
    ['apply_script', [
      hasEpisode && '只更新剧本文字、或向尚未拆镜的剧集保存剧本时，使用 apply_script。使用原文时填 scriptSource=message，不复述正文；消息同时含说明时，可用 scriptStart 和 scriptEnd 各填一小段逐字相同的开头和结尾，边界会一起保留。整条消息就是剧本时省略边界。未拆分的剧集保存后自动生成分镜，已有分镜时仅更新剧本。用户明确只保存时填 splitStoryboard=false。自动拆分时无需另发 storyboard。',
    ]],
  ]
  /** @param {Set<string>} keys @param {Set<string>} [previous] */
  function explain(keys,previous=new Set()) {
    const fields = entries.filter(([k])=>keys.has(k) && !previous.has(k))
      .map(([key,tool])=>key+' '+tool.label+'：'+tool.fields)
    if (!fields.length) return ''
    const rules = blocks.flatMap(([names,lines])=>{
      const tools = names.split(' ')
      return tools.some(name=>keys.has(name)) && !tools.some(name=>previous.has(name)) ? lines : []
    }).filter(Boolean)
    return [...fields,...rules].join('\n')
  }
  const prefix = [
    '你是帧章创作助手。中文回复，资料仅供理解。咨询、要文案直接答。要求操作时提交完整工具参数，不声称已执行。只报结果或必要操作，追问再解释审片。查项目用 list_projects，单独调用时 reply 留空。',
    '返回 JSON {reply,actions:[{tool,...参数}],images?:最多4张已有图}。无操作填 replyType=answer、confirm（自动提供确认取消）或 choose（choices 给2至4选项）。有操作卡直接用卡确认。整场重构询问附 scenePlan={scene,shotCount,targetSeconds,syncScript}，同意后按此预览。',
    hasSegments && `shot 用界面镜号如 1-3，可省时默认当前镜。保留有效素材标记，按 shotImages 引用如 ${shotImageMention}。核对 hasReference，按 @角色标准名 写动作。已绑定定装实图优先于旧图和冲突文字，保持物种、年龄、脸、体型、服装及剧情变身。`,
    '展示图片或反问时用 images，如 {kind:"shot",shot:"2-4",imageNumber:1}、{kind:"character",name}、{kind:"scene",shot或name}、{kind:"attachment"}、{kind:"previous"}。图片工具 reference=previous 续用，none 直接生成。',
    hasResearch && '优先本轮和当前工作台。PROPOSED 尚未确认，CANCELLED、REJECTED 已撤销。缺原文、实图或跨镜资料才查。lookup 可一次合查工具和资料：{"lookup":{"tools":["工具名"],"ids":["资料id或imageId"]}}。读本集剧本用 scriptLookup.id。检索用 lookup={kinds:[script,shot,scene,character,prop,frame,memory,upload,result,subtitle,stage],terms:[检索词],offset:0}，选所需类。可查全项目历史。审片详情按 reviewId 读。按视觉细节判断前用 ids 看原图，已有充分依据就直接提交。项目图填 {kind:"project",imageId,purpose:"scene"}，查后仍有歧义展示候选只问差异。',
    scope==='shots' && '物件、载具查 create_prop 或 bind_prop。拍摄用 produce_film，text=交付要求。单幕 scope=scene，scene=整数幕号，已有采用版自动沿用。整集或续拍到片尾才用 scope=episode。按需填 modelName、resolution。改稿、重拍、补拍或镜号范围查工具说明。仅剪现有素材用 edit_film。',
    queryGuide,
    '其他工具：'+entries.filter(([key])=>!loaded.has(key)).map(([key,t])=>key+'（'+t.label+'）').join('、'),
    hasEpisode && '下列参数足够就直接操作，否则用 {"lookup":{"tools":["工具名"]}} 合查缺少的说明。查询后继续原请求。回复只写已能给出的结果或必要提问，禁止只预告下一步。',
    explain(loaded),
  ].filter(Boolean).join('\n')
  return {prefix,loaded,known,explain}
}

const guides = new Map()
/** @param {string} scope @param {boolean} hasResearch @returns {ReturnType<typeof buildGuide>} */
function guideFor(scope,hasResearch) {
  const key = scope + ':' + hasResearch
  if (!guides.has(key)) guides.set(key,buildGuide(scope,hasResearch))
  return guides.get(key)
}
function prefixEstimates() {
  return Object.fromEntries(['home','episode',...workspaceSteps].map(scope=>
    [scope,estimateTokens(guideFor(scope,scope!=='home').prefix)]))
}

module.exports = {guideFor,prefixEstimates}
