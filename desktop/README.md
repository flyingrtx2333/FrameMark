# 帧章 FrameMark · 桌面版

[项目主页](../README.md) · [贡献指南](../CONTRIBUTING.md) · [三维演播厅使用说明](../docs/STAGE3D-MANUAL.md)

本目录是 FrameMark 仓库的桌面端模块，面向 macOS（Apple Silicon）与 Windows（x64），覆盖本地项目、剧本、资产、分镜、三维演播厅、生成和剪辑流程。复用仓库内的 FrameMark 品牌与图标，数据独立保存在本机，不与 iOS 自动同步；无需部署数据库或后端服务。

## 使用

安装后直接打开，不需要线上账号。项目、角色、场景、图片、视频和编辑草稿保存在本机。

- macOS：解压 ZIP，将「帧章」拖入应用程序；目前提供 Apple Silicon 版本。官网目前只提供 Windows 版下载，macOS 版仅本机临时签名，未做 Developer ID 签名与 Apple 公证，可按下文从源码运行 `npm run pack:mac` 自行打包。
- Windows：运行 EXE，选择安装目录；目前提供 x64 版本。官方安装包见[官网下载页](https://www.flyingrtx.com/apps/framemark)。
- 「个人中心 → 本地数据」可查看实际目录、导出备份和导入备份。备份包含素材，不包含接口密钥。
- 配置 AI 前即可创建项目、编辑剧本、按段落拆镜头、上传角色/场景图片、导入视频和合并成片。
- 分镜页「更多镜头操作 → 导入本机视频」将视频绑定到当前镜头。

默认数据目录为系统应用数据目录下的 `workspace`：macOS 通常位于 `~/Library/Application Support/FrameMark/workspace`；Windows 通常位于 `%APPDATA%/FrameMark/workspace`。以应用「本地数据」显示的路径为准。退出后再复制目录可获得额外的完整备份。

## 三维演播厅

在「我的项目」中打开剧集，选择「三维演播厅」。场景与分镜共用镜号、时长、画幅和采用版本。切到「短片」可调整音轨与剪辑，并导出成片。

实时视口使用 Three.js，离线渲染通过独立安装的 Blender 4.5 LTS 调用 Cycles（应用不捆绑 Blender，可用环境变量 `FRAMEMARK_BLENDER` 指定路径）。支持机位与关键帧、角色材质与光照、地形与散布、动作与表情、光追审片、多层 EXR 母版、渲染队列与双机协同。完整的操作说明、渲染参数、本机 API 与 Blender 路径见[三维演播厅使用说明](../docs/STAGE3D-MANUAL.md)；升级路线与实测数据见[三维演播厅升级路线](../docs/STAGE3D-ROADMAP.md)。

## AI 接口

在「个人中心 → AI 接口」配置自己的服务商。macOS 版将接口密钥加密保存在本机账户的私有目录，升级自钥匙串版时需重新填写 API Key。Windows 版使用系统密钥存储。生成结果下载到本机。接口调用仍需联网，由你所配置的服务商计费；本地拆分和本机视频导出不调用 AI。

- 文本：兼容 OpenAI `chat/completions` 的地址、模型名称和密钥。内置 OpenAI、DeepSeek、通义千问（阿里云百炼兼容模式）、智谱 GLM、月之暗面 Kimi、硅基流动、火山方舟、OpenRouter、Gemini 预设，也可填写自定义地址。
- 图片：兼容 OpenAI `images/generations` 的接口，支持返回图片 URL 或 Base64。
- 视频：方舟 `contents/generations/tasks` 协议，填写基础地址和视频模型编号。支持文本与图片参考，记录服务商任务编号并轮询结果。
- 视频也可选择本地 ComfyUI。选择单机或双机，填写 SSH 主机名和远端 ComfyUI 端口。帧章使用系统 SSH 配置与已信任的主机密钥访问两台机器。
- HTTPS 服务商可用；本机模型可使用 `http://127.0.0.1` 或 `http://localhost`。
- 只在使用 Seedance 角色参考时要求方舟素材编号。桌面版不代办方舟真人审核或素材入库。

「测试文本连接」会向所填服务商发送一次极短的文本请求以验证地址、模型与密钥，界面会显示测试中、成功或失败的结果。

### 本地 MiniMax H3 Q3

- 双机模式由编码机保存 conditioning，再传到生成机采样和解码。单机模式在编码完成且队列空闲后通过所填脚本重启 ComfyUI，释放模型占用，再继续生成。
- 两端需预先部署对应的 H3、GGUF、conditioning 缓存节点及模型。当前工作流输出 480p，支持纯文字、多张图片和一段视频画面参考。
- 「AI 接口」和「生成记录」显示机器连接和队列。生成记录和分镜预览显示当前阶段与机器上报的采样步数。生成成功后自动保存视频，并绑定到提交时的分镜。

不要把密钥写入源码、文件名或接口地址。退出程序会中断本机处理；已提交的外部视频任务可能继续计费，重开后先凭记录中的任务编号到服务商核对，避免重复提交。

## 本版范围

已实现：本地项目/剧集、剧本、规则拆分、资产库与版本、选角绑定、分镜编辑、草稿和历史、本机图片/视频/GLB 导入、可配置 AI 图文及视频调用、生成记录、模板草稿与使用、创作助手、三维演播厅、短片多轨剪辑、备份恢复、浅色/深色主题。

短片剪辑支持视频、图片和纯色片段，裁切、排序、变速、音量、转场、滤镜、调色、后期、画面调整、多轨音频、字幕与文字图层、RIFE 补帧和超分；可导出硬件极速或高画质 MP4，并生成封面与 SRT 字幕。

与云端的区别：

- 规则拆分按场次和空行处理，不等同于 AI 对故事的理解分析。
- 没有云端账号、钱包充值、团队、MCP 服务或跨设备同步，不会读取线上项目。
- 方舟接入仅支持文字和图片参考。自动尾帧衔接、云端音色合成/克隆、背景移除等专用服务暂未接入。
- 短片导出暂不支持变换与关键帧，遇到时会明确拒绝并保留草稿，避免静默丢失编辑内容。
- 分镜预演字幕来自分镜台词，短片可从时间线添加字幕，也可使用已保存的字幕轨生成带字幕 MP4。封面来自实际视频帧。
- 实际 AI 付费生成使用已配置服务商。

## 开发与验证

从 FrameMark 仓库根目录先执行 `cd desktop`。

Node.js 22.12+（原生 SQLite 建议使用 22.13+ 或当前 LTS）。

```sh
npm ci
npm start
npm run build
npm run check
npm run pack:mac
npm run pack:win
```

`npm run dev` 只启动前端调试服务器。完整桌面功能使用 `npm start`。在 macOS 上，`npm start` 会重新构建并打开「帧章.app」，`npm run desktop` 打开现有应用包，首次使用时会先构建。也可以直接从 Finder 打开应用。安装包输出至 `release/`，不进入 Git。首次安装 Electron 与打包视频引擎需要联网。

`npm run check` 运行样式、架构、类型与单元测试检查。架构说明见[模块索引](../docs/ARCHITECTURE-MAP.md)与[桌面端地图](../docs/ARCH-DESKTOP.md)，开发约定见 [AGENTS.md](AGENTS.md)。

开发验收使用 `FRAMEMARK_DESKTOP_DATA` 与 `FRAMEMARK_DESKTOP_USER_DATA` 隔离测试数据。用户日常运行无需设置环境变量。

## Windows 官网发布

[官网下载页](https://www.flyingrtx.com/apps/framemark)与 Windows 客户端共用 [latest.json](https://www.flyingrtx.com/downloads/framemark/windows/latest.json)。从 0.1.1 起，启动时会检查版本，也可在「本机总览」检查更新。用户确认后打开官网下载页，手动安装。

1. 在 `desktop/` 运行 `npm version patch --no-git-tag-version`，再运行 `npm run pack:win`。在 Windows 上确认新版可启动，使用独立测试目录检查默认配置。
2. 在有官网 SSH 部署权限的机器上，将验收过的安装包放入 `release/`，运行 `python3 scripts/publish-windows.py <官网 SSH 别名>`。脚本读取当前版本，校验上传内容，保留旧版，最后切换版本清单。重复使用同一版本号发布不同文件或回退版本会被拒绝。
3. 核对官网下载的安装包与 `release/` 中的 SHA-256 记录。分享[固定下载链接](https://www.flyingrtx.com/downloads/framemark/windows/FrameMark-Setup.exe)即可获取当前版本。

网站增量部署需保留 `dist/downloads/framemark/windows/` 下的发布文件。

## 安装包状态

macOS 使用本机临时签名，尚未做 Developer ID 签名和 Apple 公证。Windows 安装包尚未签名；在 macOS 上交叉打包不代表 Windows 安装和运行已实测。正式对外分发应补齐各平台签名，并在目标系统实测。

## 第三方许可

随包附带 FFmpeg 的许可证、来源地址及上游说明，位于应用资源目录。第三方依赖保留各自许可证；仓库整体采用 MIT 许可证，见[根目录 LICENSE](../LICENSE)。
