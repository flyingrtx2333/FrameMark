// Execution boundary shared by the queue and future native renderers.
// A backend owns its implementation and returns verified artifacts only.
// Never allow a request to supply a binary, module path or launch arguments.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { digest } = require('./masters.cjs')
const { rates, passes, views } = require('./delivery.mjs')
const cycles = require('./worker.cjs')

const version = digest(
  [
    'engine.py',
    'output.py',
    'reconstruction.py',
    'neural.py',
    ...cycles.neuralKernels,
    'bake.mjs',
    'pose.mjs',
    'dynamics.mjs',
    'timeline.mjs',
    'world.mjs',
    'material.mjs',
    'delivery.mjs',
  ]
    .map((name) => digest(readFileSync(path.join(__dirname, name))))
    .join(''),
)
const registry = new Map()
function register(backend) {
  if (
    registry.has(backend.id) ||
    !backend.version ||
    typeof backend.render !== 'function' ||
    typeof backend.preflight !== 'function'
  )
    throw Error('渲染执行端无效')
  registry.set(backend.id, Object.freeze(backend))
}
register({
  id: 'cycles',
  name: 'Cycles',
  version,
  capabilities: {
    rates,
    passes,
    views,
    devices: ['local', 'remote', 'together', 'auto'],
    resume: true,
    sampling: ['profile', 'efficient', 'uniform', 'neural'],
    temporal: true,
  },
  preflight: cycles.preflight,
  render: cycles.render,
})
function executor(id = 'cycles') {
  if (!registry.has(id)) throw Object.assign(Error('渲染执行端不可用'), { status: 422 })
  return registry.get(id)
}
const capabilities = () =>
  [...registry.values()].map(({ id, name, version, capabilities }) => ({ id, name, version, ...capabilities }))
module.exports = { executor, register, capabilities }
