// Parse only files containing the requested spelling. This is a navigation aid,
// not a type resolver. Keep identically named members visible with their paths.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { babelParse, parse } from 'vue/compiler-sfc'

function visit(node, action) {
  if (!node || typeof node.type !== 'string') return
  action(node)
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => visit(child, action))
    else if (value?.type) visit(value, action)
  }
}

const name = node => node?.name ?? node?.value
const member = node => name(node?.property) || name(node)
function definition(node) {
  switch (node.type) {
    case 'VariableDeclarator':
    case 'ClassDeclaration':
    case 'FunctionDeclaration':
    case 'TSInterfaceDeclaration':
    case 'TSTypeAliasDeclaration':
      return name(node.id)
    case 'ObjectProperty':
      if (node.value?.type !== 'CallExpression' && !node.value?.type.endsWith('FunctionExpression')) return
      return name(node.key)
    case 'ClassMethod':
    case 'ObjectMethod':
    case 'TSMethodSignature':
      return name(node.key)
  }
}

function scriptHits(text, offset, topic, file, report, contracts, related) {
  const program = babelParse(text, {sourceType:'unambiguous', plugins:[['typescript',{dts:file.endsWith('.d.ts')}]]})
  visit(program, node => {
    const line = offset + node.loc.start.line
    if (definition(node) === topic) {
      report('定义',file,line,offset+node.loc.end.line,Buffer.byteLength(text.slice(node.start,node.end)))
      visit(node, child => {
        if (name(child.object)==='storyApi' && Object.hasOwn(contracts,member(child))) related.add(member(child))
      })
    }
    if (['CallExpression','OptionalCallExpression','NewExpression'].includes(node.type) && member(node.callee)===topic) {
      report(file.startsWith('tests/')?'测试':'调用',file,line)
    }
    if (Object.hasOwn(contracts,topic) && member(node)===topic && ['routes','workbenchRoutes','studioRoutes'].includes(name(node.object))) {
      report('路由',file,line)
    }
  })
}

export function locateSymbol(root, files, topic, contracts) {
  const results = new Map(), related = new Set()
  const report = (kind,file,line,end,bytes) => {
    const label = file+':'+line+(end && end!==line?'-'+end:'')
    results.set(kind+' '+label,bytes ? '  '+bytes+' B' : '')
  }
  if (Object.hasOwn(contracts,topic)) related.add(topic)
  for (const file of files) {
    if (!/\.(?:vue|[mc]?js|ts)$/.test(file)) continue
    const text = readFileSync(join(root,file),'utf8')
    if (!text.includes(topic)) continue
    try {
      if (!file.endsWith('.vue')) scriptHits(text,0,topic,file,report,contracts,related)
      else {
        const {descriptor} = parse(text,{filename:file})
        for (const script of [descriptor.scriptSetup,descriptor.script]) {
          if (script) scriptHits(script.content,script.loc.start.line-1,topic,file,report,contracts,related)
        }
        if (descriptor.template) {
          const {content,loc} = descriptor.template
          content.split('\n').forEach((line,index) => {
            if (line.includes(topic) && line.split(/[^\w$]+/).includes(topic)) report('模板',file,loc.start.line+index)
          })
        }
      }
    } catch (error) { console.warn(file, error.message) }
  }
  for (const key of related) {
    const {method,path} = contracts[key]
    console.log('契约', key, method, '/api/story/'+path)
  }
  for (const kind of ['定义','路由','调用','模板','测试']) {
    const matches = [...results].filter(([key])=>key.startsWith(kind))
    for (const [label,size] of matches.slice(0,12)) console.log(label+size)
    if (matches.length>12) console.log(kind,'另有',matches.length-12,'处')
  }
  return results.size || related.size
}
