# 桌面端 · 路径相对 desktop/

找文件先 `npm run locate -- map`（按领域列出顶层模块），再用 `npm run locate -- <主题|符号> [--deps|--focus]` 定位；主题列表见 `npm run locate -- --help`。

## 启动与恢复
- 链路：`desktop/main.cjs` → `server.cjs` → `services/video-recovery.cjs`。
- `server.cjs` 是组合根：`server-route.cjs` 顶层 `/api` 分发，`server-upload.cjs` 请求体与上传，`server-vision.cjs` 视觉参考图缩放，`server-notify.cjs` 助手任务通知。
- `store.cjs` 按索引读待恢复视频；统计缓存在写入时失效。

## 本机 HTTP
- `src/api/story.js` 是公共入口，按功能读同目录 projects、assets、generation、editing、stage。
- `transport.js` 管网络、会话错误与流式响应；服务端在 `desktop/routes/`。

## 音声合成

- 配音、声线设计、参考录音克隆和版本试听都由本地服务的 `desktop/voice/remote.cjs` 调用 `https://api.flyingrtx.com/v1/audio/speech`，模型为 `voxcpm2`。状态查询用 `GET /v1/audio/voices`，客户端无权装卸共享模型。
- 在「AI 接口 → 音声生成」填入同时具备 `speech:use`、`speech:studio` 的个人密钥。优先读取本机凭证库，未设置时依次读取 `FLYINGRTX_TTS_API_KEY` 和用户目录下的 `.config/flyingrtx/tts/framemark.key`。密钥不随工作区或应用安装包分发。
- 网站接收本段台词、表演要求、必要的参考音频和已选权重的编号与摘要。小Y 使用 `xiaoyan`，自建声线使用 48 kHz 单声道 PCM16 参考音频。返回的 48 kHz PCM16 WAV 在本地去除头尾空白后存入 PCM24 编辑轨。原有成品和已选片段会保留。
- SSH 只负责训练素材处理、训练和检查点管理。合成节点必须已有对应的权重文件且摘要校验通过。语音调用失败时显示错误，不切换声线或重发。视频预约会等待本端在途片段完成，再阻止下一片段提交，直至视频任务结束。

## 首页与项目
- `src/views/QuickHomeView.vue` 管会话和新建。
- `src/home/`：HomeProjects 管列表与封面，HomeCreation → HomeResourcePicker 管创作素材。
- QuickGenerator → QuickConversation 管快速生成和轮询；两种入口共用 useHomeAttachments。

## 进入项目
- `ProjectDetailView.vue` → projectEntry，按剧集顺序定位 → `studio/session/useEpisodeLoad.js` → studioEntry。
- 路由、校验及客户端见 `shared/contracts/studio.mjs`，实现见 `desktop/routes/studio-entry.cjs`。

## 首屏读取
- `desktop/domain.cjs` → `project-reads.cjs`。
- 紧凑模式只传剧集目录；SQLite 汇总时长和封面，按当前集批量读取采用版与活动视频。
- `studio-jobs.cjs` 筛选恢复任务、成片和提案。

## 工作台同步与保存
- 首次 studioEntry，整集刷新 studioEpisode，局部 studioChanges。
- `src/studio/session/episodeChanges.js` 合并镜头和角色，保留未保存的提示词与时长。
- 保存：`src/composables/useWorkbench.js` → `src/studio/session/workbenchDocument.js` 串行写入；失败后取消依赖旧草稿的请求并同步。
- 草稿事务在 `desktop/routes/studio-entry.cjs`。

## 工作台操作
- `src/studio/workbench/`：useAssetEditor 管素材与版本，useAssetLibrary 管选取和分页。
- useShotAssets 管道具引用、音色和出镜；useWorkbenchJobs 管任务，useWorkbenchHistory 管历史与导入。
- `types.d.ts` 定义界面状态。

## 工作台接口
- `shared/contracts/workbench.mjs` 统一历史、出镜、素材绑定与导出；数据见 `shared/types/workbench.d.ts`。
- `desktop/routes/workbench-routes.cjs` → `desktop/revisions.cjs` 按域保存与恢复，恢复需带当前 revision。
- 导出在 episodes-routes.cjs；旧服务兼容声明单列于 `shared/types/legacy-api.d.ts`。

