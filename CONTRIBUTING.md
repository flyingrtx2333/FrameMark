# 参与贡献

感谢愿意为帧章 FrameMark 出一份力。Issue 与 Pull Request 可以使用中文或英文。

## 开始之前

1. 阅读[模块索引](docs/ARCHITECTURE-MAP.md)，按任务选择[桌面端地图](docs/ARCH-DESKTOP.md)或[三维演播厅地图](docs/ARCH-STAGE.md)。
2. 阅读开发约定：[AGENTS.md](AGENTS.md) 与 [desktop/AGENTS.md](desktop/AGENTS.md)。
3. 确认改动范围。桌面端是当前主要开发方向，iOS 端保持可用但不作为主要投入。

## 开发环境

**桌面端**（在 `desktop/` 下运行）：

```sh
npm ci
npm start        # 构建并启动「帧章」
npm run check    # 样式、架构、类型检查与单元测试
npm run build    # 生产构建
```

需要 Node.js 22.12+（原生 SQLite 建议 22.13+ 或当前 LTS）。首次安装 Electron 与打包视频引擎需要联网。三维离线渲染与 Windows 远程节点还需要单独安装的 Blender 4.5 LTS 等环境，见[三维演播厅使用说明](docs/stage3d/MANUAL.md)。

**iOS**（在仓库根目录运行）：

```sh
python3 -B ios/scripts/verify.py
python3 -B ios/scripts/verify.py --configuration Debug
```

验证脚本不访问生成接口、不消耗 AI 额度、不上传 TestFlight。

## 代码约定

- 桌面端样式统一写在 `desktop/src/styles.css` 及 `desktop/src/styles/` 下的分域文件，由 `styles.css` 按序 `@import`；Vue 组件内不写 `<style>`。
- 本机 HTTP 服务只监听 `127.0.0.1`；Electron 渲染进程保持 `nodeIntegration` 关闭、`contextIsolation` 与 `sandbox` 开启。
- 创作助手不靠新增正则、关键词或硬编码意图判断；由模型输出工具与结构化参数，代码负责校验、补默认值与执行。
- 项目与媒体只保存在本机，不把用户素材、凭证或验收截图提交到仓库。
- Swift / Python 使用 4 空格缩进；Swift 类型使用 UpperCamelCase，属性与函数使用 lowerCamelCase。
- 尽量保持单文件不超过 500 行，优先拆分而非继续堆叠旧大文件。
- 行为变更时同步更新相关文档（README、`docs/` 或组件说明）。

## 提交与 Pull Request

- 提交信息使用 `feat:`、`fix:`、`test:`、`docs:`、`ci:`、`chore:` 前缀，一次提交聚焦一件事。
- 提交前运行 `git diff --check`，并按改动范围运行 `npm run check`、`npm run build` 或 iOS 验证脚本。
- 不要提交 `node_modules/`、`.vendor/`、`dist/`、`release/`、本地数据、接口密钥、安装包或含隐私信息的截图。
- PR 请说明改动目的、实现要点、验证方式；界面改动建议附截图（使用演示数据）。涉及未完成事项时请明确列出。

## 许可证

除非另有说明，你提交的贡献将按仓库的 [MIT License](LICENSE) 授权。提交前请确认你有权按该许可证贡献相关代码与素材。
