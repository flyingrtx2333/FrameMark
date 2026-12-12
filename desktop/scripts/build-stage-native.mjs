import { mkdirSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const platform = { darwin: 'mac', win32: 'win' }[process.platform]
if (platform && (platform === 'mac' || process.arch === 'x64')) {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const source = path.join(root, 'native', 'stage')
  const cwd = path.join(root, '.vendor', platform, process.arch)
  const mac = platform === 'mac'
  const binary = path.join(cwd, mac ? 'stage-trace' : 'stage-trace.exe')
  const files = ['scene.hpp', 'trace.hpp', ...(mac ? ['metal.mm'] : ['dx12.cpp', 'build.cmd'])]
  const modified = statSync(binary, { throwIfNoEntry: false })?.mtimeMs || 0
  if (files.some((name) => statSync(path.join(source, name)).mtimeMs > modified)) {
    mkdirSync(cwd, { recursive: true })
    const result = mac
      ? spawnSync(
          'xcrun',
          [
            'clang++',
            path.join(source, 'metal.mm'),
            '-std=c++17',
            '-fobjc-arc',
            '-O3',
            '-arch',
            process.arch === 'arm64' ? 'arm64' : 'x86_64',
            '-framework',
            'Metal',
            '-framework',
            'Foundation',
            '-o',
            binary,
          ],
          { cwd, stdio: 'inherit' },
        )
      : spawnSync('cmd.exe', ['/d', '/c', 'call "' + path.join(source, 'build.cmd') + '"'], {
          cwd,
          stdio: 'inherit',
          windowsVerbatimArguments: true,
        })
    if (result.status !== 0) console.warn('未构建原生光照预览，保留 WebGL 预览')
  }
}
