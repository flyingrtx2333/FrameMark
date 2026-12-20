// Strict multimodal requests. Do not share the generic vision-to-text fallback.
function contentParts(prompt,parts,responses,dashscope) {
  const text=text=>({type:responses?'input_text':'text',text})
  const content=[text(prompt)]
  if(!parts.length)throw Error('缺少视听素材')
  for(const p of parts){
    content.push(text(p.label))
    if(p.dataUrl?.startsWith('data:image/jpeg;base64,')){
      content.push(responses?{type:'input_image',image_url:p.dataUrl,detail:'high'}:
        {type:'image_url',image_url:{url:p.dataUrl,detail:'high'}})
    }else if(p.wav?.length>44){
      const data=p.wav.toString('base64')
      content.push(responses?{type:'input_audio',audio_url:'data:audio/wav;base64,'+data}:
        {type:'input_audio',input_audio:{data:dashscope?'data:audio/wav;base64,'+data:data,format:'wav'}})
    }else throw Error('剪辑附件为空或格式错误')
  }
  return [{role:'user',content}]
}

const dashscopeOrigin='https://dashscope.aliyuncs.com'
function createFilmMedia(settings,credentials,endpoint,request) {
  async function filmMedia(prompt,parts,signal,onStart) {
    const config=settings()
    const model=config.filmReviewModel||config.textModel
    if(!config.baseUrl||!model)throw Error('请配置剪辑视听模型')
    const origin=new URL(config.baseUrl).origin
    const responses=origin==='https://api.openai.com'
    const dashscope=origin===dashscopeOrigin
    const path=responses?'/responses':'/chat/completions'
    const messages=contentParts(prompt,parts,responses,dashscope)
    const format={type:'json_object'}
    const body=responses?{model,store:false,input:messages,text:{format},reasoning:{effort:'low'}}:
      {model,messages,response_format:format,...(dashscope?{modalities:['text'],enable_thinking:false}:{}),
        ...(dashscope&&parts.every(p=>p.kind==='speech')?{temperature:0}:{})}
    const secret=await credentials(config)
    const timeout=AbortSignal.timeout(240000)
    onStart?.({model,path})
    const result=await request(endpoint(config.baseUrl,path),secret.apiKey,{
      method:'POST',body:JSON.stringify(body),signal:signal?AbortSignal.any([signal,timeout]):timeout})
    if(result.choices?.[0]?.finish_reason==='length')throw Error('剪辑视听模型输出达到长度上限')
    const content=responses?result.output?.filter(p=>p.type==='message').flatMap(p=>p.content)
      .filter(c=>c.type==='output_text').map(c=>c.text).join(''):result.choices?.[0]?.message?.content
    if((responses&&result.status!=='completed')||typeof content!=='string'||!content.trim())throw Error('视听接口未返回完整结果')
    const usage=result.usage
    const details=usage?.input_tokens_details||usage?.prompt_tokens_details
    return {content,model:result.model||model,requestId:result.id,inputTokens:usage?.input_tokens??usage?.prompt_tokens,
      audioTokens:details?.audio_tokens,imageTokens:details?.image_tokens}
  }
  // Isolate speech inputs on DashScope. In multilingual batches a noisy
  // recording may be labelled silent even when it contains intelligible words.
  filmMedia.speechBatchSize=()=>new URL(settings().baseUrl||'about:blank').origin===dashscopeOrigin?1:16
  return filmMedia
}
module.exports={createFilmMedia}
