import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chooseContinuity, environmentPlate } from '../desktop/shot-environment.cjs'
import { createPresentation } from '../desktop/creative-agent/presentation.cjs'
import { createDecisionHandler } from '../desktop/creative-agent/decision-handler.cjs'
import { createSegmentsRoutes } from '../desktop/routes/segments-routes.cjs'
import { finishReview } from '../desktop/agent-video-review.cjs'
import { modelName } from '../desktop/local-h3.cjs'

const failure = message => new Error(message)

test('按采用版找回环境图，排除角色、失效素材和其他镜头，不增加普通切镜输入', () => {
  const shot = {id:'s', current_video_id:'v', video:{id:'v'}}
  const take = {segment_id:'s', reference_assets_json:[
    {purpose:'character',media_type:'image',url:'face'},
    {purpose:'scene',media_type:'image',url:'deleted'},
    {purpose:'continuity_frame',media_type:'image',url:'lake'},
  ]}
  const store = {get:id=>id==='v' && take, mediaForUrl:url=>url!=='deleted' && {url,mime_type:'image/jpeg'}}
  assert.equal(environmentPlate(shot,store,[]),undefined)
  assert.equal(environmentPlate(shot,store,[],true).url,'lake')
  assert.equal(environmentPlate(shot,store,[{url:'lake'}],true),undefined)
  take.continuity_source = {locationPhoto:true,url:'meadow'}
  assert.equal(environmentPlate(shot,store,[],true).url,'meadow')
  assert.equal(environmentPlate({...shot,id:'other'},store,[],true),undefined)
  assert.equal(environmentPlate({...shot,current_video_id:'new'},store,[],true),undefined)
})

test('指定环境可选导演核对过的前镜实景图，去掉离场人物，缺图不静默切镜', () => {
  const photo = {id:'lake', url:'/media/lake.jpg', mime_type:'image/jpeg'}
  const samples = [{label:'前镜取样', seconds:1}]
  const plate = environmentPlate({video_settings_json:{custom_reference_asset_id:photo.id}}, {get:id=>id===photo.id && photo}, samples)
  const args = {samples, plate, seen:[samples[0].label,plate.label], environment:true, failure,
    plan:{referenceSample:1,referenceContent:'outgoing',useLocationPhoto:true}}
  assert.equal(chooseContinuity(args).url,photo.url)
  assert.throws(()=>chooseContinuity({...args,seen:[samples[0].label]}), /未提交视频/)
  assert.throws(()=>chooseContinuity({...args,plan:{referenceSample:0}}), /未提交视频/)
  assert.equal(chooseContinuity({...args,plan:{referenceSample:1,referenceContent:'environment'}}),samples[0])
  assert.equal(chooseContinuity({...args,environment:false,plan:{referenceSample:0}}),null)
})

test('审片超时保留视频，重新审片不重拍，版本变更或重复请求不能覆盖', async () => {
  const action={id:'act',tool:'video',status:'DONE',task:{kind:'video',id:'v'},segmentId:'s',episodeId:'e'}
  const chat={id:'chat',messages:[{actions:[action]}]}
  const shot={id:'s',episode_id:'e',current_video_id:'old',updated_at:'start'}
  const video={id:'v',segment_id:'s',episode_id:'e',version_no:2,updated_at:'time',status:'SUCCEEDED',output_url:'/media/out.mp4',
    billing_mode:'LOCAL_H3',model_name:modelName,agent_review:{chatId:'chat',actionId:'act',state:'held',baseId:'old',changedAt:'start'},
    continuity_review:{status:'uncertain',timeout:true}}
  const db=new Map([chat,shot,video,{id:'e'}].map(x=>[x.id,x]))
  const store={get:id=>db.get(id), put:(_,x)=>{db.set(x.id,x);return x}, mediaForUrl:()=>null}
  const domain={require:store.get,cleanShotPrompt:t=>t}
  const executing=new Set()
  const {visibleAction}=createPresentation({store,domain,executing})
  const card=visibleAction(action)
  assert.equal(card.asset.url,video.output_url)
  assert.equal(card.takeVersion,2)
  assert.equal(card.phase,'审片超时')
  assert.equal(card.retryDecision,'recheck')
  let count=0
  const route=createSegmentsRoutes({store,domain,failure,videoLocal:{reviewCompletedCut:()=>count++}})
  const {decide}=createDecisionHandler({store,domain,executing,visibleAction,visibleChat:()=>visibleAction(action),failure,
    invoke:(path,data)=>route('POST',{pathname:path},path.slice(1).split('/'),data),execute:()=>assert.fail('不应生成视频')})
  const call=type=>decide('chat','act',type,card.retryToken)
  await call('retry')
  assert.equal(count,0)
  shot.current_video_id='other'
  await assert.rejects(call('recheck'),/已改变/)
  shot.current_video_id='old'
  assert.equal((await call('recheck')).status,'RUNNING')
  await assert.rejects(call('recheck'),/已改变/)
  assert.equal(count,1)
  await finishReview({store,domain,video:store.get('v'),result:{status:'mismatch',basis:'defect',revision:'改正位置'},
    isClosing:()=>false,repairVideo:()=>assert.fail('不应触发返修')})
  assert.equal(store.get('v').agent_review.state,'held')
  assert.equal(shot.current_video_id,'old')
})

test('单幕续拍只用本幕采用版和缺镜，其他幕进度不改变范围', async () => {
  const {filmContinuation,filmPlan,filmReply} = await import('../desktop/agent-film-production.cjs')
  const numbers = ['3-6','4-1','4-2','4-3','4-4','4-5','4-6','5-1','5-8']
  const labels = new Map(numbers.map(number=>[number,number]))
  const segments = numbers.map(id=>({id,...(id==='4-1' && {
    current_video_id:'v',video:{id:'v',status:'SUCCEEDED',output_url:'/media/previous.mp4'},
  })}))
  const episode = {segments,project:{title:'电影'}}
  const summary = {filmContinuation:filmContinuation(episode,labels,[])}
  assert.deepEqual(summary.filmContinuation.byScene[4],{from:'4-2',end:'4-6'})
  const plan = raw=>filmPlan(raw,{episode,labels,summary},'把第四幕视频都做好')
  const {rows,scope} = plan({scope:'scene',scene:4})
  assert.deepEqual(rows.map(row=>row.number),numbers.slice(1,7))
  assert.deepEqual(rows.filter(row=>row.keep).map(row=>row.number),['4-1'])
  assert.equal(scope,'电影 · 续做 4-2 至 4-6')
  assert.equal(filmReply(rows,'scene'),'沿用 4-1，拍摄 4-2 至 4-6，仅导出第4幕。')
  assert.throws(()=>plan({scope:'episode',scene:4}),/冲突/)
  assert.equal(plan({scope:'episode'}).rows.at(-1).number,'5-8')
  assert.equal(plan({scope:'scene',scene:4,rework:true}).rows[0].keep,false)
})
