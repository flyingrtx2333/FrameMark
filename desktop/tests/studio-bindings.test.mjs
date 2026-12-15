import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { babelParse, compileScript, parse, walkIdentifiers } from 'vue/compiler-sfc'

const read = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')
const statements = source => babelParse(source, { sourceType: 'module' }).program.body
const declarations = body => body.filter(n => n.type === 'VariableDeclaration').flatMap(n => n.declarations)
const names = pattern => pattern.properties.map(property => property.key.name)

// Compare actual provider returns with the names consumed in SFCs. A stale
// destructuring assignment otherwise compiles cleanly and returns undefined.
function studioBindings() {
  const root = statements(read('studio/useStudio.js'))
  const files = new Map(root.filter(n => n.type === 'ImportDeclaration')
    .flatMap(n => n.specifiers.map(s => [s.local.name, n.source.value.replace('@/', '')])))
  const body = root.find(n => n.declaration?.id?.name === 'useStudio').declaration.body.body
  const modules = new Map()
  for (const { id, init } of declarations(body)) {
    const name = init.callee.name
    const deps = init.arguments[0]
    assert.ok(deps.type === 'ObjectExpression' && deps.properties.length <= 8, name + ' needs narrower dependencies')
    const factory = statements(read(files.get(name))).find(n => n.declaration?.id?.name === name).declaration
    assert.deepEqual(names(deps).sort(), names(factory.params[0]).sort(), name)
    const result = factory.body.body.at(-1).argument
    if (result.type === 'ObjectExpression') modules.set(id.name, new Set(names(result)))
  }
  const providers = new Map()
  for (const { expression } of body) {
    if (expression?.callee?.name !== 'provide') continue
    const [key, value] = expression.arguments
    assert.ok(modules.has(value.name), value.name)
    providers.set(key.name, modules.get(value.name))
  }
  return { providers, modules, exposed: new Set(names(body.at(-1).argument)) }
}

test('Studio templates, element refs and injected helpers resolve to their owners', () => {
  const { providers, modules, exposed } = studioBindings()
  const components = readdirSync(new URL('../src/studio/', import.meta.url), { recursive:true })
    .filter(file => file.endsWith('.vue')).map(file => 'studio/' + file)
  for (const filename of ['views/StudioView.vue', ...components]) {
    const { descriptor } = parse(read(filename), { filename })
    const { content, bindings } = compileScript(descriptor, { id: 'studio', inlineTemplate: true, isProd: true })
    assert.doesNotMatch(content, /\b_ctx\.\w+/, filename)
    for (const [, key] of descriptor.template.content.matchAll(/\sref="(\w+)"/g)) {
      assert.ok(Object.hasOwn(bindings, key), filename + ' ref ' + key)
    }
    const body = statements(descriptor.scriptSetup.content)
    for (const { id, init } of declarations(body)) {
      if (id.type !== 'ObjectPattern') continue
      const source = init.callee?.name === 'inject' ? providers.get(init.arguments[0].name)
        : init.callee?.name === 'useStudio' ? exposed : modules.get(init.name)
      for (const key of names(id)) assert.ok(source?.has(key), filename + ' missing ' + key)
    }
    const locals = new Set(['defineProps', ...body.flatMap(n => n.specifiers?.map(s => s.local.name) || [])])
    const setup = { type: 'BlockStatement', body: body.filter(n => n.type !== 'ImportDeclaration') }
    walkIdentifiers(setup, id => {
      assert.ok(locals.has(id.name) || id.name in globalThis, filename + ' unknown ' + id.name)
    })
  }
})
