# FrameMark Desktop

FrameMark desktop client for macOS and Windows. User-facing Chinese app name is `帧章`, English technical brand is `FrameMark`. Desktop data is strictly local and separate from iOS.

## 安全与发布红线

- Use the existing Vue UI and single stylesheet (`src/styles.css`, checked by `npm run check:styles`).
- Keep all user projects and media local. Never commit credentials, local data, installers, or acceptance screenshots.
- Local HTTP server binds `127.0.0.1` only. Keep Electron `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`.
- 本机桌面更新沿用现有「帧章.app」路径、应用标识和工作区，验收后原位替换；临时构建在临时目录验证并清理副本。
- Run `npm run check && npm run build` before finishing desktop changes or releasing.

## 本机 API

- 桌面服务仅监听 `127.0.0.1`，本机 HTTP 免凭证。端口从工作区 `server.json` 读取（macOS 默认 `~/Library/Application Support/FrameMark/workspace/server.json`）。
- 外部助手优先通过 `http://127.0.0.1:<port>/api/story/` 调用项目、剧本、分镜与生成接口（路由在 `desktop/server.cjs`，前端封装在 `src/api/story.js`，创作助手位于 `/api/story/creative-agent`）。使用 API 写入数据，避免直接修改运行中的 SQLite 数据库。

## 架构与 AI 维护规范

- **先看地图再搜索**：改动前先查阅 [../docs/ARCHITECTURE-MAP.md](../docs/ARCHITECTURE-MAP.md)。
- **垂直切片 & 文件大小红线**：新增功能按业务域拆分为小模块（单文件目标 ≤ 500 行，受 `npm run check:arch` 与 `scripts/architecture-budgets.json` 棘轮约束，禁止让存量巨石文件继续膨胀）。
- **契约优先**：Stage3D 场景交换变更必须同步更新 [shared/schemas/shot.v2.schema.json](shared/schemas/shot.v2.schema.json)。
- **快检闭环**：每次修改后执行 `npm run check`（< 3 秒完成样式、架构门禁、语法与契约测试）。

## Agent 开发红线

- Agent 开发禁止新增正则表达式（由 `npm run check:arch` 自动检查棘轮上限）。禁止用关键词匹配或硬编码规则判定用户意图、选择工具或识别图片用途。把对话、工作区和图片交给模型输出结构化参数，代码只负责按参数选材、校验、补默认值并执行。

## 按需查阅文档

- 三维演播厅开发指引（RTX 4080 独占渲染、场景交换、UE5 对标）：[../docs/STAGE3D-GUIDELINES.md](../docs/STAGE3D-GUIDELINES.md)
- 角色制作开发清单（P0-1 ~ P1-2）：[../docs/STAGE3D-CHECKLIST.md](../docs/STAGE3D-CHECKLIST.md)
- 真人写实 DeepSeek 七幕试片：[../docs/STAGE3D-DEEPSEEK-PILOT.md](../docs/STAGE3D-DEEPSEEK-PILOT.md)
- 技术路线与实测基线：[../docs/STAGE3D-ROADMAP.md](../docs/STAGE3D-ROADMAP.md)
- 短剧创作文案与提示词规范：[../docs/SHORT-DRAMA-WRITING.md](../docs/SHORT-DRAMA-WRITING.md)
- 凑企鹅、千早爱音出场时，沿用《才充了五分钟》干扰线参考版的[固定配音与音效](../docs/PENGUIN-ANON-VOICES.md)。
