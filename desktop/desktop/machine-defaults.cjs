// 本机默认配置见可选的 machine-defaults.mac.cjs（模板：machine-defaults.mac.example.cjs）。
let macDefaults = { encodeHost: '', renderHost: '', stageGpu: '' }
if (process.platform === 'darwin') {
  try {
    macDefaults = require('./machine-defaults.mac.cjs')
  } catch {
    // 未配置本机默认值时为空白，不影响启动。
  }
}
module.exports = macDefaults
