const {blocks,produce} = require('./paragraphs.cjs')

function progress(queue,completed) {
  const total = completed + queue.length
  return {queue,completed,total,progress:Math.round(95*completed/total)}
}

// Mutate only the waiting tail. The consumer rereads it after every await.
function editQueue(store,task,entry,remove,failure) {
  const queue = task.queue
  const index = queue.findIndex(item=>item.block===entry.block)
  if (remove && index<=0) throw failure('该段已不在等待队列',409)
  if (!remove && index>=0) return task
  if (remove) queue.splice(index,1)
  else queue.push(entry)
  return store.put('job',{...task,...progress(queue,task.completed)},task.episode_id)
}

async function consume(context,jobId) {
  const {store,signal,config,workId,update} = context
  const read = () => {
    signal.throwIfAborted()
    return store.get(jobId,'job')
  }
  let result
  while (read().queue.length) {
    const {block,redo,clipId,adapters} = read().queue[0]
    const draft = store.get(workId,'voice-work')
    const snapshot = adapters ? {...config,adapters} : config
    const [row] = blocks(draft,snapshot,block)
    if (!row || row.id!==clipId) throw Error('待生成的段落已修改')
    update({activeBlock:block,stage:'preparing',message:'正在准备音声'})
    const clip = await produce({...context,draft,config:snapshot,single:true,
      update:fields=>{ if (fields.stage) update(fields) },
    },[row],redo)
    result = {...clip,jobId,block,preview:'paragraph'}
    const {queue,completed} = read()
    queue.shift()
    update({...progress(queue,completed+1),activeBlock:queue[0]?.block,stage:'preparing',
      message:queue.length?'正在准备音声':'正在完成音声'})
  }
  return result
}
module.exports = {editQueue,consume}
