# FrameMark 代码整理与验证记录 — 2026-09-06

## 本次落地

任务提交在首次异步等待前冻结项目、提示词、参考图和参数。前后台共用 `GenerationCoordinator` 的完成处理，历史数据由 `HistoryRepository` 统一持有。下载、去重、索引提交和完成确认不再分别由两个历史 Store 执行。

历史提交失败会保留可恢复任务，删除先提交索引再移除视频；删除标记阻止迟到结果重新添加记录。旧数组索引可读，首次迁移前保存一次 `generation-history-legacy.json` 备份。备份是迁移时的快照，旧版 App 不可直接写新格式数据。

临时断网保留任务并退避重试，服务端确认失败/中断或结束后无 MP4 输出才作为终态处理。提交响应不明确时保留提交记录，禁止自动重复提交；可用服务端 UUID 恢复监控。客户端关联 ID 不代表服务端计费幂等已成立。

切换项目时按草稿所属项目保存；AI 优化回包检查项目、请求版本、提示词和参考图是否仍一致。删除项目在未解决生成任务存在时被阻止，历史迁移后移除项目，草稿归档保留。

图片统一走 ImageIO 像素级降采样。历史异步读取、按项目预聚合；共享缩略图缓存合并同一请求，限制 3 个并发解码；详情和轮播共用稳定播放器；下载结果移动到暂存及正式位置，文件头只读取 12 字节。时间轴复用取帧器，拖动时使用 960 像素预览和容差，确认时精确读取最长边不超过 2048 像素的参考帧，并丢弃过时结果。

## 文件清理

实际移除了根目录 `.DS_Store`（6,148 字节），以及五个空目录：`FrameMark/Features/Account`、`Assets`、`Auth`、`Home` 和 `FrameMark/Resources`。删除的是空目录，不是账号、资产等实际功能。

移除未使用的 `FrameMarkCardModifier` / `framemarkCard()` 及不再使用的自动重试辅助属性。保留旧草稿音频字段，以免破坏兼容。

`design/`、视觉对照资料、Xcode 用户状态、现有正式归档和用户媒体未删除。本次验证生成的构建缓存及日志位于已忽略的 `build/`；它们不计入上述清理量，也不纳入源码提交。新增清理脚本默认 dry-run，只有 `--apply` 才处理明确白名单。

## 最终验证结果

| 检查 | 最终结果 | 说明 |
| --- | --- | --- |
| 核心 Swift Testing | PASS，14 项测试 | 包含服务端终态测试的 3 个参数案例 |
| 同任务并发保存 | PASS | 24 路本地仓库调用收敛为一条记录、一个视频文件 |
| 不同任务并发保存 | PASS | 24 个不同任务均保留 |
| 持久化与迁移 | PASS | 旧格式读取和备份、写失败保护、删除失败保护、删除后迟到结果、损坏索引、项目迁移 |
| Debug 模拟器构建 | PASS，退出码 0 | 最终源码；`scripts/verify.py --configuration Debug` |
| Release 模拟器构建 | PASS，退出码 0 | 最终取帧隔离修正后独立执行 xcodebuild |
| 发布脚本 Bash 语法 | PASS | 只执行 `bash -n`，未运行发布流程 |
| App / 扩展 / 工程 plist | PASS | `plutil -lint` |
| 改动空白检查 | PASS | `git diff --check` |

并发测试使用临时目录和测试数据，不是实际提交 24 个 AI 生成任务。测试直接编译仓库中的领域代码与持久化代码。

验证过程中遇到过工具超时，也曾发现共享取帧器直接调用 async API 导致 Swift 6 隔离错误。已改为在主 actor 注册系统异步回调，并用 checked continuation 接收结果，没有添加 `@unchecked Sendable` 或降低编译检查来规避该错误。修正后 Release 与 Debug 构建均返回 0。

最终 Debug 聚合结果及源码一致性检查记录在 `build/verification/Debug-results.json`，核心检查记录在相邻日志。早期 Release 聚合调用超时，其日志不代表最终状态；最终 Release 结论来自随后独立构建命令：

```bash
rtk proxy xcodebuild -project FrameMark.xcodeproj -scheme FrameMark \
  -configuration Release -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build/audit-derived-data ARCHS=arm64 ONLY_ACTIVE_ARCH=YES \
  CODE_SIGNING_ALLOWED=NO -jobs 2 -quiet build
```

## 未做与剩余边界

没有调用生产生成接口，没有消耗 AI 生成额度，没有发布 TestFlight、修改版本号或 Git 提交。本地版本仍为 `0.1.0 (24)`。实际设备数据没有在本次工具操作中迁移；迁移代码是在测试临时目录验证的。

发布脚本已加暂存区检查；自动遍历 App Store Connect 分页的辅助代码写入被工具安全检查拦截，未落地。当前采用保守方案：发现 `links.next` 就在递增编号和上传前停止，不猜下一构建号。完整分页遍历与离线分页测试仍待补齐。

真机内存/耗电/帧率、系统实际后台调度、长时间断网后的恢复、登录失效以及生产 ComfyUI 的端到端行为尚未验证，不给出性能提升百分比。编辑界面的纯 UI/编辑状态仍可进一步拆分；当前已优先移走生成任务、轮询、下载和历史提交副作用。
