# Repository Guidelines

## Project Structure & Module Organization

FrameMark includes an iOS app (`FrameMark.xcodeproj`, `FrameMark/`, `FrameMarkLiveActivity/`) and a macOS/Windows desktop client (`desktop/`). Before scanning the repo, read [Architecture Map](docs/ARCHITECTURE-MAP.md) to locate modules directly. Desktop-specific rules are in [desktop/AGENTS.md](desktop/AGENTS.md); run desktop npm commands from `desktop/`. Design notes and release instructions live in `design/`, `docs/`, and `TESTFLIGHT.md`.

## 全局硬约束（Always-On）

- **三维渲染设备**：所有三维渲染任务（预览、试帧、画质验收、跑分、正式出片）只使用 **RTX 4080** 节点，禁止在本机 MacBook Air 上使用 CPU 或 GPU 渲染。启动前核对实际渲染设备；4080 不可用时暂停并说明原因，禁用本机回退。
- **视频剪辑原声**：视频默认使用当前版本自带的原声，音画同步裁切、移动和变速；更换视频版本时同步使用新版原声。仅用户明确要求时分离到独立音轨。

## 按需查阅文档（Progressive Disclosure）

仅在涉及对应领域时读取以下文档，避免常驻膨胀：
- 仓库模块地图与拆解规范：[docs/ARCHITECTURE-MAP.md](docs/ARCHITECTURE-MAP.md)
- 三维演播厅开发指引与 UE5 对标：[docs/STAGE3D-GUIDELINES.md](docs/STAGE3D-GUIDELINES.md)
- 三维技术路线与实测基线：[docs/STAGE3D-ROADMAP.md](docs/STAGE3D-ROADMAP.md)
- 角色制作开发清单（P0/P1）：[docs/STAGE3D-CHECKLIST.md](docs/STAGE3D-CHECKLIST.md)
- 真人写实 DeepSeek 七幕试片标准（75s / 24fps / 41 通道 EXR）：[docs/STAGE3D-DEEPSEEK-PILOT.md](docs/STAGE3D-DEEPSEEK-PILOT.md)
- 短剧创作文案与提示词规范：[docs/SHORT-DRAMA-WRITING.md](docs/SHORT-DRAMA-WRITING.md)
- 凑企鹅、千早爱音出场时，沿用《才充了五分钟》干扰线参考版的[固定配音与音效](docs/PENGUIN-ANON-VOICES.md)。

## Build, Verification & Style

- **Desktop**：在 `desktop/` 下运行 `npm run check`（样式 + 架构门禁 + 契约测试）与 `npm run build`。
- **iOS**：在 Xcode 打开 `FrameMark.xcodeproj` 运行 `FrameMark` scheme；离线检查用 `rtk proxy python3 -B scripts/verify.py`（可加 `--configuration Debug|Release`）。不要例行执行 `scripts/release_testflight.sh`。
- **代码风格**：Swift/Python 用 4 空格缩进；Swift 类型用 `UpperCamelCase`，属性/函数用 `lowerCamelCase`；提交用 `feat:`/`fix:`/`test:`/`docs:`/`ci:`/`chore:` 前缀；提交前检查 `git diff --check`。
