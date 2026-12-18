// Parse only files containing the requested spelling. This is a navigation aid,
// not a type resolver. Keep identically named members visible with their paths.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'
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

function pythonHits(root, pyFiles, topic, report) {
  if (!pyFiles.length) return
  const script = [
    'import ast, json, sys',
    'topic = sys.argv[1]',
    'out = []',
    'for rel, full in json.loads(sys.argv[2]):',
    '    try:',
    '        src = open(full, encoding="utf-8").read()',
    '        tree = ast.parse(src, filename=rel)',
    '    except Exception:',
    '        continue',
    '    lines = src.splitlines(True)',
    '    def span_bytes(node):',
    '        end = getattr(node, "end_lineno", node.lineno)',
    '        return len("".join(lines[node.lineno-1:end]).encode("utf-8"))',
    '    for node in ast.walk(tree):',
    '        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name == topic:',
    '            out.append(["定义", rel, node.lineno, getattr(node, "end_lineno", node.lineno), span_bytes(node)])',
    '        elif isinstance(node, ast.Call):',
    '            target = node.func.id if isinstance(node.func, ast.Name) else (node.func.attr if isinstance(node.func, ast.Attribute) else None)',
    '            if target == topic:',
    '                out.append(["调用", rel, node.lineno, node.lineno, 0])',
    'print(json.dumps(out))',
  ].join('\n')
  try {
    const payload = JSON.stringify(pyFiles.map(file => [file, join(root, file)]))
    const raw = execFileSync('python3', ['-B', '-c', script, topic, payload], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 })
    for (const [kind, file, line, end, bytes] of JSON.parse(raw)) {
      report(kind, file, line, end, bytes)
    }
  } catch (error) {
    console.warn('python AST lookup skipped:', error.message)
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function cssHits(root, cssFiles, topic, report, cssOnly = false) {
  const isVar = topic.startsWith('--')
  const isSelector = topic.startsWith('.') || topic.startsWith('#')
  const needle = isSelector ? topic.slice(1) : topic
  if (!needle) return
  const tokenRe = isVar
    ? new RegExp(escapeRegExp(topic) + '(?![a-zA-Z0-9_-])')
    : new RegExp((isSelector ? escapeRegExp(topic[0]) : '[.#]') + escapeRegExp(needle) + '(?![a-zA-Z0-9_-])')
  for (const file of cssFiles) {
    const text = readFileSync(join(root, file), 'utf8')
    if (!text.includes(needle)) continue
    try {
      const ast = postcss.parse(text, { from: file })
      ast.walkRules(rule => {
        if (isVar) {
          if (!cssOnly) return
          for (const decl of rule.nodes || []) {
            if (decl.type !== 'decl') continue
            if (decl.prop === topic || (decl.value && tokenRe.test(decl.value))) {
              const line = decl.source.start.line
              const imp = decl.important ? ' !important' : ''
              report('样式', file, line, line, 0, `${decl.prop}: ${decl.value.slice(0, 60)}${imp}`)
            }
          }
          return
        }
        if (!tokenRe.test(rule.selector)) return
        const start = rule.source.start.line
        const end = rule.source.end?.line ?? start
        const raw = rule.toString()
        const imp = raw.includes('!important') ? ' !important' : ''
        const sel = rule.selector.replace(/\s+/g, ' ').trim().slice(0, 80)
        report('样式', file, start, end, Buffer.byteLength(raw), `${sel}${imp}`)
      })
    } catch (error) {
      console.warn(file, error.message)
    }
  }
}

export function locateSymbol(root, files, topic, contracts, options = {}) {
  const results = new Map(), related = new Set()
  const report = (kind, file, line, end, bytes, note = '') => {
    const label = file + ':' + line + (end && end !== line ? '-' + end : '')
    const suffix = [note, bytes ? bytes + ' B' : ''].filter(Boolean).join('  ')
    results.set(kind + ' ' + label + (note ? '  ' + note : ''), suffix ? (note ? (bytes ? '  ' + bytes + ' B' : '') : '  ' + bytes + ' B') : '')
  }
  const cssFiles = options.cssFiles || files.filter(file => file.endsWith('.css'))
  if (options.cssOnly) {
    cssHits(root, cssFiles, topic, report, true)
    const matches = [...results].filter(([key]) => key.startsWith('样式'))
    for (const [label, size] of matches.slice(0, 20)) console.log(label + size)
    if (matches.length > 20) console.log('样式 另有', matches.length - 20, '处')
    return matches.length
  }
  if (Object.hasOwn(contracts, topic)) related.add(topic)
  const pyFiles = []
  for (const file of files) {
    if (file.endsWith('.py')) {
      if (readFileSync(join(root, file), 'utf8').includes(topic)) pyFiles.push(file)
      continue
    }
    if (!/\.(?:vue|[mc]?js|ts)$/.test(file)) continue
    const text = readFileSync(join(root, file), 'utf8')
    if (!text.includes(topic)) continue
    try {
      if (!file.endsWith('.vue')) scriptHits(text, 0, topic, file, report, contracts, related)
      else {
        const { descriptor } = parse(text, { filename: file })
        for (const script of [descriptor.scriptSetup, descriptor.script]) {
          if (script) scriptHits(script.content, script.loc.start.line - 1, topic, file, report, contracts, related)
        }
        if (descriptor.template) {
          const { content, loc } = descriptor.template
          content.split('\n').forEach((line, index) => {
            if (line.includes(topic) && line.split(/[^\w$]+/).includes(topic)) report('模板', file, loc.start.line + index)
          })
        }
      }
    } catch (error) { console.warn(file, error.message) }
  }
  pythonHits(root, pyFiles, topic, report)
  if (cssFiles.length && (topic.startsWith('.') || topic.startsWith('#') || topic.includes('-') || topic.includes('_'))) {
    cssHits(root, cssFiles, topic, report, false)
  }
  for (const key of related) {
    const { method, path } = contracts[key]
    console.log('契约', key, method, '/api/story/' + path)
  }
  for (const kind of ['定义', '路由', '调用', '模板', '样式', '测试']) {
    const matches = [...results].filter(([key]) => key.startsWith(kind))
    for (const [label, size] of matches.slice(0, 12)) console.log(label + size)
    if (matches.length > 12) console.log(kind, '另有', matches.length - 12, '处')
  }
  return results.size || related.size
}
