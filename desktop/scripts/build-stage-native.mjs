import { mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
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
  const files = [
    'scene.hpp',
    'trace.hpp',
    'light-sampling.inc',
    'restir-di.inc',
    'restir-gi.inc',
    'light-tree.inc',
    'shadow-paths.hpp',
    ...(mac ? ['metal.mm'] : ['dx12.cpp', 'dx12-dispatch.hpp', 'ray-budget.hpp', 'svgf.inc', 'restir.hpp', 'light-tree.hpp', 'emit.cpp', 'build.cmd']),
  ]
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
  if (mac && process.arch === 'arm64') {
    const input = path.join(source, 'reconstruct.mm')
    const library = path.join(cwd, 'stage-reconstruct.dylib')
    if (statSync(input).mtimeMs > (statSync(library, { throwIfNoEntry: false })?.mtimeMs || 0)) {
      mkdirSync(cwd, { recursive: true })
      const temp = library + '.' + process.pid
      const result = spawnSync(
        'xcrun',
        [
          'clang++',
          input,
          '-std=c++17',
          '-fobjc-arc',
          '-O3',
          '-arch',
          'arm64',
          '-dynamiclib',
          '-framework',
          'Metal',
          '-framework',
          'Foundation',
          '-o',
          temp,
        ],
        { cwd, stdio: 'inherit' },
      )
      if (result.status === 0) renameSync(temp, library)
      else {
        rmSync(temp, { force: true })
        rmSync(library, { force: true })
        console.warn('未构建 Metal 神经重建，使用 CPU')
      }
    }
  }
}
