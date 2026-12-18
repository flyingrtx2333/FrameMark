# 帧章 FrameMark · macOS / Windows

- Vue 组件仅用 src/styles.css（分域规则放 src/styles/*.css，由 styles.css 按序 @import）。项目与媒体只存本地，与 iOS 分离。勿提交凭证、本地数据、安装包或验收截图。
- HTTP 仅监听 127.0.0.1。Electron 禁用 nodeIntegration，开启 contextIsolation 与 sandbox。
- 助手优先用免凭证本机 API `http://127.0.0.1:<port>/api/story/`，端口见工作区 server.json（macOS 在 ~/Library/Application Support/FrameMark/workspace）。写入走 API，勿改运行中 SQLite。
- 按[地图](../docs/ARCHITECTURE-MAP.md)分域，单文件 ≤500 行，旧大文件只减不增，收紧 scripts/architecture-budgets.json。场景交换同步 shared/schemas/shot.v2.schema.json。
- Agent 禁增正则、关键词或硬编码意图判断。模型根据对话、工作区、图片输出工具和结构化参数，代码按参数选材、校验、补默认值与执行。
- 找文件先 `npm run locate -- map`（领域地图），再 `locate -- <主题|符号> [--deps|--focus]`；勿全量 `ls` 或整文件 `cat`。
- 在 desktop/ 修改后运行 `npm run check`，完成改动或发布前再运行 `npm run build`。本机更新用临时目录验收，原位替换帧章.app，保留路径、标识与工作区，清理临时副本。