## 分镜导入与素材
- `desktop/shot-sheet.cjs` 读表，`shot-import.cjs` 校验预览与备份，`region-edit.cjs` 处理选区并采用新版本。

## 后台任务
- `src/api/jobs.js` → `jobPolling.js` 管观察周期，`jobReader.worker.js` 合并跨窗口在途读取。
- `desktop/local-jobs.cjs` 管本地执行和取消。

## 工作台组装
- `src/views/StudioView.vue` 负责布局；`src/studio/useStudio.js` → composeSession、composeShots、composeFilm。
- `keys.js` 定义注入键；子组件只取用到的模块；切换剧集时重建会话。

## 剧本与分镜
- `src/studio/script`、`shots` → useShotDrafts、restoreShotDrafts、useShotCommands。
- 下游：`desktop/creative-script.cjs`、`storyboard.cjs`、`shot-prompt.cjs`。

## 素材与角色
- `src/studio/assets`、`shots/useShotCast.js` → `src/composables/studio/useMediaLibraryPanel.js` → `useAssetPages.js`。
- → `POST /api/story/assets/query` → `desktop/asset-index.cjs` 筛选和游标分页，`frame-library.cjs` 组装当前页。

## 视频
- `src/studio/generation` → `src/composables/studio/useShotVideoExecution`、`useVideoHistoryAndEdit`。
- → `desktop/services/video-orchestrator.cjs` → video-local / video-cloud。

## 剪辑
- `src/studio/film/FilmWorkspace.vue`、`useFilmSession.js` → `src/composables/studio/` 的 useFilmTimelineControls、useFilmClipMutations、useEpisodeExportAndCover。
- → `desktop/film.cjs`（公共入口，仅转出）与 `services/film-post-jobs.cjs`。实现按职责拆在 film-media（探测与进程）、film-plan（导出计划）、film-export（编码合成）、film-subtitle（字幕）、film-preview（分镜预演）、film-tools（抽帧与音频等工具）、film-takes（补帧与后期）。

## 图片与剪辑编辑器
- `src/components/WorkbenchImageEditor.vue` → `src/composables/image/` 的选区、图层、绘制、合成与文件。
- `WorkbenchFilmEditor.vue` → `src/composables/film/` 的历史保存、播放、字幕和变速。

## 创作助手
- `/api/story/creative-agent` → `desktop/creative-agent.cjs`，进入同名目录。
- turn-planner 编排，tool-guide 按工作区提供说明，跨区用 lookup.tools。
- context-budget 缩减规划输入；agent-project-research 经 project-research-reads 按项目回查。
- source-resolver 解析引用，action-builder / action-enricher 组装，decision-handler 确认，executor 执行，presentation 展示。
- `CreativeAgent.vue` 面板：`CreativeAgentContextMeter.vue` 上下文占用与压缩，`useAgentAttachments.js` 参考图上传/拖放/资料库选择。

## 校验
- `shared/types/` 管数据和接口；`desktop/services/types.d.ts` 管服务依赖，`src/studio/ports.d.ts` 管工作台依赖。
- 脚本启用 `@ts-check`；`tests/studio-bindings.test.mjs` 检查模板、注入和组装，每个工厂至多八组直接依赖。

## 导航与构建
- `npm run locate -- workbench` / `film` 看文件、行数和大小；`npm run locate -- saveFilm` 定位符号；`npm run locate -- api` 看接口分组与共享路由。
- 追加 `--deps` 展开直接依赖；`npm run locate -- importShots --focus` 按同名符号列定义范围、调用、模板与路由。
- `npm run check:arch -- --hotspots` 看字节与长行提示。优先只读当前功能，改跨模块行为再查 useStudio.js。
- 分包见 vite.config.js；剧本、素材、剪辑、三维与生成确认界面按需加载。核对构建时同时看单包和入口静态依赖总量。
- 助手缓存见 `creative-agent/cache-usage.cjs`：仅累计有服务商回执的规划请求，查询与返修合并，最近一次请求单独用于上下文占用。
- 三维独立见[演播厅地图](ARCH-STAGE.md)。桌面构建与本机安全规则见 [AGENTS.md](../desktop/AGENTS.md)。
