# 桌面端 · 路径相对 desktop/

| 修改目标 | 入口与下游 |
|---|---|
| 启动与恢复 | desktop/main.cjs → server.cjs → services/video-recovery.cjs。store.cjs 按索引读待恢复视频，统计缓存在写入时失效 |
| 本机 HTTP | src/api/story.js 保留公共入口，按功能读同目录的 projects、assets、generation、editing、stage。transport.js 管理网络、会话错误和流式响应。服务端在 desktop/routes/ |
| 首页与项目 | src/views/QuickHomeView.vue 管会话和新建，src/home/ 下 HomeProjects 管列表和封面，HomeCreation → HomeResourcePicker 管创作素材，QuickGenerator → QuickConversation 管快速生成和轮询。两种入口共用 useHomeAttachments |
| 进入项目 | ProjectDetailView.vue → projectEntry，按剧集顺序定位 → studio/session/useEpisodeLoad.js → studioEntry。路由、校验及客户端见 shared/contracts/studio.mjs，实现见 desktop/routes/studio-entry.cjs |
| 首屏读取 | desktop/domain.cjs → project-reads.cjs。紧凑模式只传剧集目录，SQLite 汇总时长和封面，按当前集批量读取采用版和活动视频，历史按需读取 |
| 工作台保存 | src/composables/useWorkbench.js → src/studio/session/workbenchDocument.js 串行写入，失败后取消依赖旧草稿的请求并同步。desktop/routes/studio-entry.cjs 负责草稿事务 |
| 工作台操作 | src/studio/workbench/ 下 useAssetEditor 管素材与版本，useAssetLibrary 管选取和分页，useShotAssets 管道具引用、音色和出镜，useWorkbenchJobs 管任务，useWorkbenchHistory 管历史与导入。types.d.ts 定义界面状态 |
| 工作台接口 | shared/contracts/workbench.mjs 统一历史、出镜、素材绑定与导出，数据见 shared/types/workbench.d.ts。desktop/routes/workbench-routes.cjs 保存与恢复，导出在 episodes-routes.cjs。旧服务兼容声明单列于 shared/types/legacy-api.d.ts |
| 工作台组装 | src/views/StudioView.vue 负责布局。src/studio/useStudio.js 组装模块，keys.js 定义注入键。子组件只取用到的模块。切换剧集时重建会话 |
| 剧本与分镜 | src/studio/script、shots → useShotDrafts、restoreShotDrafts、useShotCommands → desktop/creative-script.cjs、storyboard.cjs、shot-prompt.cjs |
| 素材与角色 | src/studio/assets、shots/useShotCast.js → src/composables/studio/useMediaLibraryPanel.js → desktop/routes/library-routes.cjs |
| 视频 | src/studio/generation → src/composables/studio/useShotVideoExecution、useVideoHistoryAndEdit → desktop/services/video-orchestrator.cjs → video-local / video-cloud |
| 剪辑 | src/studio/film/FilmWorkspace.vue、useFilmSession.js → src/composables/studio/useFilmTimelineControls、useFilmClipMutations、useEpisodeExportAndCover → desktop/film.cjs、services/film-post-jobs.cjs |
| 创作助手 | /api/story/creative-agent → desktop/creative-agent.cjs。进入同名目录，turn-planner 编排，tools 与 prompt 描述能力，source-resolver 解析引用，action-builder / action-enricher 组装，decision-handler 确认，executor 执行，presentation 展示 |
| 校验 | shared/types/ 中 domain 管数据，api 管请求与响应，services 管服务依赖，studio 管工作台依赖。脚本启用 @ts-check。tests/studio-bindings.test.mjs 检查模板、注入和组装，每个工厂至多八组直接依赖 |

在 desktop/ 运行 `npm run locate -- workbench` 或 `npm run locate -- film` 查看文件、行数和大小，`npm run locate -- saveFilm` 定位符号，`npm run locate -- api` 查看接口分组与共享路由。追加 `--deps` 展开直接依赖。优先只读当前功能，改跨模块行为再查 useStudio.js。脚本直接读取源码。

分包见 vite.config.js。剧本、素材、剪辑、三维与生成确认界面按需加载。核对构建时同时看单包和入口静态依赖总量。

助手缓存见 creative-agent/cache-usage.cjs。仅累计有服务商回执的规划请求，查询与返修合并，最近一次请求单独用于上下文占用。

三维独立见[演播厅地图](ARCH-STAGE.md)。桌面构建与本机安全规则见 [AGENTS.md](../desktop/AGENTS.md)。
