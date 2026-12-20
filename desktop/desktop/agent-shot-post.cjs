const {shotStill,probeMedia} = require('./film.cjs')
const {readStoryboardJson} = require('./storyboard.cjs')
const {activePost,readPost,postPresets} = require('./film-post.mjs')

async function planShotPost({filename,ffmpeg,video,shot,instruction,writeDirection}) {
  const {duration,fps} = await probeMedia(ffmpeg,filename)
  if (!duration || !fps) throw new Error('无法读取后期素材')
  // Container duration is rounded to hundredths. Seeking even 1 ms past a PTS
  // selects the next frame, which does not exist at the tail of the take.
  const last=Math.max(0,Math.round(duration*fps)-1)
  const samples=Math.min(9,last+1)
  const images=[]
  for (let i=0;i<samples;i++) {
    const index=Math.round(last*i/Math.max(1,samples-1))
    const frame=await shotStill({filename,ffmpeg,seconds:Math.max(0,index-.5)/fps})
    images.push({dataUrl:'data:image/jpeg;base64,'+frame.toString('base64'),label:'原片 '+(index/fps).toFixed(3)+' 秒'})
  }
  const prompt=[
    '你负责本镜的后期。按秒数核对真实取样，找出观众需要看清的对象和亮度、色彩、虚实的问题。只处理已有画面。保留肤色、阴影纹理和原片构图。依据原片与要求决定各项强度。',
    '返回 JSON {"note":"用不超过70个字说明关键时刻和处理重点","post":{"temperature":0,"contrast":0,"bloom":0,"ripples":0,"shade":0,"blur":0,"radius":0.45,"protect":0,"points":[{"t":0,"x":0.5,"y":0.5}]}}。',
    'protect 为焦点保护。需要保留主体肤色、暗部层次或手部细节时，在焦点附近柔和地混回原片，1 为中心完全保留原片。中心全清晰半径等于 radius 乘 (0.32 + 0.28 × protect) 再乘短边。按实际取样让关键区域落在保护区内。',
    'temperature 冷负暖正，contrast 反差，范围 -1 到 1。其余 0 到 1。bloom 高光扩散。ripples 是随时间移动的水纹照明，普通场景为 0。shade 压暗焦点外区域，blur 虚化焦点外区域，radius 是羽化外半径占画面短边比例。保留足够宽的过渡，避免光圈感。可以从预设取值后微调。',
    '各控件独立。按用户要求区分主要效果和辅助效果，局部要求轻微时保留主效果的可见强度。控制量 0.1 在 480P 仅产生约 0.6 像素的周边虚化，水光 0.1 仅产生约百分之三的平均光差，高光柔化只扩散最亮部分。',
    'points 依据实际取样指定焦点位置，t 为原片秒数，x、y 为画面宽高比例，左上角 (0,0)。随主体移动或剧情交接给出关键帧，紧跟目标真实位置。缺少移动依据时用单点，纯调色用空数组。不模拟缺失的动作、人物或遮挡。',
    JSON.stringify({预设:postPresets,时长:duration,剧本:shot.video_prompt,原片拍法:video.source_prompt,
      既有审片:video.appearance_review?.picture || video.production_review?.appearance?.picture,本次要求:instruction})
  ].join('\n')
  let seen=[]
  const plan=readStoryboardJson(await writeDirection(prompt,images,{signal:AbortSignal.timeout(160000),stage:'镜头后期参数',
    detail:'high',onImageInput:labels=>{seen=labels}}))
  if (!images.every(image=>seen.includes(image.label))) throw new Error('后期取样未完整送达')
  const post=readPost(plan?.post)
  if (!activePost(post) || ((post.shade || post.blur || post.protect) && !post.points.length) || post.points.some(p=>p.t>duration)) {
    throw new Error('未得到可用的后期参数')
  }
  return {post,note:typeof plan.note==='string' ? plan.note.slice(0,400) : ''}
}

module.exports={planShotPost}
