# FrameMark Desktop

This directory is the desktop module of the FrameMark repository. The project goal is to develop the FrameMark desktop client for macOS and Windows, with local projects, scripts, assets, storyboards, generation and editing. Use 帧章 as the user-facing Chinese app name, FrameMark as the English brand and technical identity, and share brand assets with iOS. Keep desktop data separate from iOS data; cross-device synchronization is not implemented.

Use the existing Vue UI and styles. Keep all user projects and media local. Never commit credentials, local data, installers or acceptance screenshots. Bind the local server to 127.0.0.1 only and keep Electron nodeIntegration off, contextIsolation and sandbox on. Run `npm run build` before a release. Verify macOS and Windows packages on their respective platforms.

## 本机桌面更新

- 本机更新沿用现有「帧章.app」的路径、应用标识和工作区，验收后原位替换。临时构建在临时目录验证，更新成功后清理临时应用副本。

## 短剧创作文案

- 剧本、分镜、人物设定、提示词及项目说明，只写剧情、画面、动作、情绪、对白和必要制作要求，表述直接、简洁。
- 永远不加防御性或免责声明式旁注，不替观众限定剧情理解，不写“这是他的猜测，不在这里确认”“不假设角色能通过监控看清”等解释。

- 用户给定情节直接呈现；已有此类旁注直接删除，保留人物对白和故事原意。
- 分镜视频提示词只写画面和音频要求，按发生顺序合写必要的景别、动作、运镜、原台词和同期声。保留用户指定的声学约束，省略固定栏目、重复描述和例行的空白声明。

## Agent 开发

- Agent 开发禁止新增正则表达式。禁止用关键词匹配或硬编码规则判定用户意图、选择工具或识别图片用途。把相关对话、工作区和图片交给模型，由模型输出结构化工具参数。代码按参数选取素材、校验、应用工作区默认值并执行。界面文案从操作及素材字段生成。
