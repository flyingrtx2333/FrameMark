const { stat } = require('node:fs/promises')

// Use the uploaded manifest instead of embedding asset lists in PowerShell.
// A warm node attaches all cached assets and starts Blender in one SSH call.
const attach = String.raw`
$cache = Join-Path (Split-Path -Parent (Get-Location).Path) 'cache'
$assets = Get-Content -LiteralPath assets.json -Raw -Encoding UTF8 | ConvertFrom-Json
$missing = $false
foreach ($entry in $assets.PSObject.Properties) {
  $name = $entry.Name
  if ($name -cnotmatch '^[a-f0-9-]+\.[a-z0-9]+$' -or $entry.Value -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid asset' }
  $dest = Join-Path $cache ($entry.Value + [IO.Path]::GetExtension($name))
  if (!(Test-Path -LiteralPath $dest -PathType Leaf)) {
    $part = Join-Path incoming $name
    if ($promote -and (Test-Path -LiteralPath $part -PathType Leaf)) {
      if ((Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ne $entry.Value) { throw 'Asset checksum mismatch' }
      Move-Item -LiteralPath $part -Destination $dest
    } else {
      $missing = $true
      Write-Output ('FM_MISSING ' + $name)
      continue
    }
  }
  if (!(Test-Path -LiteralPath $name)) {
    New-Item -ItemType HardLink -Path $name -Target $dest | Out-Null
  }
}
if ($missing) { New-Item -Force -ItemType Directory incoming | Out-Null; exit 0 }
Write-Output 'FM_SCENE_READY'
`

async function launch({ machine, target, assets, command, line, ready }) {
  const missing = new Set()
  let started = false
  let uploadedBytes = 0
  const collect = (row) => {
    if (started) return line(row)
    if (row === 'FM_SCENE_READY') {
      started = true
      ready(assets.size - missing.size, missing.size, uploadedBytes)
    } else if (row.startsWith('FM_MISSING ') && assets.has(row.slice(11))) {
      missing.add(row.slice(11))
    }
  }
  const run = (promote) => machine.run(
    "Set-Location -LiteralPath '" + target + "'; $promote=$" + promote + attach + command,
    { line: collect },
  )
  await run(false)
  if (started) return
  if (!missing.size) throw Error('未收到节点场景确认')
  // An interrupted SCP cannot publish a partial file into the shared cache.
  const files = Array.from(missing, (name) => assets.get(name))
  for (const file of files) uploadedBytes += (await stat(file)).size
  for (let i = 0; i < files.length; i += 32)
    await machine.upload(files.slice(i, i + 32), target + '/incoming/')
  await run(true)
  if (!started) throw Error('节点缺少场景素材')
}

module.exports = { launch }
