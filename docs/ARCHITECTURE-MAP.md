# FrameMark Architecture Map

面向开发者与 AI Agent 的仓库导航图。改动代码前先查本页定位入口，避免全仓盲搜。

## 1. 顶层边界

| 目录 | 定位 | 技术栈 | 验证命令 |
| :--- | :--- | :--- | :--- |
| `FrameMark/` + `FrameMarkLiveActivity/` | iOS 客户端（与桌面端数据独立） | Swift / SwiftUI / UIKit | `rtk proxy python3 -B scripts/verify.py` |
| `desktop/` | macOS / Windows 桌面客户端（主开发目录） | Electron 45 + Vue 3 + Vite 7 + Node 22+ + Three.js + Python Cycles | `cd desktop && npm run check && npm run build` |
| `desktop/native/stage/` | 原生光追 / 重建扩展 | C++ / DX12 / Metal (ObjC++) | `cd desktop && node scripts/build-stage-native.mjs` |
| `desktop/shared/` | 跨端 / 跨语言单源契约（`schemas/` JSON Schema + 校验器，`types/` TypeScript 领域类型） | JSON Schema / `.d.ts` / ESM / Python | `cd desktop && npm run check:types && npm test` |
| `docs/` | 设计、路线、实测基线与按需规范 | Markdown | — |
| `短剧/` | 短剧创作项目内容（与代码隔离） | Markdown / JSON | — |

---

## 2. Desktop 模块与关键入口

### 2.1 Electron 壳与本地服务（`desktop/desktop/`）

| 领域 | 入口文件 | 职责说明 |
| :--- | :--- | :--- |
| Electron 进程与安全 | `desktop/desktop/main.cjs` | 窗口管理、系统凭证（`safeStorage`）、Dock 角标、启动本地服务 |
| 本地 HTTP API | `desktop/desktop/server.cjs`（607 行）, `desktop/desktop/routes/*.cjs` | 监听 `127.0.0.1` 的 `/api/story/*` 与 `/media/*`；已垂直拆分为 `settings-routes`、`library-routes`、`segments-routes`、`episodes-routes`、`projects-and-quick-routes` |
| 持久化与领域服务 | `desktop/desktop/store.cjs`, `domain.cjs`, `services/*.cjs` | Node 内置 `node:sqlite`（WAL 文档表）、媒体缓存；服务层已拆分为 `film-post-jobs`、`comic-pipeline`、`creative-direction`、`asset-production`、`video-local`、`video-cloud`、`video-orchestrator` |
| AI 创作助手 | `desktop/desktop/creative-agent.cjs`（401 行）, `desktop/desktop/creative-agent/*.cjs`, `agent-*.cjs` | 拆分为 9 个 ≤500 行子模块：`tools`、`prompt`（KV 缓存前缀）、`presentation`、`source-resolver`、`action-builder`、`action-enricher`、`executor`、`decision-handler`、`turn-planner` |
| 视频生成后端 | `desktop/desktop/cloud-h3.cjs`, `local-h3.cjs`, `comfy-image.cjs`, `vgenv-model.mjs`, `h3-prompt.cjs` | 云端/本地视频与图像生成、提示词规范化 |
| 成片剪辑与后期 | `desktop/desktop/film.cjs`, `film-*.cjs`, `film-*.mjs`, `video-upscale.cjs` | FFmpeg 剪辑导出、字幕 ASS/SRT、调色、光影转场、RIFE 插帧、超分 |
| 剧本与分镜 | `desktop/desktop/creative-script.cjs`, `storyboard.cjs`, `scene-*.cjs`, `shot-prompt.cjs`, `production-rules.cjs` | 剧本拆分、分场、角色三视图、制片规则 |

### 2.2 前端工作台（`desktop/src/`）

