const downloadPage = 'https://www.flyingrtx.com/apps/framemark'
const manifest = 'https://www.flyingrtx.com/downloads/framemark/windows/latest.json'

function versionParts(version) {
  const parts = typeof version === 'string' ? version.split('.') : []
  if (parts.length !== 3 || parts.some(part => {
    const value = Number(part)
    return !Number.isSafeInteger(value) || value < 0 || String(value) !== part
  })) throw new Error('版本号无效')
  return parts.map(Number)
}

async function checkWindowsUpdate(current, request) {
  const response = await request(manifest, {
    cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw new Error('检查更新失败')
  const { version } = await response.json()
  const latest = versionParts(version)
  const installed = versionParts(current)
  const index = latest.findIndex((value, i) => value !== installed[i])
  return { version, available: index >= 0 && latest[index] > installed[index], downloadPage }
}

module.exports = { checkWindowsUpdate }
