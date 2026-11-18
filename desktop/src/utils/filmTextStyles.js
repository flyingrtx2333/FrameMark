export const filmTextStyles=[
  {name:'默认文本',sample:'Default text',color:'#ffffff',strokeWidth:0},
  {name:'经典白字描边',sample:'经典描边',color:'#ffffff',stroke:'#000000',strokeWidth:3},
  {name:'亮黄粗描边',sample:'亮黄标题',color:'#ffe600',stroke:'#000000',strokeWidth:5},
  {name:'红字白描边',sample:'重点来了',color:'#ff3030',stroke:'#ffffff',strokeWidth:3},
  {name:'青色霓虹',sample:'NEON 夜色',color:'#33ffff',strokeWidth:0,glow:true},
  {name:'粉色发光',sample:'浪漫时刻',color:'#ff70c7',strokeWidth:0,glow:true},
  {name:'日落渐变标题',sample:'SUNSET',color:'#ffdf4d',gradient:'#ff453a',strokeWidth:0},
  {name:'冰蓝渐变标题',sample:'未来世界',color:'#e6ffff',gradient:'#4090ff',strokeWidth:0},
  {name:'黑底字幕条',sample:'人物对白字幕',color:'#ffffff',background:'#000000',strokeWidth:0},
  {name:'黄色标签',sample:'重点提示',color:'#151515',background:'#ffdc29',strokeWidth:0},
  {name:'红色警示标签',sample:'高能预警',color:'#ffffff',background:'#e02c2c',strokeWidth:0},
  {name:'电影金色衬线',sample:'THE STORY',color:'#dfbf7f',font:'serif',strokeWidth:0},
  {name:'打字机旁白',sample:'Chapter 01',color:'#ffffff',font:'mono',strokeWidth:0},
]
export function transformAt(transform={},time=0){
  const result={scale:100,x:0,y:0,rotation:0,opacity:100,blend:'normal',...transform}
  for(const [key,values] of Object.entries(transform.keyframes||{})){
    const points=[...values].sort((a,b)=>a.time-b.time);if(!points.length)continue
    if(time<=points[0].time)result[key]=points[0].value
    else{const right=points.findIndex(point=>point.time>time);if(right<0)result[key]=points.at(-1).value;else{const a=points[right-1],b=points[right];result[key]=a.value+(b.value-a.value)*(time-a.time)/(b.time-a.time)}}
  }
  return result
}
export function timecode(seconds,fps=30){const frames=Math.max(0,Math.round(seconds*fps));return [Math.floor(frames/fps/3600),Math.floor(frames/fps/60)%60,Math.floor(frames/fps)%60,frames%fps].map(value=>String(value).padStart(2,'0')).join(':')}
