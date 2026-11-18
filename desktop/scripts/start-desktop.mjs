import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('..', import.meta.url))
const rebuild = process.argv.includes('--build')

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

if (process.platform === 'darwin') {
  const { build } = require('../package.json')
  const platformDirectory = process.arch === 'arm64' ? 'mac-arm64' : 'mac'
  const bundle = join(root, build.directories.output, platformDirectory, `${build.productName}.app`)
  if (rebuild || !existsSync(join(bundle, 'Contents', 'Info.plist'))) run('npm', ['run', 'pack:dir'])
  const overrides = ['FRAMEMARK_DESKTOP_USER_DATA', 'FRAMEMARK_DESKTOP_DATA']
    .filter(name => process.env[name])
    .flatMap(name => ['--env', `${name}=${process.env[name]}`])
  run('open', overrides.length ? ['-n', ...overrides, bundle] : [bundle])
} else {
  if (rebuild) {
    run(process.execPath, [process.env.npm_execpath, 'run', 'build'])
  }
  run(require('electron'), ['.'])
}
