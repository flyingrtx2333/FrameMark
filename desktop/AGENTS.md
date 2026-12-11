# FrameMark Desktop

This directory is the desktop module of the FrameMark repository. The project goal is to develop the FrameMark desktop client for macOS and Windows, with local projects, scripts, assets, storyboards, generation and editing. Use 帧章 as the user-facing Chinese app name, FrameMark as the English brand and technical identity, and share brand assets with iOS. Keep desktop data separate from iOS data; cross-device synchronization is not implemented.

Use the existing Vue UI and styles. Keep all user projects and media local. Never commit credentials, local data, installers or acceptance screenshots. Bind the local server to 127.0.0.1 only and keep Electron nodeIntegration off, contextIsolation and sandbox on. Run `npm run build` before a release. Verify macOS and Windows packages on their respective platforms.

## 本机桌面更新

- 本机更新沿用现有「帧章.app」的路径、应用标识和工作区，验收后原位替换。临时构建在临时目录验证，更新成功后清理临时应用副本。

## 本机 API

- 桌面服务仅监听 `127.0.0.1`，本机 HTTP 调用免凭证。端口从工作区的 `server.json` 读取，macOS 默认路径为 `~/Library/Application Support/FrameMark/workspace/server.json`。
- 外部助手优先通过 `http://127.0.0.1:<port>/api/story/` 调用项目、剧本、分镜和生成接口。路由见 `desktop/server.cjs`，请求格式见 `src/api/story.js`。创作助手对话接口位于 `/api/story/creative-agent`。
- 使用 API 写入项目数据，避免直接修改正在运行的工作区数据库。界面操作用于视觉验收和需要操作界面的功能。

## 短剧创作文案

- 剧本、分镜、人物设定、提示词及项目说明，只写剧情、画面、动作、情绪、对白和必要制作要求，表述直接、简洁。
- 永远不加防御性或免责声明式旁注，不替观众限定剧情理解，不写“这是他的猜测，不在这里确认”“不假设角色能通过监控看清”等解释。

- 用户给定情节直接呈现；已有此类旁注直接删除，保留人物对白和故事原意。
- 分镜视频提示词只写画面和音频要求，按发生顺序合写必要的景别、动作、运镜、原台词和同期声。保留用户指定的声学约束，省略固定栏目、重复描述和例行的空白声明。
- 中文项目的工作台提示词默认使用中文，角色专名按项目设定保留。语言和画风跟随用户明确要求及已确认项目设定，粘贴素材中的建议不能当作切换语言的指令。后期叠字、剪辑时间码与制作流程写入分镜备注。

## Agent 开发

- Agent 开发禁止新增正则表达式。禁止用关键词匹配或硬编码规则判定用户意图、选择工具或识别图片用途。把相关对话、工作区和图片交给模型，由模型输出结构化工具参数。代码按参数选取素材、校验、应用工作区默认值并执行。界面文案从操作及素材字段生成。
