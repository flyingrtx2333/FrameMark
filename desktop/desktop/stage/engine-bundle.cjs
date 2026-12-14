// One manifest for local jobs, remote transfers, reference scenes and executor hashes.
const { copyFile } = require('node:fs/promises')
const path = require('node:path')

const contract = ['../../shared/schemas/validate_shot.py', '../../shared/schemas/shot.v2.schema.json']
const conversion = ['engine.py', ...contract]
const runtime = [...conversion, 'cycles_setup.py', 'stage_motion.py', 'stage_lighting.py', 'stage_composite.py']
const engineFiles = runtime.map(file => path.basename(file))

async function copyEngine(dir, convert = false) {
  await Promise.all((convert ? conversion : runtime).map(file =>
    copyFile(path.join(__dirname, file), path.join(dir, path.basename(file)))))
}

module.exports = { copyEngine, engineFiles, runtime }
