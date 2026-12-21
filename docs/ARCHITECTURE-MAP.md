# FrameMark 模块索引

文档总览见 [docs/README.md](README.md)。桌面端路径相对 desktop/；在该目录运行 `npm run locate -- film` 查模块，换成函数名可定位调用，追加 `--deps` 列直接依赖。

- [客户端、API、存储、创作助手、视频与剪辑](ARCH-DESKTOP.md) · src/、desktop/、shared/
- [三维工作台与 Cycles](ARCH-STAGE.md) · src/stage/、desktop/stage/、native/stage/。遵循[开发指引](stage3d/GUIDELINES.md)，操作与接口见[使用说明](stage3d/MANUAL.md)，按需查[实测基线](stage3d/ROADMAP.md)、[角色清单](stage3d/CHECKLIST.md)。历史实验记录见 [archive/](archive/README.md)。
- iOS · ios/FrameMark/{App,Features,Core,Models}、ios/FrameMarkLiveActivity/、ios/scripts/、ios/ci_scripts/。说明见 [iOS 文档](../ios/docs/IOS-NOTES.md)，发布见 [TestFlight](../ios/docs/TESTFLIGHT.md)，设计与归档见 design/。
