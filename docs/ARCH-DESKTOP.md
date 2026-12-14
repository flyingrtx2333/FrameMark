# 桌面端 · 路径相对 desktop/

| 修改目标 | 入口与下游 |
|---|---|
| 启动、安全、设置 | desktop/main.cjs → server.cjs → routes/settings-routes.cjs |
| 本机 HTTP | src/api/story.js（会话 session.js、视频 compshare-h3.js）→ desktop/server.cjs → routes/ 下的 projects-and-quick、episodes、segments、library 各 *-routes.cjs |
| 持久化 | desktop/domain.cjs → store.cjs，SQLite WAL，按 parent 查询文档 |
| 工作台 | src/App.vue → router.js → views/StudioView.vue。先按功能读 src/composables/studio/use*.js，组件在 src/components/ |
| 视频 | useShotVideoExecution、useVideoHistoryAndEdit → desktop/services/video-orchestrator.cjs → video-local / video-cloud。供应商在 desktop/*-h3.cjs |
| 剪辑 | useFilmTimelineControls、useFilmClipMutations、useEpisodeExportAndCover → desktop/film.cjs、film-*、services/film-post-jobs.cjs |
| 剧本与分镜 | desktop/creative-script.cjs、storyboard.cjs、shot-prompt.cjs、services/creative-direction.cjs |
| 创作助手 | /api/story/creative-agent → desktop/creative-agent.cjs。进入同名目录，turn-planner 编排，tools 与 prompt 描述能力，source-resolver 解析引用，action-builder / action-enricher 组装，decision-handler 确认，executor 执行，presentation 展示 |
| 校验 | shared/types/domain.d.ts 数据、api.d.ts 请求参数、services.d.ts 服务注入、studio.d.ts 界面注入。tsconfig.json 已启用 noImplicitAny。按工厂名称查 *Deps。tsconfig.json、scripts/check-architecture.mjs、tests/。新增 routes/services/creative-agent 与工作台 composable 启用 @ts-check，前端不导入 Node/CJS |

分包见 vite.config.js。工作台弹窗随入口加载，三维模型、HDR 环境与面光源查找表由 src/stage/loaders.js 按需加载。核对构建时同时看单包和入口静态依赖总量。

助手缓存见 creative-agent/cache-usage.cjs。仅累计有服务商回执的规划请求，查询与返修合并，最近一次请求单独用于上下文占用。

三维独立见[演播厅地图](ARCH-STAGE.md)。桌面构建与本机安全规则见 [AGENTS.md](../desktop/AGENTS.md)。
