# 帧章 FrameMark

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platform: macOS · Windows](https://img.shields.io/badge/platform-macOS%20Apple%20Silicon%20%7C%20Windows%20x64-lightgrey.svg)](#下载与安装)
[![Node.js](https://img.shields.io/badge/node-%5E20.19%20%7C%20%3E%3D22.12-339933.svg)](desktop/package.json)

帧章 FrameMark 是一个本地优先的视频创作工作台。它把剧本、分镜、角色与场景资产、AI 图片/视频生成、三维演播厅和短片剪辑放进同一个桌面应用，项目、素材与草稿默认只保存在本机。仓库同时包含原生 iOS 客户端，但当前主要开发方向是桌面端（`desktop/`）。

## 功能概览

| 模块 | 能做什么 |
| --- | --- |
| 项目与剧本 | 本地项目与剧集管理；编辑剧本，按场次和空行规则拆分为镜头，再调整分镜、台词、时长与画幅 |
| 资产库与版本 | 角色、场景、道具（帧）、风格、音色、音乐、音效等素材库；多版本、收藏、跨项目引用与去重；支持图片、视频和 GLB 三维模型 |
| AI 生成 | 文本/图像走 OpenAI 兼容接口；视频支持火山方舟协议、本机或双机 ComfyUI（MiniMax H3）及算力服务商；生成记录、任务恢复与防重复提交保护 |
| 创作助手 | 在项目内用自然语言查询与修改项目、创建素材、执行任务，关键操作执行前确认 |
| 三维演播厅 | Three.js 实时视口，机位与关键帧、角色材质与光照、地形与散布、动作与表情；离线渲染调用本机 Blender 4.5 LTS Cycles，支持光追审片、多层 EXR 母版、渲染队列与双机协同 |
| 短片剪辑 | 多轨时间线，视频/图片/纯色片段，裁切、排序、变速、转场、滤镜、调色、后期、画面调整、多轨音频、字幕与文字图层、RIFE 补帧、超分；导出硬件极速/高画质 MP4、封面与 SRT 字幕 |
| 本机数据 | SQLite 与本地素材文件；`.framemark` 项目打包、备份与恢复；浅色/深色主题 |

## 下载与安装

- **Windows x64**：从[官网下载页](https://www.flyingrtx.com/apps/framemark)获取安装包，或使用[固定下载链接](https://www.flyingrtx.com/downloads/framemark/windows/FrameMark-Setup.exe)。0.1.1 起启动时会检查官网版本清单，确认后跳转下载页手动安装。
- **macOS（Apple Silicon）**：官网目前只提供 Windows 版下载。macOS 版仅使用本机临时签名，未做 Developer ID 签名与 Apple 公证；请按[快速开始](#快速开始)从源码构建，或运行 `npm run pack:mac` 将安装包输出到 `desktop/release/`。首次打开若被系统拦截，可在「系统设置 → 隐私与安全性」中允许打开。
- **三维离线渲染**：应用不捆绑 Blender。使用三维演播厅的 Cycles 离线出片前，需自行安装 Blender 4.5 LTS，路径与远程节点要求见[三维演播厅使用说明](docs/STAGE3D-MANUAL.md#视口与离线渲染环境)。

## 快速开始

需要 Node.js 22.12+（原生 SQLite 建议使用 22.13+ 或当前 LTS）。首次安装 Electron 与打包视频引擎需要联网。

```sh
git clone https://github.com/flyingrtx2333/FrameMark.git
cd FrameMark/desktop
npm ci
npm start
```

`npm start` 会重新构建前端并打开「帧章.app」；`npm run dev` 只启动前端调试服务器；`npm run build` 只构建前端。安装包输出到 `desktop/release/`，不进入 Git。

不配置任何 AI 接口也可以完成项目管理、剧本、拆镜、导入素材、剪辑和导出。需要生成能力时，在「个人中心 → AI 接口」配置自己的服务商：

- 文本 / 图像：兼容 OpenAI 协议，内置 OpenAI、DeepSeek、通义千问（阿里云百炼兼容模式）、智谱 GLM、月之暗面 Kimi、硅基流动、OpenRouter、Gemini 预设，也支持自定义地址。
- 视频：火山方舟 API，或本机 / 远程 ComfyUI 上的 MiniMax H3 工作流。
- 接口密钥保存在本机安全存储中，不写入项目备份；调用费用由你所配置的服务商收取。

更详细的使用说明见 [desktop/README.md](desktop/README.md)。

## 数据与隐私

- 桌面端不需要线上账号。项目、素材与草稿保存在本机：macOS 通常为 `~/Library/Application Support/FrameMark/workspace`，Windows 通常为 `%APPDATA%/FrameMark/workspace`，以应用内「本地数据」显示的路径为准。
- 本机 HTTP 服务只监听 `127.0.0.1`；Electron 渲染进程关闭 `nodeIntegration` 并启用 `contextIsolation` 与 `sandbox`。
- 只有在你主动调用已配置的 AI 服务商、检查更新或连接远程渲染节点时，应用才会访问网络。
- 备份包含项目与素材，不包含接口密钥。不要把密钥写入源码、文件名或接口地址。

## 仓库结构

| 路径 | 说明 |
| --- | --- |
| [`desktop/`](desktop/) | 桌面端（Vue 3 + Vite + Electron）：前端、Electron 主进程、本机 API、视频/三维渲染与测试 |
| [`FrameMark/`](FrameMark/) | iOS 客户端（SwiftUI + AVFoundation） |
| [`FrameMarkLiveActivity/`](FrameMarkLiveActivity/) | iOS 实时活动组件 |
| [`docs/`](docs/) | 架构地图、三维演播厅、iOS 与发布说明，入口见 [docs/ARCHITECTURE-MAP.md](docs/ARCHITECTURE-MAP.md) |
| [`design/`](design/) | 设计概念稿与历史归档 |
| [`scripts/`](scripts/) | iOS 离线验证、清理与发布脚本 |
| [`短剧/`](短剧/) | 示例创作项目与写作规范 |
| [`ci_scripts/`](ci_scripts/) | Xcode Cloud 云端预检入口 |

更多文档：[三维演播厅使用说明](docs/STAGE3D-MANUAL.md) · [三维演播厅升级路线](docs/STAGE3D-ROADMAP.md) · [H3 人物替换方案与操作流程](docs/H3-CHARACTER-REPLACEMENT.md) · [短剧创作规范](docs/SHORT-DRAMA-WRITING.md) · [iOS 客户端说明](docs/IOS-NOTES.md) · [发布说明](TESTFLIGHT.md)。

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
python3 -B scripts/verify.py
python3 -B scripts/verify.py --configuration Debug
python3 -B scripts/verify.py --configuration Release
```

验证脚本检查 Python 语法、plist 与改动空白；指定配置时额外构建不签名的 arm64 模拟器版本。工程为 `FrameMark.xcodeproj`，最低支持 iOS 17。发布说明见 [TESTFLIGHT.md](TESTFLIGHT.md)。

## iOS 客户端

iOS 端是原生视频创作客户端，使用 SwiftUI、URLSession、AVFoundation 与系统框架，不引入第三方 App 依赖，Bundle ID 为 `com.flyingrtx.framemark`。

- **人生章节 / 故事礼物**：通过「写给谁 → 说故事 → 选照片 → 预览送出」把 3–12 张照片、开场/回忆/结尾原话与可选录音排成 45/60/90 秒的本地故事短片，H.264 720×1280 MP4 本地导出；编排为确定性规则，不上传素材。详见 [docs/LIFE-CHAPTER-MVP.md](docs/LIFE-CHAPTER-MVP.md)。
- **视频实验室**：通过 Flyingrtx 网关提交 MiniMax H3 工作流，支持参考图、提示词优化、时长/画幅/分辨率、任务恢复与项目归档。Apple 登录与生成额度由官方线上服务提供，需要联网。**该线上网关与账号服务不在本仓库中**，自行构建 iOS 端时需配置自己的服务端，或仅使用本地功能。

本地数据、缓存、草稿保护与任务恢复的细节见 [docs/IOS-NOTES.md](docs/IOS-NOTES.md)；发布流程见 [TESTFLIGHT.md](TESTFLIGHT.md)，Xcode Cloud 接入见 [docs/XCODE-CLOUD.md](docs/XCODE-CLOUD.md)。

## 参与贡献

欢迎提交 Issue 与 Pull Request。开始前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要直接公开 Issue。

## 许可证

除另有说明外，本仓库的代码与文档采用 [MIT License](LICENSE) 授权，Copyright (c) 2026 FrameMark。

- 第三方依赖、随应用分发的 FFmpeg、单独安装的 Blender 等保留各自许可证，详见 [desktop/README.md](desktop/README.md#第三方许可)。
- 仓库内的示例创作素材（如 `短剧/`、`design/`）可能涉及第三方角色或作品，其权利归原权利人，不在 MIT 授权范围内。
- iOS 的官方线上服务（Flyingrtx 网关、账号与额度系统）不在本仓库中，也不在本许可证授权范围内。
