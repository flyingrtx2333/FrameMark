import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const budgets = JSON.parse(readFileSync(join(project, 'scripts', 'architecture-budgets.json'), 'utf8'))

const IGNORE_DIRS = new Set(['node_modules', 'dist', 'release', '.vendor', '__pycache__', 'build', '.git'])
const SOURCE_EXTS = new Set(['.js', '.cjs', '.mjs', '.ts', '.vue', '.py'])
const BUDGET_EXTS = new Set([...SOURCE_EXTS, '.css'])
const failures = []
const ratchetHints = []

function walk(dir, list = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, list)
    else list.push(full)
  }
  return list
}

function countRegexes(code) {
  let i = 0
  const n = code.length
  let count = 0
  let lastToken = ''
  const regexPrev = new Set([
    '', '(', '[', '{', ',', ';', '=', ':', '!', '&', '|', '?', '+', '-', '*', '%', '^', '~',
    'return', 'throw', 'case', 'typeof', 'void', 'delete', 'in', 'of', '=>',
  ])
  while (i < n) {
    const ch = code[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '/' && code[i + 1] === '/') { while (i < n && code[i] !== '\n') i++; continue }
    if (ch === '/' && code[i + 1] === '*') {
      i += 2
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (ch === '"' || ch === "'") {
      const q = ch
      i++
      while (i < n && code[i] !== q) { if (code[i] === '\\') i++; i++ }
      i++
      lastToken = 'str'
      continue
    }
    if (ch === '`') {
      i++
      while (i < n && code[i] !== '`') { if (code[i] === '\\') i++; i++ }
      i++
      lastToken = 'str'
      continue
    }
    if (ch === '/' && regexPrev.has(lastToken)) {
      count++
      i++
      let inClass = false
      while (i < n && (inClass || code[i] !== '/')) {
        if (code[i] === '\\') { i += 2; continue }
        if (code[i] === '[') inClass = true
        else if (code[i] === ']') inClass = false
        i++
      }
      i++
      while (i < n && /[a-z]/i.test(code[i])) i++
      lastToken = 'regex'
      continue
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      let s = ''
      while (i < n && /[a-zA-Z0-9_$]/.test(code[i])) s += code[i++]
      if (s === 'RegExp') count++
      lastToken = s
      continue
    }
    if (/[0-9]/.test(ch)) {
      while (i < n && /[0-9.a-fA-FxX_]/.test(code[i])) i++
      lastToken = 'num'
      continue
    }
    if (ch === '=' && code[i + 1] === '>') { lastToken = '=>'; i += 2; continue }
    lastToken = ch
    i++
  }
  return count
}

// 1. Always-on AGENTS.md size budgets (prevents context bloat)
for (const [relPath, maxBytes] of Object.entries(budgets.agentsMdMaxBytes)) {
  const full = resolve(project, relPath)
  const size = statSync(full).size
  if (size > maxBytes) {
    failures.push(`${relPath}: ${size} bytes exceeds always-on budget (${maxBytes} bytes); move details to docs/`)
  }
}

// 1b. Active docs size budget (exclude docs/archive/ and docs/screenshots/)
if (budgets.docMaxBytes) {
  const repoRoot = resolve(project, '..')
  const collectDocs = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'archive' || entry.name === 'screenshots') return []
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return collectDocs(full)
    return entry.isFile() && extname(entry.name) === '.md' ? [full] : []
  })
  for (const full of [resolve(repoRoot, 'docs'), resolve(repoRoot, 'ios', 'docs')].flatMap(collectDocs)) {
    const size = statSync(full).size
    if (size > budgets.docMaxBytes) {
      failures.push(`${relative(repoRoot, full)}: ${size} bytes exceeds doc budget (${budgets.docMaxBytes} bytes); archive history under docs/archive/`)
    }
  }
}

