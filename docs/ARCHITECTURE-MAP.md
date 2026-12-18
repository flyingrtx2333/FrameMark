# FrameMark 模块索引

桌面端路径相对 desktop/。在该目录运行 `npm run locate -- film` 查模块，换成函数名可定位调用，追加 `--deps` 列直接依赖。

- [客户端、API、存储、创作助手、视频与剪辑](ARCH-DESKTOP.md) · src/、desktop/、shared/
- [三维工作台与 Cycles](ARCH-STAGE.md) · src/stage/、desktop/stage/、native/stage/。遵循[开发指引](STAGE3D-GUIDELINES.md)，操作与接口见[使用说明](STAGE3D-MANUAL.md)，按需查[实测基线](STAGE3D-ROADMAP.md)、[角色清单](STAGE3D-CHECKLIST.md)、[试片](STAGE3D-DEEPSEEK-PILOT.md)。历史实验记录见 [archive/](archive/README.md)。
- 短剧/ · [创作规范](SHORT-DRAMA-WRITING.md)。凑企鹅与千早爱音沿用《才充了五分钟》干扰线参考版[固定配音与音效](PENGUIN-ANON-VOICES.md)。
- iOS · FrameMark/{App,Features,Core,Models}、FrameMarkLiveActivity/。设计与发布见 design/、docs/、TESTFLIGHT.md，数据与恢复细节见[客户端说明](IOS-NOTES.md)。
