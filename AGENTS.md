# FrameMark

改动前读[模块索引](docs/ARCHITECTURE-MAP.md)，按任务选一份领域地图。桌面端遵循 [desktop/AGENTS.md](desktop/AGENTS.md)。

- 三维渲染（含预览、试帧、验收、跑分）仅用 RTX 4080。先核对节点与实际 GPU，不可用时暂停并说明。禁止 MacBook Air 渲染或自动回退。
- 白龙娘等二次元角色从 GLB 检视到出片沿用赛璐璐画风，核对面部明暗、眼睛分色、发束高光和轮廓线。
- 视频剪辑默认随当前版本原声同步裁切、移动、变速，换版随原声。仅按用户明确要求分离音轨。
- iOS 在 ios/FrameMark.xcodeproj 运行 FrameMark。离线检查 `rtk proxy python3 -B ios/scripts/verify.py`，可加 `--configuration Debug|Release`。禁止例行执行 ios/scripts/release_testflight.sh。
- Swift/Python 4 空格。Swift 类型 UpperCamelCase，属性与函数 lowerCamelCase。提交前 `git diff --check`，前缀 feat/fix/test/docs/ci/chore。