// 1c. locate.mjs top-level map completeness (prevents silent drift)
const locateMap = execFileSync(process.execPath, [join(project, 'scripts', 'locate.mjs'), 'map'], { encoding: 'utf8' })
for (const line of locateMap.split('\n')) {
  if (line.startsWith('未归类 ') || line.startsWith('已不存在 ')) {
    failures.push(`scripts/locate.mjs map drift: ${line.trim()}`)
  }
}

const files = walk(project)
const pyFiles = []
let checkedSources = 0
let checkedCjs = 0

const hotspots = []
for (const full of files) {
  const ext = extname(full)
  if (!BUDGET_EXTS.has(ext)) continue
  const isCode = SOURCE_EXTS.has(ext)
  if (isCode) checkedSources++
  const rel = relative(project, full).replaceAll('\\', '/')
  const content = readFileSync(full, 'utf8')
  const sourceLines = content.split('\n')
  const lines = sourceLines.length
  const bytes = Buffer.byteLength(content)
  const longest = sourceLines.reduce((n,line) => Math.max(n,line.length),0)
  if (bytes > budgets.warnBytes || longest > budgets.warnLineLength) {
    hotspots.push({rel,bytes,longest})
  }

  // 2. File-size ratchets (lines for code, bytes for code + CSS)
  if (isCode) {
    const limit = budgets.lineBudgets[rel] ?? budgets.defaultMaxLines
    if (lines > limit) {
      failures.push(`${rel}: ${lines} lines exceeds budget (${limit}); split into a vertical slice/module`)
    } else if (rel in budgets.lineBudgets && lines <= limit - 25) {
      ratchetHints.push(`${rel} shrank to ${lines} lines (budget ${limit}) — tighten scripts/architecture-budgets.json`)
    }
  }
  if (budgets.defaultMaxBytes) {
    const byteLimit = budgets.byteBudgets?.[rel] ?? budgets.defaultMaxBytes
    if (bytes > byteLimit) {
      failures.push(`${rel}: ${bytes} bytes exceeds budget (${byteLimit}); split or format into smaller slices`)
    } else if (budgets.byteBudgets && rel in budgets.byteBudgets && bytes <= byteLimit - 2048) {
      ratchetHints.push(`${rel} shrank to ${bytes} bytes (budget ${byteLimit}) — tighten scripts/architecture-budgets.json`)
    }
  }
  if (!isCode) continue

  // 3. Agent no-new-regex ratchet
  if (rel === 'desktop/creative-agent.cjs'
    || /^desktop\/creative-agent\/[^/]+\.(cjs|mjs|js|ts)$/.test(rel)
    || /^desktop\/agent-[^/]+\.(cjs|mjs|js|ts)$/.test(rel)) {
    const regexCount = countRegexes(content)
    const maxRegex = budgets.agentRegexBudgets[rel] ?? 0
    if (regexCount > maxRegex) {
      failures.push(`${rel}: ${regexCount} regexes exceeds budget (${maxRegex}); Agent code must not add new regexes`)
    }
  }

  // 4. Renderer isolation (src/ must never import server .cjs or node:* builtins)
  if (rel.startsWith('src/') || rel.startsWith('shared/contracts/')) {
    const forbidden = content.match(/(?:from\s+['"]|(?:require|import)\(\s*['"])([^'"]+\.cjs|node:[^'"]+)['"]/g)
    if (forbidden) {
      failures.push(`${rel}: renderer must not import Node/CJS modules (${forbidden.join(', ')})`)
    }
  }

  // Lower layers can be loaded without a UI or a particular workbench.
  if (rel.startsWith('shared/contracts/') || rel.startsWith('shared/types/') || rel.startsWith('src/api/')) {
    for (const [, specifier] of content.matchAll(/(?:from\s*|(?:import|require)\(\s*)['"]([@.][^'"]+)['"]/g)) {
      const path = specifier.startsWith('@/') ? 'src/' + specifier.slice(2)
        : relative(project, resolve(dirname(full), specifier)).replaceAll('\\', '/')
      const api = rel.startsWith('src/api/') && path.startsWith('src/api/')
      if (!api && !path.startsWith('shared/')) failures.push(rel + ' imports ' + path + ' outside its layer')
    }
  }
  if (rel.startsWith('src/studio/') && /fetch\s*\(\s*['"`]\/api\//.test(content)) {
    failures.push(rel + ' must use src/api for HTTP routes')
  }

  // 4b. TypeScript @ts-check coverage on vertical-slice directories
  if (/^(?:shared\/(?:schemas|contracts)|desktop\/(?:routes|services|creative-agent)|src\/(?:api|studio(?:\/[^/]+)*|composables\/studio))\/[^/]+\.(?:cjs|mjs|js)$/.test(rel)) {
    if (!content.startsWith('// @ts-check')) {
      failures.push(`${rel}: vertical-slice modules must start with "// @ts-check" for npm run check:types`)
    }
  }

  // 5. Fast CJS syntax verification via V8 parser
  if (ext === '.cjs') {
    checkedCjs++
    try {
      new vm.Script(`(function(exports, require, module, __filename, __dirname) {\n${content}\n})`, { filename: rel })
    } catch (error) {
      failures.push(`${rel}: CJS syntax error — ${error.message}`)
    }
  }

  if (ext === '.py') pyFiles.push(full)
}

// 6. Electron & local server security invariants
const mainSource = readFileSync(join(project, 'desktop', 'main.cjs'), 'utf8')
if (/nodeIntegration\s*:\s*true/.test(mainSource)) failures.push('desktop/main.cjs: nodeIntegration must stay false')
if (/contextIsolation\s*:\s*false/.test(mainSource)) failures.push('desktop/main.cjs: contextIsolation must stay true')
if (/sandbox\s*:\s*false/.test(mainSource)) failures.push('desktop/main.cjs: sandbox must stay true')
if (!/webPreferences\s*:\s*\{[^}]*contextIsolation\s*:\s*true[^}]*sandbox\s*:\s*true[^}]*nodeIntegration\s*:\s*false/.test(mainSource)) {
  failures.push('desktop/main.cjs: webPreferences must explicitly set contextIsolation: true, sandbox: true, nodeIntegration: false')
}

const serverSource = readFileSync(join(project, 'desktop', 'server.cjs'), 'utf8')
if (!/server\.listen\(\s*port\s*,\s*['"]127\.0\.0\.1['"]/.test(serverSource)) {
  failures.push('desktop/server.cjs: local server must bind explicitly to 127.0.0.1')
}

// 7. Batch Python AST syntax check
if (pyFiles.length) {
  try {
    execFileSync(
      'python3',
      ['-B', '-c', 'import ast, sys; [ast.parse(open(p, encoding="utf-8").read(), filename=p) for p in sys.argv[1:]]', ...pyFiles],
      { stdio: 'pipe' },
    )
  } catch (error) {
    failures.push(`Python syntax error:\n${error.stderr?.toString('utf8') || error.message}`)
  }
}

assert.equal(failures.length, 0, `Architecture guard failed:\n- ${failures.join('\n- ')}`)
console.log(
  `Architecture guard passed: ${checkedSources} source files, ${checkedCjs} CJS parsed, ${pyFiles.length} Python parsed, security & ratchets OK.`,
)
if (ratchetHints.length) {
  console.log(`Ratchet hints:\n- ${ratchetHints.join('\n- ')}`)
}

if (hotspots.length) {
  const top = hotspots.sort((a,b)=>b.bytes-a.bytes)
  console.log('可按功能拆分的文件共 '+top.length+' 个，按字节排序')
  for (const {rel,bytes,longest} of top.slice(0, process.argv.includes('--hotspots') ? top.length : 3)) {
    console.log('  '+rel+' · '+bytes+' B · 最长行 '+longest+' 字符')
  }
}