| 目录 | 入口 / 核心文件 | 职责说明 |
| :--- | :--- | :--- |
| 应用入口与样式 | `src/main.js`, `src/App.vue`, `src/router.js`, `src/styles.css` | 路由挂载与**唯一全局样式表**（`check:styles` 禁止组件内 `<style>`） |
| API 客户端 | `src/api/story.js` | 封装 `/api/story/*` HTTP 调用 |
| 核心页面 | `src/views/StudioView.vue`, `QuickHomeView.vue`, `CharacterLibraryView.vue`, `SceneLibraryView.vue` | 创作工作台、首页、角色库、场景库 |
| 通用组件 & 状态 | `src/components/*.vue`, `src/composables/*.js`, `src/composables/studio/*.js`, `src/utils/*.js` | 播放器、时间轴、创作助手面板；工作台领域已拆出 11 个 `@ts-check` composable（`useFilmTimelineControls`、`useFilmClipMutations`、`useEpisodeExportAndCover`、`useVideoHistoryAndEdit`、`useStudioUpscale`、`useStudioRife`、`useContinuityFrameModal`、`useContinuityFramePicker`、`useVideoReferencePicker`、`useCustomReferenceUploader`、`useFilmstripDragDrop`、`useMediaLibraryPanel`、`useShotVideoExecution` 等） |
| 三维前端导演台 | `src/stage/StageEditor.vue`, `StageInspector.vue`, `viewport.js`, `SurfaceSlots.vue` | Three.js 实时预览、时间轴、材质槽、灯光与导演表演控制 |

### 2.3 三维演播厅管线（`desktop/desktop/stage/` + `desktop/native/stage/`）

```text
StageEditor.vue (Three.js 实时预览)
   │ HTTP /api/story/stage/*
   ▼
service.cjs (校验 & 工程持久化) ──► bake.mjs (动画/材质/骨骼烘焙 -> shot.json + rig-*.glb)
                                          │ 契约: desktop/shared/schemas/shot.v2.schema.json
                                          ▼
                                   executors.cjs (调度 RTX 4080 节点)
                                          │
                                          ▼
                   engine.py + portrait.py + transport.py + variance.py + linear.py
                   (Blender Cycles / OptiX 41 通道 EXR 渲染与分层降噪重建)
```

---

## 3. 架构演进与防膨胀规则（由 `npm run check:arch` 强制执行）

1. **文件大小棘轮（Anti-Monolith Ratchet）**
   - **新文件与普通文件**：硬上限 **500 行**（`.vue` / `.js` / `.cjs` / `.mjs` / `.ts` / `.py`）。
   - **存量巨石文件**（记录在 `desktop/scripts/architecture-budgets.json`）：只允许缩小，不允许超过当前行数上限。每次重构拆小后，同步下调 `architecture-budgets.json` 中的预算值。
2. **存量优先拆解热点（已收紧棘轮）**
   - `desktop/desktop/creative-agent.cjs`：**已完成彻底拆解**（2,450+ → 401 行，已移出巨石清单，回归 ≤ 500 行标准约束）
   - `desktop/desktop/server.cjs`：**已完成垂直切片**（3,419 → 607 行，缩减 82.2%，仅保留组合根与 HTTP 传输壳）
   - `desktop/src/views/StudioView.vue`（5,658 行，原 8,220，已抽离 11 个领域 composable）→ 后续可继续拆模板子视图与剩余表单逻辑
   - `desktop/src/views/QuickHomeView.vue`（1,799 行）、`desktop/src/stage/StageEditor.vue`（1,741 行）→ 拆子面板与状态逻辑
   - `desktop/desktop/stage/engine.py`（1,581 行）→ 拆分为独立可测阶段（world / rig / material / lighting / render）
3. **跨进程、安全与类型检查边界**
   - `desktop/src/`（Renderer）禁止引入 Node 专属 `.cjs` 服务端文件（仅允许导入纯算法 `.mjs` 工具模块）。
   - `desktop/desktop/main.cjs` 必须保持 `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`。
   - Agent 目录文件禁止新增正则表达式（由 `architecture-budgets.json` 跟踪棘轮上限）。
   - 所有垂直切片目录（`shared/schemas/`、`desktop/routes/`、`desktop/services/`、`desktop/creative-agent/`、`src/composables/studio/`）及核心契约文件强制开启 `// @ts-check`，由 `npm run check:types`（TypeScript `tsc --noEmit` + `shared/types/domain.d.ts`）实时校验。
4. **验证闭环**
   - 改动桌面端后运行 `cd desktop && npm run check`（样式检查 + 架构门禁 + TypeScript 类型检查 + Node 契约测试）。
