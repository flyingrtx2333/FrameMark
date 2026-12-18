import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(project, 'src')
const stylesDirectory = join(source, 'styles')
const entryPath = join(source, 'styles.css')
const normalize = value => value.trim().replace(/\s+/g, ' ').replace(/\s*([>,+~:])\s*/g, '$1')
const failures = []
const owners = new Map()
let rules = 0

// src/styles.css is the single entry and may only contain comments and ordered @import rules.
const entry = readFileSync(entryPath, 'utf8')
const entryRoot = postcss.parse(entry)
for (const node of entryRoot.nodes) {
  if (node.type === 'comment' || (node.type === 'atrule' && node.name === 'import')) continue
  failures.push(`styles.css:${node.source.start.line}: entry may only contain comments and @import`)
}
const imports = [...entry.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)].map(match => match[1])
assert.ok(imports.length > 0, 'Story stylesheet entry must import domain files')
const files = imports.map(spec => {
  const file = resolve(dirname(entryPath), spec)
  if (!file.startsWith(stylesDirectory + sep) || !existsSync(file)) failures.push(`styles.css: invalid stylesheet import ${spec}`)
  return file
})
assert.equal(new Set(files).size, files.length, 'Story stylesheet entry has duplicate imports')
const owned = new Set(readdirSync(stylesDirectory).filter(name => name.endsWith('.css')).map(name => join(stylesDirectory, name)))
for (const file of files) if (owned.has(file)) owned.delete(file)
for (const file of owned) failures.push(`${relative(project, file)}: stylesheet is not imported by src/styles.css`)

for (const file of files) {
  if (!existsSync(file)) continue
  const label = relative(source, file)
  const root = postcss.parse(readFileSync(file, 'utf8'))
  root.walkRules(rule => {
    rules += 1
    const context = []
    for (let parent = rule.parent; parent.type !== 'root'; parent = parent.parent) {
      context.unshift(`@${parent.name} ${normalize(parent.params || '')}`)
    }
    for (const selector of rule.selectors) {
      const key = [...context, normalize(selector)].join(' | ')
      const location = `${label}:${rule.source.start.line}`
      const previous = owners.get(key)
      if (previous) failures.push(`${key}: ${previous} and ${location}`)
      owners.set(key, location)
    }
    const properties = new Set()
    for (const declaration of rule.nodes.filter(node => node.type === 'decl')) {
      if (properties.has(declaration.prop)) failures.push(`${label}:${rule.source.start.line}: ${rule.selector}: repeated ${declaration.prop}`)
      properties.add(declaration.prop)
      if (['font-size', 'font'].includes(declaration.prop) && !rule.selector.includes('.brand-mark')) {
        const literal = declaration.value.match(/(?:^|\s)(\d+)px(?:[ /]|$)/)
        if (literal && Number(literal[1]) > 0 && Number(literal[1]) < 11) failures.push(`${label}:${rule.source.start.line}: ${rule.selector}: text is smaller than the shared caption size`)
      }
    }
  })
}

function inspect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) inspect(path)
    else if (entry.name.endsWith('.vue')) {
      const component = readFileSync(path, 'utf8')
      if (/<style(?:\s|>)/.test(component)) failures.push(`${path}: styles must be owned by src/styles.css`)
      if (/>[×✕✖]<\/button>/.test(component)) failures.push(`${path}: close buttons must use the shared SVG icon`)
    } else if (entry.name.endsWith('.css') && path !== entryPath && !path.startsWith(stylesDirectory + sep)) {
      failures.push(`${path}: unexpected stylesheet outside src/styles.css and src/styles/`)
    }
  }
}
inspect(source)
const cssImports = readFileSync(join(source, 'main.js'), 'utf8').match(/import\s+['"][^'"]+\.css['"]/g) || []
assert.deepEqual(cssImports, ["import './styles.css'"], 'Story must have one stylesheet entry')
assert.equal(failures.length, 0, `Style ownership conflicts:\n${failures.join('\n')}`)
console.log(`Story styles: ${rules} rules across ${files.length} files, no duplicate selector/context or declaration, one stylesheet entry.`)
