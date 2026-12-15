<script setup>
import { defaultFilmEdge, defaultFilmFps, filmTargetEdge, filmResolutions, filmFrameRates } from '../../desktop/film-target.mjs'
import FilmQualityWarning from './FilmQualityWarning.vue'
import { previewHidden } from '@/composables/previewVisibility.js'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { filmClipAt, filmClipClock, syncFilmAudio } from '@/utils/filmPlayback.js'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
import WorkbenchIcon from './WorkbenchIcon.vue'
import FilmLookFields from './FilmLookFields.vue'
import FilmPostFields from './FilmPostFields.vue'
import MasterPanel from '../stage/MasterPanel.vue'
import FilmLookOverlay from './FilmLookOverlay.vue'
import FilmDissolveOverlay from './FilmDissolveOverlay.vue'
import { filmLookCss } from '../../desktop/film-look.mjs'
import FilmTransitionFields from './FilmTransitionFields.vue'
import FilmShotPrompt from './FilmShotPrompt.vue'
import FilmCaptionFields from './FilmCaptionFields.vue'
import { layoutCaptions } from '../../desktop/film-captions.mjs'
import FilmPreviewCaptions from './FilmPreviewCaptions.vue'
import { storyApi } from '@/api/story.js'
import { bypassedFilmShotIds, isFilmClipIncluded } from '../../desktop/film-shot-participation.mjs'
import { filmTextStyles, timecode, transformAt } from '@/utils/filmTextStyles.js'
import { blackFilmMedia, createFilmClip, filmShotMedia, filmShotPlaceholder } from '@/utils/filmMedia.js'
import { filmTracks, mixedAudio, trackFor } from '../../desktop/film-tracks.mjs'
import { timelineRows, filmPostClipIds, filmClipDuration as duration, filmSpeed, filmSpeedPresets as speedPresets, filmTransitionFrame, filmTransitionInfo, filmDissolveLayer, isMissingShotFilmClip, storyboardFilmClips, reorderFilmClipSlots, retainFilmTransitions, retimeFilmSubtitles, syncFilmWhipSound } from '@/utils/filmTimeline.js'
const props=defineProps({wb:{type:Object,required:true},episode:{type:Object,required:true},readSubtitles:Function,previewingExport:Boolean}),emit=defineEmits(['close','export','edit'])
const copy=value=>JSON.parse(JSON.stringify(value))
const tab=ref('media'),mediaScope=ref('story'),mediaType=ref('all'),search=ref(''),selected=ref(''),selectedKind=ref('clip'),activeClipId=ref('')
const allClips=ref(copy(storyboardFilmClips(props.episode.segments, props.wb.data.film)))
const bypassedShots=computed(()=>bypassedFilmShotIds(props.episode.segments))
const clips=computed(()=>allClips.value.filter(clip=>isFilmClipIncluded(clip,bypassedShots.value)))
const postClipIds = computed(() => filmPostClipIds(clips.value))
const shotIds = computed(() => new Set(props.episode.segments.map(shot => shot.id)))
const missingClips = computed(() => allClips.value.filter(clip => isMissingShotFilmClip(clip, shotIds.value)))
const text=ref(props.wb.data.film?.text || ''),texts=ref(copy(props.wb.data.film?.texts || [])),audio=ref(copy(props.wb.data.film?.audio || []))
const transitions=ref(copy(props.wb.data.film?.transitions || []))
const markers=ref(copy(props.wb.data.film?.markers || []))
const subtitleFollowSpeed=ref(props.wb.data.film?.subtitleFollowSpeed !== false)
const subtitles=ref(props.wb.data.film?.subtitles?.map(cue=>({...cue})))
const targetShortEdge=ref(filmTargetEdge(props.wb.data.film?.targetShortEdge))
const ratio=ref(props.wb.data.film?.ratio || props.episode.project.aspect_ratio),fps=ref(props.wb.data.film?.fps || defaultFilmFps),background=ref(props.wb.data.film?.background || '#000000'),cover=ref(props.wb.data.film?.cover || 0)
const imported=ref([]),referencedExports=ref([]),exports=ref([]),drafts=ref([]),exportScope=ref('episode'),loading=ref(false),uploading=ref(false),uploadInput=ref(null),error=ref('')
const videoPlayers=new Map(),transitionAudio=ref(null),monitor=ref(null),audioPlayers=new Map(),monitorSize=ref({width:640,height:360}),playing=ref(false),position=ref(0),saving=ref(false),zoom=ref(1),snapping=ref(true),dragIndex=ref(-1),undoStack=ref([]),redoStack=ref([]),restoreCandidate=ref(null)
const speedInput=ref(null),retiming=ref(false)
const clock = computed(() => filmClipClock(clips.value))
const total = computed(() => clock.value.duration)
const projectMedia=computed(()=>filmShotMedia(props.episode.segments, props.wb.shotLabel))
const allMedia=computed(()=>[...projectMedia.value,...imported.value.map(item=>({...item,mediaId:item.id})),...referencedExports.value,...exports.value])
function placeholder(clip) {
  if (!clip?.segmentId) return null
  const shot = props.episode.segments.find(item => item.id === clip.segmentId)
  return filmShotPlaceholder(clip, shot, props.wb.shotLabel)
}
const source=clip=>placeholder(clip)||(clip?.kind==='color'?blackFilmMedia:clip?.mediaId?allMedia.value.find(item=>item.mediaId===clip.mediaId):clip?.exportId?allMedia.value.find(item=>item.exportId===clip.exportId):projectMedia.value.find(item=>item.segmentId===clip?.segmentId&&item.kind===(clip?.kind||'video')))
const selectedClip=computed(()=>clips.value.find(item=>item.id===activeClipId.value)||clips.value[0])
const clipMedia=computed(()=>source(selectedClip.value))
const gradeChoices=computed(()=>clips.value.map(c=>({...source(c),id:c.id,start:c.start,end:c.end,look:c.look})))
const currentText=computed(()=>selectedKind.value==='text'?texts.value.find(item=>item.id===selected.value):null)
const currentAudio=computed(()=>selectedKind.value==='audio'?audio.value.find(item=>item.id===selected.value):null)
const media=computed(()=>{const values=mediaScope.value==='history'?exports.value:mediaScope.value==='mine'?imported.value:[...projectMedia.value,...imported.value];return values.filter(item=>(mediaType.value==='all'||item.kind===mediaType.value)&&(!search.value||item.name?.includes(search.value)))})
const audioMedia=computed(()=>imported.value.filter(item=>item.kind==='audio'))
const offsetOf = clip => clock.value.offsets.get(clip.id) ?? total.value
const clipTime=computed(()=>selectedClip.value?Math.max(0,position.value-offsetOf(selectedClip.value)):0)
const cuts=computed(()=>{
  let time=0, pixels=0
  return clips.value.slice(0,-1).flatMap((left,index)=>{
    const right=clips.value[index+1]
    time+=duration(left)
    pixels+=Math.max(1,duration(left)*20*zoom.value)
    const effect=transitions.value.find(item=>item.fromClipId===left.id&&item.toClipId===right.id)||null
    const half=effect?Math.min(effect.duration,duration(left),duration(right))/2:0
    return [{left,right,time,pixels,effect,half}]
  })
})
const currentCut=computed(()=>selectedKind.value==='transition'?cuts.value.find(cut=>cut.left.id===selected.value):null)
const activeCut=computed(()=>{
  if(!transitions.value.length)return null
  return cuts.value.find(cut=>cut.effect&&cut.half>=.05&&Math.abs(cut.time-position.value)<cut.half)
})
const previewVideos=computed(()=>{
  const index=clips.value.indexOf(selectedClip.value)
  if(index<0)return []
  const nearby = previewHidden.value ? [selectedClip.value] : clips.value.slice(Math.max(0,index-1),index+2)
  return nearby.filter(clip => {
    const media = source(clip)
    return media?.kind === 'video' && media.url
  })
})
const videoDurations=ref({})
const blankTail=computed(()=>selectedClip.value?.planned && clipTime.value*(selectedClip.value.speed||1)+selectedClip.value.start >= (videoDurations.value[selectedClip.value.id] ?? Infinity))
const definitions = film => ({ audioTracks: film?.audioTracks, subtitleTracks: film?.subtitleTracks })
const trackSettings = ref(copy(definitions(props.wb.data.film)))
const playbackAudio = computed(() => mixedAudio({ ...trackSettings.value, audio: audio.value }))
const shownCues = computed(() => layoutCaptions({...trackSettings.value,ratio:ratio.value}, subtitles.value || []))
const subtitleLanes = computed(()=>filmTracks(trackSettings.value,'subtitle'))
const currentCaptionTrack = computed(()=>{
  const cue=selectedKind.value==='subtitle' && subtitles.value?.find(c=>c.id===selected.value)
  return cue && trackFor(subtitleLanes.value,cue)
})
const captionClips = computed(()=>{
  let start=0
  return clips.value.map(c=>{
    const info=source(c)
    const item={...c,start,trimStart:c.start,duration:duration(c),videoUrl:info?.kind==='video'?info.url:null}
    start+=item.duration
    return item
  })
})
function styleCaptionTrack(patch) {
  if (!currentCaptionTrack.value) return
  checkpoint()
  trackSettings.value.subtitleTracks=subtitleLanes.value.map(t=>t.id===currentCaptionTrack.value.id?{...t,...patch}:t)
  changed()
}
const activeSubtitles = computed(() => shownCues.value.filter(cue => position.value >= cue.start && position.value < cue.end))
const rows = computed(() => timelineRows(trackSettings.value, audio.value, subtitles.value || []))
const audioTracks = computed(() => filmTracks(trackSettings.value, 'audio'))
function toggleLane(row) {
  checkpoint()
  const list = filmTracks(trackSettings.value, row.kind)
  const key = row.kind === 'audio' ? 'muted' : 'hidden'
  trackSettings.value[row.kind + 'Tracks'] = list.map(item => item.id === row.id ? { ...item, [key]: !item[key] } : item)
  syncPlayback()
  changed()
}
function selectLaneItem(kind, bar) {
  seekTimeline(bar.start)
  selected.value = bar.item.id
  selectedKind.value = kind
}
const activeTexts=computed(()=>texts.value.filter(item=>position.value>=item.start&&position.value<=item.end))
const visualTransform=computed(()=>transformAt(selectedClip.value?.transform,clipTime.value))
const motion=computed(()=>filmTransitionFrame(activeCut.value,position.value))
const dissolve=computed(()=>filmDissolveLayer(cuts.value.find(cut=>cut.effect?.type==='dissolve'&&Math.abs(cut.time-position.value)<cut.half+.5),position.value,source))
const filterId = useId()
const lookPreview = ref(null)
const displayLook = computed(() => lookPreview.value || selectedClip.value?.look)
watch(() => selectedClip.value?.id, () => { lookPreview.value = null }, { flush: 'sync' })
function editLook(look) {
  if (!selectedClip.value) return
  checkpoint()
  selectedClip.value.look = look
  lookPreview.value = null
  changed()
}
function toggleMirror() {
  const clip = selectedClip.value
  if (source(clip)?.kind !== 'video') return
  checkpoint()
  clip.mirrorX = clip.mirrorX !== true
  changed()
}
const videoStyle=computed(()=>{
  const {width,height}=monitorSize.value
  const {x,y,rotation,scale,opacity,blend}=visualTransform.value
  return {
    transform:`translate(${(x/100+(motion.value?.shift||0))*width}px,${y*height/100}px) rotate(${rotation}deg) scale(${scale/100*(motion.value?.scale||1)})${selectedClip.value?.mirrorX === true ? ' scaleX(-1)' : ''}`,
    filter:`${filmLookCss(displayLook.value, filterId)} ${motion.value?.blur?`blur(${width*motion.value.blur}px)`:''}`,
    opacity:opacity/100,
    mixBlendMode:blend,
  }
})
function textStyle(item){const size=monitorSize.value.height/720,stroke=(item.strokeWidth||0)*size;return {fontSize:`${(item.fontSize||48)*size}px`,fontFamily:item.font==='serif'?'serif':item.font==='mono'?'monospace':'sans-serif',color:item.gradient?'transparent':item.color,WebkitTextStroke:`${stroke}px ${item.stroke||'#000000'}`,backgroundImage:item.gradient?`linear-gradient(${item.color},${item.gradient})`:undefined,backgroundClip:item.gradient?'text':undefined,textShadow:item.glow?`0 0 ${8*size}px ${item.color},0 0 ${16*size}px ${item.color}`:undefined}}
let timer,writeQueue=Promise.resolve(),pendingWrites=0,revisionSaved=false,animation,previousTime=0,observer,resizeGesture
// The timeline owns a local edit buffer. An autosave already scheduled in
// this editor must never adopt a new server revision for an older timeline.
let filmBase = JSON.stringify(props.wb.data.film)
const filmConflict = ref(false)
function checkFilmBase() {
  if (filmBase === JSON.stringify(props.wb.data.film)) return
  filmConflict.value = true
  throw new Error('剪辑已在其他窗口更新，自动保存已暂停')
}
function loadLatestFilm() {
  clearTimeout(timer)
  checkpoint()
  filmBase = JSON.stringify(props.wb.data.film)
  setDocument(props.wb.data.film || {})
  filmConflict.value = false
  revisionSaved = false
  error.value = ''
}
function changeResolution() {
  if (targetShortEdge.value === defaultFilmEdge) fps.value = defaultFilmFps
  changed()
}
function snapshot(){return copy({...trackSettings.value,subtitleFollowSpeed:subtitleFollowSpeed.value,markers:markers.value,storyboardIds:props.episode.segments.map(item=>item.id),clips:allClips.value,text:text.value,texts:texts.value,audio:audio.value,transitions:transitions.value,ratio:ratio.value,targetShortEdge:targetShortEdge.value,fps:fps.value,background:background.value,cover:cover.value,...(subtitles.value===undefined?{}:{subtitles:subtitles.value})})}
function historySnapshot(){return {document:snapshot(),selection:{id:selected.value,kind:selectedKind.value,clip:activeClipId.value,time:position.value}}}
function restoreHistory(value){setDocument(value.document);selected.value=value.selection.id;selectedKind.value=value.selection.kind;activeClipId.value=value.selection.clip;seekTimeline(value.selection.time)}
function checkpoint(){const value=JSON.stringify(historySnapshot());if(undoStack.value.at(-1)!==value){undoStack.value.push(value);if(undoStack.value.length>40)undoStack.value.shift()}redoStack.value=[]}
function setDocument(value){trackSettings.value=copy(definitions(value));subtitleFollowSpeed.value=value.subtitleFollowSpeed!==false;markers.value=copy(value.markers||[]);allClips.value=copy(value.clips||[]);text.value=value.text||'';texts.value=copy(value.texts||[]);audio.value=copy(value.audio||[]);transitions.value=copy(value.transitions||[]);subtitles.value=value.subtitles?.map(cue=>({...cue}));ratio.value=value.ratio||props.episode.project.aspect_ratio;targetShortEdge.value=filmTargetEdge(value.targetShortEdge);fps.value=value.fps||defaultFilmFps;background.value=value.background||'#000000';cover.value=value.cover||0;selectedKind.value='clip';selected.value=clips.value[0]?.id||'';activeClipId.value=selected.value;seekTimeline(Math.min(position.value,total.value))}
function undo(){if(!undoStack.value.length)return;redoStack.value.push(JSON.stringify(historySnapshot()));restoreHistory(JSON.parse(undoStack.value.pop()));changed()}
function redo(){if(!redoStack.value.length)return;undoStack.value.push(JSON.stringify(historySnapshot()));restoreHistory(JSON.parse(redoStack.value.pop()));changed()}
async function save(){
  pendingWrites++
  saving.value=true
  const value=snapshot(), projectRatio=props.episode.project.aspect_ratio
  const operation=writeQueue.catch(()=>{}).then(async()=>{
    if (!props.wb.ready && props.wb.syncError) await props.wb.loadDocument()
    checkFilmBase()
    const stored=props.wb.data.film
    let metadataOnly=false
    if(stored?.clips){
      const saved={...definitions(stored),subtitleFollowSpeed:stored.subtitleFollowSpeed!==false,markers:stored.markers||[],storyboardIds:stored.storyboardIds,clips:stored.clips,text:stored.text||'',texts:stored.texts||[],audio:stored.audio||[],
        transitions:stored.transitions||[],ratio:stored.ratio||projectRatio,targetShortEdge:filmTargetEdge(stored.targetShortEdge),fps:stored.fps||defaultFilmFps,
        background:stored.background||'#000000',cover:stored.cover||0,...(stored.subtitles===undefined?{}:{subtitles:stored.subtitles})}
      if(JSON.stringify(saved)===JSON.stringify(value))return
      metadataOnly=JSON.stringify({...saved,subtitleFollowSpeed:value.subtitleFollowSpeed})===JSON.stringify(value)
    }
    if(!revisionSaved){
      await props.wb.saveRevision('film','剪辑前自动备份')
      revisionSaved=true
    }
    if(projectRatio!==props.episode.project.aspect_ratio){value.ratio=ratio.value;metadataOnly=false}
    const film = {...value,revision:metadataOnly?stored.revision:crypto.randomUUID()}
    checkFilmBase()
    await props.wb.persist({...props.wb.data, film}, {filmOnly:true})
    filmBase = JSON.stringify(film)
  })
  writeQueue=operation
  try{await operation;error.value=''}
  catch(reason){
    if (props.wb.ready && filmBase !== JSON.stringify(props.wb.data.film)) filmConflict.value = true
    error.value=reason.message
  }
  finally{pendingWrites--;saving.value=pendingWrites>0}
}
function changed(){
  if(transitions.value.length)transitions.value=retainFilmTransitions(transitions.value,allClips.value,clips.value.map(clip=>clip.id))
  clearTimeout(timer);timer=setTimeout(save,500)
}
function selectCut(cut){
  selectedKind.value='transition'
  selected.value=cut.left.id
  seekTimeline(Math.max(offsetOf(cut.left),cut.time-.55))
}
function editTransition(changes){
  const cut=currentCut.value
  if(!cut)return
  checkpoint()
  const effect=cut.effect||{fromClipId:cut.left.id,toClipId:cut.right.id,direction:'left',duration:.4}
  if(cut.effect)Object.assign(effect,changes)
  else transitions.value.push({...effect,...changes})
  changed()
}
function previewTransition(){
  const cut=currentCut.value
  if(!cut?.effect)return
  seekTimeline(Math.max(offsetOf(cut.left),cut.time-cut.effect.duration/2-.3))
  if(!playing.value)play()
}
function add(item){checkpoint();if(item.kind==='audio'){audio.value.push({id:crypto.randomUUID(),mediaId:item.mediaId||item.id,offset:position.value,start:0,end:Number(item.duration||5),volume:1,muted:false,fadeIn:0,fadeOut:0});selectedKind.value='audio';selected.value=audio.value.at(-1).id }else{const clip=createFilmClip(item);allClips.value.push(clip);selectClip(clip)}changed()}
function selectClip(clip){selectedKind.value='clip';selected.value=clip.id;activeClipId.value=clip.id;position.value=offsetOf(clip);syncPlayback(true)}
function removeMissingClips() {
  if (!missingClips.value.length) return
  checkpoint()
  allClips.value = allClips.value.filter(clip => !isMissingShotFilmClip(clip, shotIds.value))
  seekTimeline(position.value)
  changed()
}
function remove(){checkpoint();if(currentCut.value)transitions.value=transitions.value.filter(item=>item!==currentCut.value.effect);else if(currentText.value)texts.value=texts.value.filter(item=>item.id!==selected.value);else if(currentAudio.value)audio.value=audio.value.filter(item=>item.id!==selected.value);else if(currentCaptionTrack.value)subtitles.value=subtitles.value.filter(c=>c.id!==selected.value);else if(selectedClip.value)allClips.value=allClips.value.filter(item=>item.id!==selectedClip.value.id);selectedKind.value='clip';selected.value=clips.value[0]?.id||'';activeClipId.value=selected.value;seekTimeline(Math.min(position.value,total.value));changed()}
function duplicate(){const item=currentText.value||currentAudio.value||selectedClip.value;if(!item)return;checkpoint();const target=currentText.value?texts.value:currentAudio.value?audio.value:allClips.value;target.splice(target.indexOf(item)+1,0,{...copy(item),id:crypto.randomUUID()});changed()}
function split(){const clip=selectedClip.value;if(!clip)return;const step=(clip.speed||1)/fps.value,time=clip.start+Math.round(clipTime.value*fps.value)*step;if(time<clip.start+step-1e-7||time>clip.end-step+1e-7){error.value='请把播放头移到片段中间后再分割';return}checkpoint();const right={...copy(clip),id:crypto.randomUUID(),start:time};clip.end=time;clip.full=false;allClips.value.splice(allClips.value.indexOf(clip)+1,0,right);for(const effect of transitions.value)if(effect.fromClipId===clip.id)effect.fromClipId=right.id;changed()}
function focusClipSpeed(){
  speedInput.value?.focus()
  speedInput.value?.select()
}
async function setClipSpeed(value){
  const clip=selectedClip.value
  if(!clip||retiming.value)return
  const previous=clip.speed||1
  const speed=filmSpeed(value,previous)
  if(speedInput.value)speedInput.value.value=speed
  if(speed===previous)return
  if(subtitles.value===undefined&&props.readSubtitles){
    retiming.value=true
    try{
      const inherited=await props.readSubtitles()
      if(selectedClip.value!==clip)return
      subtitles.value=inherited?.map(cue=>({...cue}))
    }catch(reason){
      error.value=reason.message
      if(speedInput.value)speedInput.value.value=previous
      return
    }finally{
      retiming.value=false
    }
  }
  const sourceTime=clipTime.value*previous
  const offset=offsetOf(clip)
  const oldDuration=duration(clip)
  checkpoint()
  clip.speed=speed
  subtitles.value=retimeFilmSubtitles(subtitles.value,offset,oldDuration,duration(clip),subtitleFollowSpeed.value)
  const localTime=Math.min(sourceTime/speed,duration(clip)-.0001)
  seekTimeline(offset+localTime)
  changed()
}
function normalizeClip(){const clip=selectedClip.value;if(!clip)return;const limit=clip.planned||clip.kind==='image'||clip.kind==='color'?900:Number(source(clip)?.duration||900),frame=(clip.speed||1)/fps.value,step=snapping.value?frame:.001;clip.start=Math.max(0,Math.min(limit-frame,Math.round((Number(clip.start)||0)/step)*step));clip.end=Math.max(clip.start+frame,Math.min(limit,Math.round((Number(clip.end)||limit)/step)*step));if(clip.end<limit-frame/2)clip.full=false;position.value=Math.min(position.value,total.value);syncPlayback(true);changed()}
function drop(index){
  if(dragIndex.value<0)return
  const order=clips.value.map(clip=>clip.id)
  const [id]=order.splice(dragIndex.value,1)
  dragIndex.value=-1
  if(!id)return
  checkpoint()
  order.splice(index,0,id)
  allClips.value=reorderFilmClipSlots(allClips.value,order)
  changed()
}
function startResize(event,clip,edge){event.preventDefault();event.stopPropagation();checkpoint();resizeGesture={x:event.clientX,clip,edge,start:clip.start,end:clip.end};window.addEventListener('pointermove',resize);window.addEventListener('pointerup',finishResize,{once:true})}
function resize(event){if(!resizeGesture)return;const {clip,edge,start,end,x}=resizeGesture,sec=(event.clientX-x)/(20*zoom.value),speed=clip.speed||1,step=speed/fps.value,delta=snapping.value?Math.round(sec*fps.value)*step:sec*speed,limit=clip.planned||clip.kind==='image'||clip.kind==='color'?900:Number(source(clip)?.duration||900);if(edge==='start')clip.start=Math.max(0,Math.min(end-step,start+delta));else{clip.end=Math.max(start+step,Math.min(limit,end+delta));clip.full=false}syncPlayback(true)}
function finishResize(){resizeGesture=null;window.removeEventListener('pointermove',resize);changed()}
function seekTimeline(value, force = true) {
  position.value = Math.max(0, Math.min(total.value, Number(value) || 0))
  const clip = filmClipAt(clock.value.entries, position.value)?.clip
  if (clip) {
    activeClipId.value = clip.id
    if (selectedKind.value === 'clip') selected.value = clip.id
  }
  syncPlayback(force)
}
function seek(event){const clip=selectedClip.value;if(clip)seekTimeline(offsetOf(clip)+(Number(event.target.value)-clip.start)/(clip.speed||1))}
function applyAudio(){syncPlayback()}
function syncPlayback(force = false) {
  const clip = selectedClip.value
  const video = videoPlayers.get(clip?.id)
  for (const element of videoPlayers.values()) {
    if (element !== video && !element.paused) element.pause()
  }
  syncTransitionSound(force)
  if (clip && video?.readyState >= 1) {
    const speed = clip.speed || 1
    const target = Math.min(video.duration, clip.end - .01, clip.start + clipTime.value * speed)
    if (force || Math.abs(video.currentTime - target) > .25) video.currentTime = Math.max(0, target)
    const volume = clip.muted ? 0 : clip.volume ?? 1
    if (video.volume !== volume) video.volume = volume
    if (!video.preservesPitch) video.preservesPitch = true
    if (video.playbackRate !== speed) video.playbackRate = speed
    if (!playing.value || blankTail.value) {
      if (!video.paused) video.pause()
    } else if (video.paused) {
      video.play().catch(reason => {
        if (reason.name === 'AbortError') return
        error.value = reason.message
        pausePlayback()
      })
    }
  }
  syncFilmAudio(audioPlayers, playbackAudio.value, position.value, playing.value, force)
}
function syncTransitionSound(force){syncFilmWhipSound(transitionAudio.value,activeCut.value,position.value,playing.value,force)}
function loaded(clip,element){
  videoDurations.value[clip.id]=element.duration
  if(clip.id===selectedClip.value?.id)syncPlayback(true)
  else element.currentTime=clip.start
}
function tick(now){if(!playing.value)return;if(previousTime)seekTimeline(position.value+(now-previousTime)/1000,false);previousTime=now;if(position.value>=total.value){playing.value=false;syncPlayback();previousTime=0;return}animation=requestAnimationFrame(tick)}
function pausePlayback(force=false){
  playing.value=false
  cancelAnimationFrame(animation)
  previousTime=0
  syncPlayback(force)
}
watch(previewHidden, hidden => { if(hidden && playing.value) pausePlayback() }, {flush:'sync'})
function play(){
  if(playing.value)return pausePlayback(true)
  if(!clips.value.length || previewHidden.value)return
  if(position.value>=total.value)seekTimeline(0)
  playing.value=true
  previousTime=0
  animation=requestAnimationFrame(tick)
  syncPlayback(true)
}
function editTime(event){const pieces=event.target.value.split(':').map(Number);if(pieces.length!==4||pieces.some(value=>!Number.isInteger(value)||value<0)||pieces[1]>=60||pieces[2]>=60||pieces[3]>=fps.value){error.value='时间格式为 时:分:秒:帧';return}seekTimeline(pieces[0]*3600+pieces[1]*60+pieces[2]+pieces[3]/fps.value)}
async function refreshLibrary(){loading.value=true;try{imported.value=(await storyApi.workbenchFilmAssets(props.episode.id)).items||[];if(clips.value.some(clip=>clip.exportId))referencedExports.value=(await storyApi.workbenchFilmExports(props.episode.id,'project')).items||[];if(mediaScope.value==='history'){exports.value=(await storyApi.workbenchFilmExports(props.episode.id,exportScope.value)).items||[];drafts.value=(await storyApi.workbenchHistory(props.episode.id,'film')).items||[]}}catch(reason){error.value=reason.message}finally{loading.value=false}}
async function importFiles(event){uploading.value=true;try{for(const file of event.target.files)imported.value.unshift(await storyApi.uploadWorkbenchFilmAsset(props.episode.id,file));mediaScope.value='mine';tab.value='media'}catch(reason){error.value=reason.message}finally{uploading.value=false;event.target.value=''}}
async function restoreDraft() {
  try {
    const item = restoreCandidate.value
    await save()
    if (error.value) return
    await storyApi.restoreWorkbenchRevision(props.episode.id,item.id)
    await props.wb.loadDocument()
    if (!props.wb.ready) throw new Error(props.wb.syncError)
    loadLatestFilm()
    restoreCandidate.value = null
    await refreshLibrary()
  } catch (reason) { error.value = reason.message }
}
function addText(style){checkpoint();if(!clips.value.length)allClips.value.push({id:crypto.randomUUID(),kind:'color',start:0,end:Math.min(900,position.value+3),volume:0,muted:true});const {sample,name,...appearance}=style,item={id:crypto.randomUUID(),text:sample,start:position.value,end:Math.min(900,position.value+3),x:50,y:80,fontSize:48,color:'#ffffff',stroke:'#000000',strokeWidth:0,font:'sans',opacity:1,...appearance};texts.value.push(item);selected.value=item.id;selectedKind.value='text';changed()}
function ensureTransform(){const clip=selectedClip.value;if(!clip)return;clip.transform ||= {scale:100,x:0,y:0,rotation:0,opacity:100,blend:'normal',keyframes:{}};clip.transform.keyframes ||= {};return clip.transform}
function setTransform(key,value){const transform=ensureTransform();if(!transform)return;transform[key]=Number(value);const points=transform.keyframes[key];if(points){const time=Math.round(clipTime.value*fps.value)/fps.value,index=points.findIndex(item=>Math.abs(item.time-time)<.5/fps.value);if(index>=0)points[index].value=Number(value);else points.push({time,value:Number(value)})}changed()}
function toggleKeyframe(key){const transform=ensureTransform();if(!transform)return;checkpoint();if(transform.keyframes[key])delete transform.keyframes[key];else transform.keyframes[key]=[{time:Math.round(clipTime.value*fps.value)/fps.value,value:visualTransform.value[key]}];changed()}
function selectText(item){selected.value=item.id;selectedKind.value='text';seekTimeline(Math.max(item.start,Math.min(position.value,item.end)))}
function setCover(){checkpoint();cover.value=position.value;changed()}
async function close(){pausePlayback();clearTimeout(timer);await save();if(!error.value)emit('close')}
async function exportFilm() {
  if (playing.value) play()
  clearTimeout(timer)
  await save()
  if (!error.value) emit('export', props.wb.data.film)
}
function keyboard(event){if(props.previewingExport||/INPUT|TEXTAREA|SELECT/.test(event.target.tagName)||restoreCandidate.value)return;if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'){event.preventDefault();event.shiftKey?redo():undo()}else if(event.code==='Space'){event.preventDefault();play()}else if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();remove()}}
onMounted(async()=>{document.addEventListener('keydown',keyboard);await refreshLibrary();await nextTick();if(monitor.value){observer=new ResizeObserver(([entry])=>monitorSize.value={width:entry.contentRect.width,height:entry.contentRect.height});observer.observe(monitor.value)}})
onBeforeUnmount(()=>{clearTimeout(timer);cancelAnimationFrame(animation);window.removeEventListener('pointermove',resize);window.removeEventListener('pointerup',finishResize);document.removeEventListener('keydown',keyboard);observer?.disconnect();for(const audio of audioPlayers.values())audio.pause();transitionAudio.value?.pause()})
watch(()=>props.episode.project.aspect_ratio,value=>{ratio.value=value},{flush:'sync'})
</script>
<template>
<WorkbenchOverlay title="剪辑" kind="fullscreen" @close="close"><template #heading><button type="button" class="wb-film-back" @click="close">‹ 返回视频制作</button><button v-if="filmConflict" type="button" :disabled="saving" @click="loadLatestFilm">载入新版</button><span class="wb-film-save-state">{{ saving?'正在保存草稿…':error?'草稿未保存':'草稿已自动保存' }}</span><button class="primary" type="button" :disabled="saving||!clips.length" @click="exportFilm">导出 ↑</button></template>
<input ref="uploadInput" type="file" hidden multiple accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,audio/*" @change="importFiles" />
<audio v-for="track in audio" :key="track.id" :ref="element=>element?audioPlayers.set(track.id,element):audioPlayers.delete(track.id)" :src="imported.find(item=>item.id===track.mediaId)?.url" preload="metadata" @loadedmetadata="syncPlayback(true)"></audio>
<audio ref="transitionAudio" src="/film-sfx/whip.wav" preload="auto" @loadedmetadata="syncTransitionSound(true)"></audio>
<div class="wb-film-editor">
<nav class="wb-film-editor-tabs" aria-label="剪辑面板"><button v-for="item in [{key:'media',label:'媒体'},{key:'audio',label:'音效'},{key:'text',label:'文本'},{key:'settings',label:'设置'}]" :key="item.key" :class="{active:tab===item.key}" type="button" @click="tab=item.key">{{ item.label }}</button></nav>
<aside class="wb-film-library">
<template v-if="tab==='media'"><nav class="wb-film-source-tabs"><button type="button" :disabled="uploading" @click="uploadInput.click()">{{ uploading?'导入中…':'导入' }}</button><button type="button" @click="add(blackFilmMedia)">＋ 纯黑</button><button v-for="item in [{id:'story',name:'Story素材'},{id:'history',name:'历史记录'},{id:'mine',name:'我的资产'}]" :key="item.id" type="button" :class="{active:mediaScope===item.id}" @click="mediaScope=item.id;refreshLibrary()">{{ item.name }}</button></nav><header><input v-model="search" type="search" placeholder="搜索素材" /><select v-if="mediaScope==='history'" v-model="exportScope" aria-label="历史范围" @change="refreshLibrary"><option value="episode">本集成片</option><option value="project">本项目成片</option></select><button v-if="mediaScope!=='story'" type="button" :disabled="loading" @click="refreshLibrary">刷新</button></header><nav class="wb-film-media-types"><button v-for="item in [{id:'all',name:'全部'},{id:'image',name:'图片'},{id:'video',name:'视频'},{id:'audio',name:'音频'}]" :key="item.id" :class="{active:mediaType===item.id}" type="button" @click="mediaType=item.id">{{ item.name }}</button></nav><div class="wb-film-media-grid"><button v-for="item in media" :key="item.id" type="button" :aria-label="`添加${item.name}`" @click="add(item)"><img v-if="item.kind==='image'" :src="item.url" alt="" /><video v-else-if="item.kind==='video'" :src="item.url" :poster="item.poster" preload="metadata"></video><span v-else class="wb-film-audio-icon">♩</span><span>{{ item.name }} · {{ Number(item.duration).toFixed(1) }}s ＋</span></button></div><p v-if="!media.length">{{ loading?'正在加载…':'暂无可用素材' }}</p><details v-if="mediaScope==='history'&&drafts.length"><summary>剪辑草稿版本</summary><button v-for="item in drafts" :key="item.id" class="wb-film-draft-version" type="button" @click="restoreCandidate=item">{{ item.label }} · {{ new Date(item.created_at).toLocaleString('zh-CN') }}</button></details></template>
<template v-else-if="tab==='audio'"><nav class="wb-film-media-types"><button type="button" @click="mediaScope='story'">Story音频</button><button type="button" @click="mediaScope='mine'">我的音频</button><button type="button" @click="uploadInput.click()">导入</button></nav><article v-for="item in audioMedia" :key="item.id" class="wb-film-audio-source"><strong>{{ item.name }}</strong><audio :src="item.url" controls preload="metadata"></audio><button type="button" @click="add({...item,mediaId:item.id})">添加至音轨 ＋</button></article><p v-if="!audioMedia.length">暂无音频</p></template>
<template v-else-if="tab==='text'"><div class="wb-film-text-presets"><button v-for="item in filmTextStyles" :key="item.name" type="button" :aria-label="`添加${item.name}`" @click="addText(item)"><span :style="{color:item.color,background:item.background,textShadow:item.glow?`0 0 8px ${item.color}`:undefined,fontFamily:item.font==='serif'?'serif':item.font==='mono'?'monospace':undefined}">{{ item.sample }}</span><small>{{ item.name }}</small></button></div><label class="wb-field">字幕文本<textarea v-model="text" rows="4" @focus="checkpoint" @change="changed"></textarea></label></template>
<template v-else><label class="wb-field">宽高比<select v-model="ratio" @focus="checkpoint" @change="changed"><option v-for="value in ['16:9','9:16','1:1','4:3','3:4']" :key="value">{{ value }}</option></select></label><label class="wb-field">目标分辨率<select v-model.number="targetShortEdge" @focus="checkpoint" @change="changeResolution"><option v-for="(label,edge) in filmResolutions" :key="edge" :value="Number(edge)">{{ label }}</option></select></label><label class="wb-field">目标帧率<select v-model.number="fps" @focus="checkpoint" @change="changed"><option v-for="value in filmFrameRates" :key="value" :value="value">{{ value }} fps</option></select></label><label class="wb-field">背景<input v-model="background" type="color" @focus="checkpoint" @change="changed" /></label></template>
</aside>
<section class="wb-film-editor-player"><header>播放器 - 主场景</header><div ref="monitor" :style="{aspectRatio:ratio.replace(':','/'),background:selectedClip?.kind==='color'?'#000':background}" class="wb-film-monitor"><video v-for="clip in previewVideos" v-show="clip.id===selectedClip?.id && !blankTail" :key="clip.id" :ref="element=>element?videoPlayers.set(clip.id,element):videoPlayers.delete(clip.id)" :src="source(clip).url" :style="clip.id===selectedClip?.id?videoStyle:undefined" playsinline preload="auto" @loadedmetadata="loaded(clip,$event.target)"></video><img v-if="source(selectedClip)?.kind==='image'" :src="source(selectedClip).url" :style="videoStyle" alt="当前片段" />
  <FilmShotPrompt v-else-if="clipMedia?.prompt && clipMedia.kind === 'placeholder'" :key="selectedClip.id" :placeholder="clipMedia" />
  <span v-else-if="!clipMedia">暂无片段</span>
  <FilmLookOverlay :source="clipMedia?.url" :look="displayLook" :area="monitorSize" :mirror-x="selectedClip?.mirrorX" :filter-id="filterId" :source-time="(selectedClip?.start || 0) + clipTime * (selectedClip?.speed || 1)" /><FilmDissolveOverlay :layer="dissolve" :area="monitorSize" /><i v-if="motion?.veil" class="film-transition-veil" :style="{background:motion.veil,opacity:motion.opacity}" aria-hidden="true"></i><p v-if="text" class="wb-film-legacy-text">{{ text }}</p><FilmPreviewCaptions :cues="activeSubtitles" :area="monitorSize" :position="position" /><button v-for="item in activeTexts" :key="item.id" class="wb-film-text-overlay" :class="{active:selectedKind==='text'&&selected===item.id}" type="button" :style="{left:`${item.x}%`,top:`${item.y}%`,background:item.background||'transparent',opacity:item.opacity}" @click="selectText(item)"><span :style="textStyle(item)">{{ item.text }}</span></button></div><nav><input :value="timecode(position,fps)" aria-label="播放时间码" class="wb-film-timecode" @change="editTime" /><span>/ {{ timecode(total,fps) }}</span><button type="button" :disabled="!clips.length" :aria-label="playing?'暂停':'播放'" @click="play">{{ playing?'Ⅱ':'▶' }}</button><select aria-label="快捷比例" :value="ratio" @change="checkpoint();ratio=$event.target.value;changed()"><option v-for="value in ['16:9','9:16','1:1','4:3','3:4']" :key="value">{{ value }}</option></select></nav><input v-if="selectedClip" type="range" :value="selectedClip.start+clipTime*(selectedClip.speed||1)" :min="selectedClip.start" :max="selectedClip.end" :step="1/fps" aria-label="片段播放位置" @input="seek" /><p v-if="error" class="wb-error" role="alert">{{ error }}</p></section>
<aside class="wb-film-properties"><header>草稿参数</header><template v-if="currentCut">
  <div class="wb-film-transition-actions">
    <FilmTransitionFields :effect="currentCut.effect" @change="editTransition" @preview="previewTransition" @remove="remove" />
  </div>
</template>
<template v-else-if="currentText"><label class="wb-field">文本内容<textarea v-model="currentText.text" @focus="checkpoint" @change="changed"></textarea></label><label v-for="[key,label] in [['start','开始（秒）'],['end','结束（秒）'],['fontSize','字号'],['x','水平位置'],['y','垂直位置']]" :key="key" class="wb-field">{{ label }}<input v-model.number="currentText[key]" type="number" @focus="checkpoint" @change="changed" /></label><label class="wb-field">字体<select v-model="currentText.font" @focus="checkpoint" @change="changed"><option value="sans">无衬线</option><option value="serif">衬线</option><option value="mono">等宽</option></select></label><label class="wb-field">颜色<input v-model="currentText.color" type="color" @focus="checkpoint" @change="changed" /></label><label class="wb-field">描边<input v-model="currentText.stroke" type="color" @focus="checkpoint" @change="changed" /><input v-model.number="currentText.strokeWidth" type="number" min="0" max="12" @focus="checkpoint" @change="changed" /></label><label class="wb-field">透明度<input v-model.number="currentText.opacity" type="range" min="0" max="1" step=".05" @pointerdown="checkpoint" @change="changed" /></label><label><input v-model="currentText.glow" type="checkbox" @pointerdown="checkpoint" @keydown.space="checkpoint" @change="changed" />发光</label><label class="wb-field">渐变色<input :value="currentText.gradient||currentText.color" type="color" @focus="checkpoint" @input="currentText.gradient=$event.target.value;changed()" /><button type="button" @click="checkpoint();currentText.gradient=null;changed()">清除渐变</button></label><label class="wb-field">文字背景<input :value="currentText.background||'#000000'" type="color" @focus="checkpoint" @input="currentText.background=$event.target.value;changed()" /><button type="button" @click="checkpoint();currentText.background=null;changed()">透明背景</button></label></template>
<template v-else-if="currentCaptionTrack">
  <strong>{{ currentCaptionTrack.name }} · 整轨样式</strong>
  <FilmCaptionFields :key="currentCaptionTrack.id" :track="currentCaptionTrack" :clips="captionClips" :ratio="ratio"
    :cues="subtitles.filter(c=>trackFor(subtitleLanes,c)===currentCaptionTrack)" @change="styleCaptionTrack" />
</template>
<template v-else-if="currentAudio"><strong>音轨属性</strong>
  <label v-if="audioTracks.length > 1" class="wb-field">轨道
    <select :value="trackFor(audioTracks, currentAudio).id" @focus="checkpoint" @change="currentAudio.trackId=$event.target.value;syncPlayback();changed()">
      <option v-for="lane in audioTracks" :key="lane.id" :value="lane.id">{{ lane.name }}</option>
    </select>
  </label><label v-for="[key,label] in [['offset','时间线位置（秒）'],['start','开始（秒）'],['end','结束（秒）'],['fadeIn','淡入（秒）'],['fadeOut','淡出（秒）']]" :key="key" class="wb-field">{{ label }}<input v-model.number="currentAudio[key]" type="number" min="0" step=".04" @focus="checkpoint" @change="changed" /></label><label class="wb-field">音量<input v-model.number="currentAudio.volume" type="range" min="0" max="1" step=".05" @pointerdown="checkpoint" @input="syncPlayback()" @change="changed" /></label><label><input v-model="currentAudio.muted" type="checkbox" @pointerdown="checkpoint" @keydown.space="checkpoint" @change="syncPlayback();changed()" />静音</label></template>
<template v-else-if="selectedClip">
  <fieldset class="wb-film-speed">
    <legend>变速</legend>
    <button class="film-subtitle-follow" type="button" role="switch" :aria-checked="subtitleFollowSpeed" :disabled="retiming || saving"
      @click="checkpoint();subtitleFollowSpeed=!subtitleFollowSpeed;changed()"><WorkbenchIcon :name="subtitleFollowSpeed ? 'link' : 'unlink'" />字幕跟随变速</button>
    <div class="wb-film-speed-value">
      <label>倍速 <input ref="speedInput" type="number" :value="Number(Number(selectedClip.speed||1).toFixed(3))" :disabled="retiming" min=".25" max="4" step=".01" @change="setClipSpeed($event.target.valueAsNumber)" @keydown.enter="$event.target.blur()" /> ×</label>
      <output aria-label="变速后时长">{{ duration(selectedClip).toFixed(2) }} 秒</output>
    </div>
    <div class="wb-film-speed-presets">
      <button v-for="speed in speedPresets" :key="speed" type="button" :disabled="retiming" :aria-pressed="(selectedClip.speed||1)===speed" @click="setClipSpeed(speed)">{{ speed }}×</button>
    </div>
  </fieldset>
  <MasterPanel v-if="clipMedia?.stage_master" :key="clipMedia.url" :episode-id="episode.id" :master="clipMedia.stage_master"
    :proxy="clipMedia.url" :time="(selectedClip.start || 0) + clipTime * (selectedClip.speed || 1)" @open="playing && play()" />
  <details open><summary>滤镜</summary><FilmLookFields :look="displayLook" :clip-start="selectedClip.start" :clip-end="selectedClip.end" :speed="selectedClip.speed || 1" @preview="lookPreview = $event" @change="editLook" /></details>
  <details v-if="source(selectedClip)?.url"><summary :class="{ 'film-post-applied': postClipIds.has(selectedClip.id) }" :title="postClipIds.has(selectedClip.id) ? '已应用后期' : undefined">后期</summary>
    <FilmPostFields :key="selectedClip.id" :clip="gradeChoices.find(c=>c.id===selectedClip.id)" :choices="gradeChoices" :look="selectedClip.look" :monitor="monitor"
      :clip-start="selectedClip.start" :clip-end="selectedClip.end" :speed="selectedClip.speed"
      :source-time="selectedClip.start + clipTime * (selectedClip.speed || 1)"
      @pause="playing && play()" @seek="seekTimeline(offsetOf(selectedClip) + $event)"
      @preview="lookPreview = $event" @change="editLook" />
  </details>
  <details open><summary>变换</summary>
    <button v-if="source(selectedClip)?.kind === 'video'" type="button" :aria-pressed="selectedClip.mirrorX === true" @click="toggleMirror">左右镜像</button>
    <label v-for="[key,label,min,max] in [['scale','缩放',1,400],['x','位置 X',-200,200],['y','位置 Y',-200,200],['rotation','旋转',-3600,3600],['opacity','透明度',0,100]]" :key="key" class="wb-film-transform"><button type="button" :aria-label="`切换${label}关键帧`" :aria-pressed="!!selectedClip.transform?.keyframes?.[key]" @click="toggleKeyframe(key)">◇</button><span>{{ label }}</span><input :value="visualTransform[key]" type="number" :min="min" :max="max" :aria-label="label" @focus="checkpoint" @change="setTransform(key,$event.target.value)" /></label><label class="wb-field">混合模式<select :value="selectedClip.transform?.blend||'normal'" @focus="checkpoint" @change="ensureTransform().blend=$event.target.value;changed()"><option v-for="[key,name] in [['normal','正常'],['multiply','正片叠底'],['screen','滤色'],['overlay','叠加'],['darken','变暗'],['lighten','变亮']]" :key="key" :value="key">{{ name }}</option></select></label></details><details open><summary>片段属性</summary><label class="wb-field">开始（秒）<input v-model.number="selectedClip.start" type="number" min="0" :max="selectedClip.end-.04" step=".04" @focus="checkpoint" @change="normalizeClip" /></label><label class="wb-field">结束（秒）<input v-model.number="selectedClip.end" type="number" :min="selectedClip.start+.04" :max="selectedClip.planned||selectedClip.kind==='image'||selectedClip.kind==='color'?900:source(selectedClip)?.duration||900" step=".04" @focus="checkpoint" @change="normalizeClip" /></label><label class="wb-field">音量<input v-model.number="selectedClip.volume" type="range" min="0" max="1" step=".05" @pointerdown="checkpoint" @input="applyAudio" @change="changed" /></label><label><input v-model="selectedClip.muted" type="checkbox" @pointerdown="checkpoint" @keydown.space="checkpoint" @change="applyAudio();changed()" />静音</label><button v-if="selectedClip.segmentId&&source(selectedClip)?.kind==='video'" type="button" @click="$emit('edit',episode.segments.find(item=>item.id===selectedClip.segmentId))">精确裁剪</button></details></template></aside>
<section class="wb-film-editor-timeline"><header><button type="button" aria-label="撤销剪辑" :disabled="!undoStack.length" @click="undo">↶</button><button type="button" aria-label="重做剪辑" :disabled="!redoStack.length" @click="redo">↷</button><button type="button" :disabled="selectedKind!=='clip'||!selectedClip" @click="focusClipSpeed">变速</button><button type="button" :disabled="!clips.length||!!currentCut||!!currentCaptionTrack" @click="split">✂ 分割</button><button type="button" :disabled="!clips.length||!!currentCut||!!currentCaptionTrack" @click="duplicate">复制</button><button type="button" :disabled="!clips.length" @click="remove">删除</button><button v-if="missingClips.length" type="button" :disabled="saving" @click="removeMissingClips">清理全部缺失片段（{{ missingClips.length }}）</button><button :aria-pressed="snapping" type="button" @click="snapping=!snapping">吸附</button><button type="button" @click="setCover">{{ cover?'更新封面':'设置封面' }}</button><label>缩放<input v-model.number="zoom" type="range" min=".5" max="3" step=".1" /></label><span>{{ total.toFixed(2) }}s</span></header><div class="wb-film-timeline-scroll"><div class="wb-film-time-ruler"><span v-for="index in Math.ceil(total/5)+1" :key="index" :style="{width:`${100*zoom}px`}">{{ (index-1)*5 }}s</span></div><input type="range" :value="position" min="0" :max="total||1" :step="1/fps" aria-label="时间轴播放头" @input="seekTimeline($event.target.value)" /><div v-if="cuts.length" class="wb-film-cut-track" role="group" aria-label="片段转场">
  <button v-for="cut in cuts" :key="cut.left.id" type="button" :style="{left:`${cut.pixels}px`}" :class="{applied:cut.effect}" :aria-pressed="currentCut?.left.id===cut.left.id" :aria-label="cut.effect ? `编辑${filmTransitionInfo(cut.effect)?.label || ''}转场` : '添加转场'" :title="cut.effect ? `编辑${filmTransitionInfo(cut.effect)?.label || ''}转场` : '添加转场'" @click="selectCut(cut)"><WorkbenchIcon :name="cut.effect && filmTransitionInfo(cut.effect)?.icon || 'plus'" /></button>
</div><div class="wb-film-clips"><button v-for="(clip,index) in clips" :key="clip.id" :title="postClipIds.has(clip.id) ? '已应用后期' : undefined" :class="{active:selectedKind==='clip'&&selectedClip?.id===clip.id}" :style="{width:`${Math.max(1,duration(clip)*20*zoom)}px`}" type="button" draggable="true" @dragstart="dragIndex=index" @dragover.prevent @drop.prevent="drop(index)" @click="selectClip(clip)"><span class="wb-film-resize-handle is-left" @pointerdown="startResize($event,clip,'start')"></span><img v-if="source(clip)?.poster||source(clip)?.kind==='image'" :src="source(clip).poster||source(clip).url" :style="clip.mirrorX === true ? { transform: 'scaleX(-1)' } : undefined" alt="" />
  <i v-if="postClipIds.has(clip.id)" class="film-post-badge" role="img" aria-label="已应用后期"></i>
  <FilmQualityWarning v-if="source(clip)?.kind==='video' && source(clip)?.url" :url="source(clip).url" :edge="targetShortEdge" :ratio="ratio" :fps="fps" /><span>{{ source(clip)?.name||'片段' }} · {{ duration(clip).toFixed(1) }}s</span><small v-if="(clip.speed||1)!==1" class="wb-film-clip-speed">{{ Number(Number(clip.speed).toFixed(3)) }}×</small><span class="wb-film-resize-handle is-right" @pointerdown="startResize($event,clip,'end')"></span></button></div><div v-for="item in texts" :key="item.id" class="wb-film-text-track"><button :class="{active:selected===item.id}" type="button" :style="{marginLeft:`${item.start*20*zoom}px`,width:`${Math.max(1,(item.end-item.start)*20*zoom)}px`}" @click="selectText(item)">T {{ item.text }}</button></div>
<div v-for="row in rows" :key="row.kind + row.id" class="wb-film-lane"
  :style="{ width: total * 20 * zoom + 'px', height: row.layout.rows * 32 + 'px' }">
  <button type="button" class="wb-film-lane-label" :aria-pressed="!!row.disabled" :title="row.kind === 'audio' ? '切换静音' : '切换字幕显示'" @click="toggleLane(row)">
    <WorkbenchIcon :name="row.kind === 'audio' ? (row.disabled ? 'mute' : 'volume') : (row.disabled ? 'eyeOff' : 'eye')" />{{ row.name }}
  </button>
  <button v-for="bar in row.layout.bars" :key="bar.item.id" type="button" class="wb-film-lane-item"
    :class="{ active: selected === bar.item.id, 'is-muted': row.disabled || bar.item.muted }"
    :style="{ left: bar.start * 20 * zoom + 'px', width: Math.max(1,bar.length * 20 * zoom) + 'px', top: bar.row * 32 + 'px' }"
    @click="selectLaneItem(row.kind, bar)">{{ row.kind === 'audio' ? imported.find(asset => asset.id === bar.item.mediaId)?.name || '音频' : bar.item.text }}</button>
</div></div></section>
</div>
</WorkbenchOverlay>
<WorkbenchOverlay v-if="restoreCandidate" title="恢复剪辑草稿" width="440px" @close="restoreCandidate=null"><p class="wb-confirm-message">恢复所选草稿？当前剪辑会先保存到历史版本。</p><template #footer><button type="button" @click="restoreCandidate=null">取消</button><button class="primary" type="button" @click="restoreDraft">恢复</button></template></WorkbenchOverlay>
</template>
