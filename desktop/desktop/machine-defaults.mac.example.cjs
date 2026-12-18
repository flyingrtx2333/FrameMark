// 可选的 macOS 本机默认配置，复制为 machine-defaults.mac.cjs 后填写；该文件仅本机使用，不进入 Git。
// 留空时由应用内「AI 接口」或渲染设置中的值决定，不影响其他功能。
module.exports = {
  encodeHost: '', // 编码机 SSH 主机名或别名
  renderHost: '', // 生成/渲染机 SSH 主机名或别名
  stageGpu: '', // 三维渲染节点的 GPU 名称，例如 NVIDIA GeForce RTX 4080 Laptop GPU
}
