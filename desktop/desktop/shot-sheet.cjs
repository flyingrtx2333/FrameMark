// Parse user-provided workbooks off the server thread. Only literal values from
// the first sheet are accepted, never formulas or embedded macros.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const columns = ['镜号','时长','分镜脚本']
const maxRows = 1000

function template(res) {
  const XLSX = require('@e965/xlsx')
  const book = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([columns,['1-1',5,'室内，窗边的台灯亮起。']])
  sheet['!cols'] = [{wch:14},{wch:12},{wch:65}]
  XLSX.utils.book_append_sheet(book,sheet,'分镜')
  res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition':'attachment; filename="FrameMark-storyboard.xlsx"','Cache-Control':'no-store'})
  res.end(XLSX.write(book,{type:'buffer',bookType:'xlsx'}))
}

function validate(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length>maxRows) throw Error('请填写 1–1000 个镜头')
  let scene = 0, index = 0
  return rows.map((row,i)=>{
    const {shot,duration,prompt} = row || {}
    const at = '第 '+(i+1)+' 个镜头'
    if (typeof shot !== 'string' || !/^[1-9]\d{0,3}-[1-9]\d{0,3}$/.test(shot)) throw Error(at+'镜号无效，请使用 1-1 格式')
    const [group,n] = shot.split('-').map(Number)
    if (group < scene || n !== (scene === group ? index+1 : 1)) throw Error(at+'镜号重复或不连续，每场从 1 开始')
    if (!Number.isFinite(duration) || duration < 1 || duration > 900) throw Error(at+'时长应为 1–900 秒')
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length>4000) throw Error(at+'脚本需为 1–4000 字')
    scene = group
    index = n
    return {shot,duration,prompt:prompt.trim()}
  })
}

function parse(bytes) {
  const XLSX = require('@e965/xlsx')
  if (!((bytes[0]===80 && bytes[1]===75) || (bytes[0]===208 && bytes[1]===207))) throw Error('请使用 Excel 分镜模板')
  const book = XLSX.read(bytes,{type:'buffer',sheets:0,sheetRows:maxRows+2,cellFormula:true})
  const sheet = book.Sheets[book.SheetNames[0]]
  if (!sheet?.['!ref']) throw Error('分镜表为空')
  const end = XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref']).e.r
  if (end > maxRows) throw Error('每次最多导入 1000 个镜头')
  const rows = []
  for(let i=0;i<=end;i++) {
    const cells = columns.map((_,c)=>sheet[XLSX.utils.encode_cell({r:i,c})])
    if (cells.some(cell=>cell?.f)) throw Error('请将公式转换成数值或文本')
    const [shot,duration,prompt] = cells.map(cell=>String(cell?.v ?? '').trim())
    if (!i) {
      if (shot!==columns[0] || !['时长','时长(秒)','时长（秒）'].includes(duration) || prompt!==columns[2]) throw Error('请使用分镜导入模板的表头')
    } else if (shot || duration || prompt) rows.push({shot,duration:Number(duration),prompt})
  }
  return validate(rows)
}

if (!isMainThread && workerData?.shotSheet) {
  try { parentPort.postMessage({rows:parse(workerData.shotSheet)}) }
  catch(error) { parentPort.postMessage({error:error.message}) }
}

function preview(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 8*1024*1024) throw Error('请选择 8 MB 以内的分镜表')
  return new Promise((resolve,reject)=>{
    const worker = new Worker(__filename,{workerData:{shotSheet:bytes},resourceLimits:{maxOldGenerationSizeMb:160}})
    const timer = setTimeout(()=>{ reject(Error('分镜表读取超时')); void worker.terminate() },10000)
    worker.once('message', result=> result.error ? reject(Error(result.error)) : resolve(result.rows))
    worker.once('error',()=>reject(Error('分镜表读取失败')))
    worker.once('exit',()=>{clearTimeout(timer);reject(Error('分镜表读取中断'))})
  })
}
module.exports = {template,preview,validate}
