# 帧章 FrameMark

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.1-orange.svg)](desktop/package.json)
[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-000000?logo=apple&logoColor=white)](#下载与安装)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D6?logo=windows&logoColor=white)](#下载与安装)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![GitHub stars](https://img.shields.io/github/stars/flyingrtx2333/FrameMark?logo=github&color=yellow)](https://github.com/flyingrtx2333/FrameMark/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/flyingrtx2333/FrameMark?logo=github&color=blue)](https://github.com/flyingrtx2333/FrameMark/forks)
[![Last commit](https://img.shields.io/github/last-commit/flyingrtx2333/FrameMark?color=blueviolet&logo=git&logoColor=white)](https://github.com/flyingrtx2333/FrameMark/commits/main)

[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](desktop/package.json)
[![Vue 3](https://img.shields.io/badge/Vue-3-4FC08D?logo=vuedotjs&logoColor=white)](desktop/package.json)
[![Vite 7](https://img.shields.io/badge/Vite-7-646CFF?logo=vite&logoColor=white)](desktop/package.json)
[![Three.js](https://img.shields.io/badge/Three.js-0.187-000000?logo=threedotjs&logoColor=white)](desktop/package.json)
[![Node.js](https://img.shields.io/badge/node-%5E20.19%20%7C%20%3E%3D22.12-339933?logo=nodedotjs&logoColor=white)](desktop/package.json)
[![iOS 17+](https://img.shields.io/badge/iOS-17%2B-000000?logo=apple&logoColor=white)](ios/FrameMark.xcodeproj)
[![Swift](https://img.shields.io/badge/Swift-5-F05138?logo=swift&logoColor=white)](ios/FrameMark/)

帧章 FrameMark 是一个**本地优先的 AI 视频创作工作台**。它把剧本、分镜、角色与场景资产、AI 图片/视频生成、三维演播厅和短片剪辑放进同一个桌面应用：从一句创意到可导出的成片，项目、素材与草稿默认只保存在本机。

仓库同时包含原生 iOS 客户端，但当前主要开发方向是桌面端（`desktop/`，Vue 3 + Vite + Electron）。

![开始创作](docs/screenshots/home.jpg)

> 本文截图均来自隔离的演示工作区（演示项目《雾港来信》），使用文档专用的演示素材，不包含任何真实用户数据。

## 目录

- [为什么选择帧章](#为什么选择帧章)
- [界面预览](#界面预览)
- [功能详解](#功能详解)
  - [项目与剧本](#项目与剧本)
  - [资料库与资产](#资料库与资产)
  - [分镜工作台](#分镜工作台)
  - [短片剪辑](#短片剪辑)
  - [三维演播厅](#三维演播厅)
  - [创作助手](#创作助手)
  - [AI 接口](#ai-接口)
  - [生成记录与任务恢复](#生成记录与任务恢复)
  - [本机数据与备份](#本机数据与备份)
- [下载与安装](#下载与安装)
- [快速开始](#快速开始)
- [常见问题](#常见问题)
- [仓库结构](#仓库结构)
- [开发与验证](#开发与验证)
- [iOS 客户端](#ios-客户端)
- [参与贡献](#参与贡献)
- [Star 历史](#star-历史)
- [许可证](#许可证)

## 为什么选择帧章

- **本地优先，数据可控**：项目、素材、草稿和生成记录保存在本机 SQLite 与素材目录中；桌面端不需要线上账号，备份包含项目与素材但不包含接口密钥。
- **自带 AI 接入，不绑定单一服务商**：文本与图像兼容 OpenAI 协议，视频支持火山方舟协议、本机/远程 ComfyUI（MiniMax H3）以及多种算力服务商；没有 Key 也能完成项目管理、剧本、拆镜、导入素材、剪辑和导出。
- **创作链路完整**：剧本 → 分镜 → 角色/场景 → 图片与视频生成 → 三维演播厅 → 短片多轨剪辑 → MP4 成片，不用在多个工具之间搬运素材。
- **桌面级渲染与剪辑能力**：Three.js 实时视口 + 本机 Blender Cycles 离线渲染、多层 EXR 母版、光追审片；短片支持转场、调色、后期、字幕与文字图层、RIFE 补帧与超分。
- **跨平台**：macOS（Apple Silicon）与 Windows（x64），安装后开箱即用，无需部署数据库或后端服务。
- **开放源码**：整仓采用 MIT 许可证，桌面端与 iOS 客户端代码、架构文档与开发约定全部公开。

## 界面预览

| 开始创作 | 我的项目 |
| --- | --- |
| ![开始创作](docs/screenshots/home.jpg) | ![我的项目](docs/screenshots/projects.jpg) |

**项目设置与剧本**：左侧是剧集封面与剧本正文列表，右侧编辑剧本；顶部可切换项目设置、资料库、分镜、三维演播厅与短片。

![项目设置与剧本](docs/screenshots/script.jpg)

**资料库与选角**：从剧本提取角色、场景、道具和分镜素材，为角色绑定形象与音色。

![资料库与选角](docs/screenshots/assets.jpg)

**分镜工作台**：逐镜编辑提示词、出镜角色、分镜图与场景，右侧预览生成的视频，底部是镜头条。

![分镜工作台](docs/screenshots/storyboard.jpg)

**短片剪辑**：左侧片段工具面板，中间预览播放器，底部多轨时间线；支持变速、滤镜、后期、镜像、字幕、配乐与导出。

![短片剪辑](docs/screenshots/film.jpg)

| 角色库 | 场景库 |
| --- | --- |
| ![角色库](docs/screenshots/characters.jpg) | ![场景库](docs/screenshots/scenes.jpg) |

**AI 接口设置**：在一个面板内配置视频生成、文本与视觉、绘图与图片编辑、超分、补帧和声音生成，并测试连接。

![AI 接口设置](docs/screenshots/ai-settings.jpg)

## 功能详解

### 项目与剧本

- **开始创作**：首页输入故事创意或分镜想法，可直接附加图片、视频或剧本文本，选择画幅与目标时长快速开始；下方展示最近项目。
- **我的项目**：卡片展示封面、集数、更新时间与制作状态，支持搜索、排序、刷新与新建项目。
- **项目设置**：管理项目名称、画幅（16:9 / 9:16 / 1:1）、画面风格、剧集封面与剧本正文；支持多剧集与历史版本。
- **规则拆分**：按场次标题与空行将剧本拆分为镜头，自动识别地点、时间与对白，并提取角色；拆分前自动保存版本，可随时恢复。
- **时长与拆分设置**：设置目标总时长与单镜时长，在规则拆分与已配置的 AI 创作之间切换。
- **画面风格**：内置风格预设或跟随项目设置，作用于后续图片与视频生成。

### 资料库与资产

- **项目资料库**：按「全部场次 / 角色 / 场景 / 道具 / 分镜图 / 分镜视频」组织素材，支持重新提取、批量生成与画布编辑。
- **角色选角**：为镜头选择出镜角色、切换角色形象版本、绑定音色；角色支持 2D 素材与 3D 素材（GLB）。
- **场景与道具**：场景可按场次绑定并跨镜头复用；道具、分镜图与分镜视频按镜头归档。
- **全局资产库**：角色、场景、分镜图、风格、配乐、音效、声线统一管理，支持搜索、收藏、跨项目筛选与角色查重合并。
- **素材版本**：角色、场景与风格均支持多版本与锁定，历史版本不会覆盖当前采用版本。
- **素材导入**：支持常见图片、视频与未压缩、内嵌贴图的 GLB 模型；跨项目引用时按内容去重。

### 分镜工作台

- **镜头编辑**：逐镜编辑描述、画面提示词、台词、时长、景别/机位/运镜与出镜角色，可调整镜头顺序、拆分/合并、复制全部分镜与批量生成。
- **分镜图**：上传或生成分镜图，保留多张候选图并选择采用版本。
- **视频生成**：选择模型、分辨率与时长提交生成；支持参考图、首尾帧与视频历史，生成结果自动绑定到当前镜头。
- **镜头条**：底部横向镜头条展示每镜缩略图与时长，快速切换与预览整段分镜。
- **分镜预演**：按镜头顺序预览整集分镜，可导出预演视频并继续进入短片精剪。

### 短片剪辑

- **多轨时间线**：视频轨、音轨与字幕轨；支持添加片段、代理预览、删除所选、清理缺失片段。
- **片段工具面板**：位于预览左侧，集中放置片段时长、编辑分镜、变速、滤镜、后期、左右镜像与全局调整图层。
- **画面处理**：变速、滤镜、调色（色轮、曲线、匹配影调、人物/背景分区）、后期（模糊、遮罩、焦点关键帧）、胶片规格与画面调整。
- **字幕与文字**：多字幕轨、字幕预设与样式、横排/竖排、淡入淡出/逐字浮现等动效，以及文字图层；可导出 SRT 并生成带字幕 MP4。
- **音频**：保留各片段原声并随剪辑同步裁切、变速；支持多音轨、配乐库、音效库、音量与静音控制，以及人声/台词相关处理。
- **导出**：支持「极速 · 硬件」与「高画质」编码，可选 2K 等目标分辨率与帧率；支持 RIFE 补帧（48/60 FPS）与视频超分；导出前可查看分辨率、帧率、码率、音频与字幕信息。
- **封面**：从成片实际帧生成封面，或使用封面模板。

### 三维演播厅

在项目内切换到「三维演播厅」，即可为镜头搭建可离线出片的三维场景：

- **实时视口**：Three.js 渲染，透视/正交、机位监看、变换吸附，W/E/R 移动旋转缩放、I 插入关键帧、空格播放、方向键逐帧定位。
- **资产与场景**：GLB 导入与分块缓存、材质槽与光学材质、地形/树林/街区散布、水面、雨雪、材质节点。
- **角色与动画**：骨骼与表情、动作片段与时间线、BVH 动捕、表情 CSV、骨链与形变、布料模拟。
- **摄影机与光照**：对焦与景深、HDR 天空、雾与体积、平面反射、日光反弹、动态间接光、时序抗锯齿。
- **光追与离线渲染**：硬件光追（Metal RT / DXR 1.1）审片、连续光追、本机 Blender 4.5 LTS Cycles 离线渲染、多层 EXR 母版、渲染队列、续渲/校验修复与双机协同。

完整操作说明、渲染参数、本机 API 与 Blender 路径见[三维演播厅使用说明](docs/stage3d/MANUAL.md)；升级路线与实测数据见[三维演播厅升级路线](docs/stage3d/ROADMAP.md)。

### 创作助手

界面右侧的「创作 Agent」可在当前项目内用自然语言完成查询与修改：例如整理分镜、改写提示词、创建角色或场景素材、执行生成任务。助手基于当前工作区上下文输出结构化操作，关键写入在执行前请求确认；模型由你在「AI 接口」中配置的服务商提供。

### AI 接口

在「个人中心 → AI 接口」配置自己的服务商，所有配置只保存在本机：

| 能力 | 支持方式 |
| --- | --- |
| 文本与视觉 | 兼容 OpenAI `chat/completions`：OpenAI、DeepSeek、通义千问（阿里云百炼兼容模式）、智谱 GLM、月之暗面 Kimi、硅基流动、火山方舟、OpenRouter、Gemini，或自定义接口地址 |
| 图像 | 兼容 OpenAI `images/generations`（返回 URL 或 Base64），或本地 ComfyUI |
| 视频 | 火山方舟 `contents/generations/tasks`；本地 ComfyUI 上的 MiniMax H3（单机/双机）；优云智算、AutoDL、vgenv 等算力服务商 |
| 超分与补帧 | RealESRGAN 超分模型、RIFE 补帧，可选择本机或远程 SSH 主机 |
| 声音生成 | 远程 SSH 主机、音声模型与默认声线配置，可测试声音连接 |

- 接口密钥使用系统安全存储或本机加密目录保存，不写入项目、备份或日志。
- 「测试文本连接」会发送一次极短的文本请求验证地址、模型与密钥，并显示测试中、成功或失败的结果。
- 以阿里云百炼为例：文本服务商选择「通义千问」，模型 Code 填写百炼上的模型（如 `qwen-plus`），填入 API Key 后点击「测试文本连接」并保存即可。
- 本地 MiniMax H3 双机模式由编码机保存 conditioning、生成机采样解码；单机模式在编码完成后重启 ComfyUI 释放显存再继续生成。详细步骤见 [desktop/README.md](desktop/README.md#本地-minimax-h3-q3)。

### 生成记录与任务恢复

- **生成记录**：集中查看历史图片与视频任务、状态、提示词、耗时与结果文件，支持按项目/状态筛选与收藏。
- **任务恢复**：提交中的任务与本地生成队列在重启后可恢复；网络错误不会自动重复提交，避免重复计费。
- **失败保护**：提交结果不明时保留记录并锁定再次提交，可凭服务商任务编号核对；磁盘写入失败会暂停任务并保留原记录。

### 本机数据与备份

- **默认数据目录**：macOS 为 `~/Library/Application Support/FrameMark/workspace`，Windows 为 `%APPDATA%/FrameMark/workspace`；应用内「个人中心 → 本机总览 / 存储中心」可查看实际路径与空间占用。
- **存储结构**：SQLite 数据库保存项目、分镜、任务与配置；`media/` 保存图片、视频与音频等素材文件。
- **备份与恢复**：支持导出 `.framemark` 项目包（可只打包单个项目）与 JSON 备份，备份包含项目与素材，不包含接口密钥；导入时同编号记录会被覆盖。
- **本机 HTTP 服务**：只监听 `127.0.0.1`；Electron 渲染进程关闭 `nodeIntegration` 并启用 `contextIsolation` 与 `sandbox`。
- **网络访问**：只有在你主动调用已配置的 AI 服务商、检查更新或连接远程渲染节点时，应用才会访问网络。

## 下载与安装

- **Windows x64**：从[官网下载页](https://www.flyingrtx.com/apps/framemark)获取安装包，或使用[固定下载链接](https://www.flyingrtx.com/downloads/framemark/windows/FrameMark-Setup.exe)。当前安装包未签名，Windows 可能提示未知发布者；0.1.1 起启动时会检查官网版本清单，确认后跳转下载页手动安装。
- **macOS（Apple Silicon）**：官网目前只提供 Windows 版下载。macOS 版仅使用本机临时签名，未做 Developer ID 签名与 Apple 公证；请按[快速开始](#快速开始)从源码构建，或运行 `npm run pack:mac` 将安装包输出到 `desktop/release/`。首次打开若被系统拦截，可在「系统设置 → 隐私与安全性」中允许打开。
- **三维离线渲染**：应用不捆绑 Blender。使用三维演播厅的 Cycles 离线出片前，需自行安装 Blender 4.5 LTS，路径与远程节点要求见[三维演播厅使用说明](docs/stage3d/MANUAL.md#视口与离线渲染环境)。

## 快速开始

需要 Node.js 22.12+（原生 SQLite 建议使用 22.13+ 或当前 LTS）。首次安装 Electron 与打包视频引擎需要联网。

```sh
git clone https://github.com/flyingrtx2333/FrameMark.git
cd FrameMark/desktop
npm ci
npm start
```

- `npm start`：重新构建前端并打开「帧章.app」；`npm run desktop` 直接打开已有应用包。
- `npm run dev`：只启动前端调试服务器。
- `npm run build`：只构建前端；`npm run check`：样式、架构、类型检查与单元测试。
- `npm run pack:mac` / `npm run pack:win`：打包 macOS Apple Silicon ZIP / Windows x64 NSIS 安装包，输出到 `desktop/release/`。
- 开发验收可用 `FRAMEMARK_DESKTOP_DATA` 与 `FRAMEMARK_DESKTOP_USER_DATA` 隔离测试数据。

不配置任何 AI 接口也可以完成项目管理、剧本、拆镜、导入素材、剪辑和导出。更详细的使用说明见 [desktop/README.md](desktop/README.md)。

## 常见问题

**没有 AI API Key 能用吗？**
可以。项目管理、剧本编辑、规则拆镜、素材导入、分镜整理、短片剪辑与 MP4 导出都不依赖 AI；只有生成图片/视频、AI 改写与创作助手需要配置服务商。

**如何接入阿里云百炼？**
在「AI 接口 → 文本与视觉」中把接口地址选为「通义千问」（即百炼 OpenAI 兼容地址 `https://dashscope.aliyuncs.com/compatible-mode/v1`），模型 Code 填百炼模型名称，填入 API Key 后点击「测试文本连接」，成功并保存即可。

**Windows 提示未知发布者 / macOS 提示无法打开？**
当前安装包均未做正式代码签名与公证。Windows 可选择「仍要运行」；macOS 可在「系统设置 → 隐私与安全性」中允许打开，或自行打包并签名。

**三维演播厅必须用 Blender 吗？**
实时视口预览不需要 Blender；Cycles 离线出片、EXR 母版合成与部分材质计算需要本机安装 Blender 4.5 LTS，也可配置远程渲染节点。详见[三维演播厅使用说明](docs/stage3d/MANUAL.md)。

**项目素材会上传到云端吗？**
不会。项目、素材与草稿保存在本机；只有调用你配置的 AI 服务商、检查更新或连接远程节点时才会联网。官方不提供云端项目同步。

**支持哪些画幅与格式？**
项目画幅支持 16:9、9:16、1:1；成片导出为 MP4（H.264 / AAC）；字幕支持 SRT 与带样式字幕轨；三维母版支持多层 EXR。

**iOS 客户端能独立使用吗？**
「人生章节」可完全本地使用；「视频实验室」依赖官方 Flyingrtx 网关与账号服务，该线上服务不在本仓库中，自行构建时需配置自己的服务端。

## 仓库结构

| 路径 | 说明 |
| --- | --- |
| [`desktop/`](desktop/) | 桌面端（Vue 3 + Vite + Electron）：前端、Electron 主进程、本机 API、视频/三维渲染与测试 |
| [`ios/`](ios/) | iOS 工程目录：`FrameMark/` 客户端、`FrameMarkLiveActivity/` 实时活动、`FrameMark.xcodeproj`、`scripts/` 离线验证与发布脚本、`ci_scripts/` 云端预检、`docs/` 说明与发布文档 |
| [`docs/`](docs/) | 架构地图、三维演播厅与创作指南，入口见 [docs/README.md](docs/README.md) |
| [`docs/screenshots/`](docs/screenshots/) | README 界面截图（演示数据） |
| [`design/`](design/) | 设计概念稿与历史归档 |

更多文档：[三维演播厅使用说明](docs/stage3d/MANUAL.md) · [三维演播厅升级路线](docs/stage3d/ROADMAP.md) · [H3 人物替换方案与操作流程](docs/guides/H3-CHARACTER-REPLACEMENT.md) · [短剧创作规范](docs/guides/SHORT-DRAMA-WRITING.md) · [iOS 客户端说明](ios/docs/IOS-NOTES.md) · [发布说明](ios/docs/TESTFLIGHT.md)。

## 开发与验证

**桌面端**（在 `desktop/` 下运行）：

```sh
npm run check      # 样式、架构、类型检查与单元测试
npm run build      # 生产构建
npm run pack:mac   # 打包 macOS Apple Silicon ZIP
npm run pack:win   # 打包 Windows x64 NSIS 安装包
npm run locate -- film   # 按主题或符号定位模块
```

架构与约定：先读[模块索引](docs/ARCHITECTURE-MAP.md)，按任务选择[桌面端地图](docs/ARCH-DESKTOP.md)或[三维演播厅地图](docs/ARCH-STAGE.md)；桌面端开发约定见 [desktop/AGENTS.md](desktop/AGENTS.md)。

**iOS**（在仓库根目录运行，不访问生成接口、不消耗 AI 额度、不上传 TestFlight）：

```sh
python3 -B ios/scripts/verify.py
python3 -B ios/scripts/verify.py --configuration Debug
python3 -B ios/scripts/verify.py --configuration Release
```

验证脚本检查 Python 语法、plist 与改动空白；指定配置时额外构建不签名的 arm64 模拟器版本。工程为 `ios/FrameMark.xcodeproj`，最低支持 iOS 17。发布说明见 [ios/docs/TESTFLIGHT.md](ios/docs/TESTFLIGHT.md)。

## iOS 客户端

iOS 端是原生视频创作客户端，使用 SwiftUI、URLSession、AVFoundation 与系统框架，不引入第三方 App 依赖，Bundle ID 为 `com.flyingrtx.framemark`。

- **人生章节 / 故事礼物**：通过「写给谁 → 说故事 → 选照片 → 预览送出」把 3–12 张照片、开场/回忆/结尾原话与可选录音排成 45/60/90 秒的本地故事短片，H.264 720×1280 MP4 本地导出；编排为确定性规则，不上传素材。
- **视频实验室**：通过 Flyingrtx 网关提交 MiniMax H3 工作流，支持参考图、提示词优化、时长/画幅/分辨率、任务恢复与项目归档。Apple 登录与生成额度由官方线上服务提供，需要联网。**该线上网关与账号服务不在本仓库中**，自行构建 iOS 端时需配置自己的服务端，或仅使用本地功能。

本地数据、缓存、草稿保护与任务恢复的细节见 [ios/docs/IOS-NOTES.md](ios/docs/IOS-NOTES.md)；发布流程见 [ios/docs/TESTFLIGHT.md](ios/docs/TESTFLIGHT.md)，Xcode Cloud 接入见 [ios/docs/XCODE-CLOUD.md](ios/docs/XCODE-CLOUD.md)。

## 参与贡献

欢迎提交 Issue 与 Pull Request。开始前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要直接公开 Issue。

## Star 历史

[![Star History Chart](https://api.star-history.com/svg?repos=flyingrtx2333/FrameMark&type=Date)](https://star-history.com/#flyingrtx2333/FrameMark&Date)

## 许可证

除另有说明外，本仓库的代码与文档采用 [MIT License](LICENSE) 授权，Copyright (c) 2026 FrameMark。

- 第三方依赖、随应用分发的 FFmpeg、单独安装的 Blender 等保留各自许可证，详见 [desktop/README.md](desktop/README.md#第三方许可)。
- 仓库内的示例创作素材（如 `design/`）可能涉及第三方角色或作品，其权利归原权利人，不在 MIT 授权范围内。
- iOS 的官方线上服务（Flyingrtx 网关、账号与额度系统）不在本仓库中，也不在本许可证授权范围内。
