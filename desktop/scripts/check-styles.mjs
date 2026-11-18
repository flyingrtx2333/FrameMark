import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(project, 'src')
const normalize = value => value.trim().replace(/\s+/g, ' ').replace(/\s*([>,+~:])\s*/g, '$1')
const root = postcss.parse(readFileSync(join(source, 'styles.css'), 'utf8'))
const owners = new Map()
const failures = []
let rules = 0

root.walkRules(rule => {
  rules += 1
  const context = []
  for (let parent = rule.parent; parent.type !== 'root'; parent = parent.parent) {
    context.unshift(`@${parent.name} ${normalize(parent.params || '')}`)
  }
  for (const selector of rule.selectors) {
    const key = [...context, normalize(selector)].join(' | ')
    const previous = owners.get(key)
    if (previous) failures.push(`${key}: lines ${previous} and ${rule.source.start.line}`)
    owners.set(key, rule.source.start.line)
  }
  const properties = new Set()
  for (const declaration of rule.nodes.filter(node => node.type === 'decl')) {
    if (properties.has(declaration.prop)) failures.push(`${rule.selector}: repeated ${declaration.prop}`)
    properties.add(declaration.prop)
    if (['font-size', 'font'].includes(declaration.prop) && !rule.selector.includes('.brand-mark')) {
      const literal = declaration.value.match(/(?:^|\s)(\d+)px(?:[ /]|$)/)
      if (literal && Number(literal[1]) > 0 && Number(literal[1]) < 11) failures.push(`${rule.selector}: text is smaller than the shared caption size`)
    }
  }
})

function inspect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) inspect(path)
    else if (entry.name.endsWith('.vue')) {
      const component = readFileSync(path, 'utf8')
      if (/<style(?:\s|>)/.test(component)) failures.push(`${path}: styles must be owned by src/styles.css`)
      if (/>[×✕✖]<\/button>/.test(component)) failures.push(`${path}: close buttons must use the shared SVG icon`)
    } else if (entry.name.endsWith('.css') && path !== join(source, 'styles.css')) {
      failures.push(`${path}: unexpected second stylesheet`)
    }
  }
}
inspect(source)
const cssImports = readFileSync(join(source, 'main.js'), 'utf8').match(/import\s+['"][^'"]+\.css['"]/g) || []
assert.deepEqual(cssImports, ["import './styles.css'"], 'Story must have one stylesheet entry')
assert.equal(failures.length, 0, `Style ownership conflicts:\n${failures.join('\n')}`)
console.log(`Story styles: ${rules} rules, no duplicate selector/context or declaration, one stylesheet entry.`)
