import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileScript, parse } from 'vue/compiler-sfc'

test('StudioView resolves its template helpers from script setup', () => {
  const filename = 'StudioView.vue'
  const source = readFileSync(new URL('../src/views/' + filename, import.meta.url), 'utf8')
  const { descriptor } = parse(source, { filename })
  const { content } = compileScript(descriptor, { id: 'studio', inlineTemplate: true, isProd: true })
  // An unresolved script-setup binding falls back to the component proxy at runtime.
  const missing = new Set([...content.matchAll(/\b_ctx\.(\w+)/g)].map(match => match[1]))
  assert.deepEqual([...missing], [])
})
