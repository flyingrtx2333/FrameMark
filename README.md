# 帧章 FrameMark

FrameMark 包含原生 iOS 客户端与 `desktop/` 桌面客户端。当前桌面端开发目标是实现 macOS 与 Windows 上的本地视频创作工作台，详见 [桌面端开发说明](desktop/README.md)。

人物替换的模型配置、单人／双人方案、3070 Ti 编码与 4080 生成流程，见 [H3 人物替换方案与操作流程](docs/H3-CHARACTER-REPLACEMENT.md)。

iOS 端是原生视频创作客户端，使用 SwiftUI、URLSession、AVFoundation 和系统框架，不引入第三方 App 依赖。最低支持 iOS 17，工程为 `FrameMark.xcodeproj`，Bundle ID 为 `com.flyingrtx.framemark`。

## 当前产品试验：人生章节 / 故事礼物

首页改为“把没说完的话，放进一份礼物”。生日、毕业、成长三个场景，通过“写给谁 → 说故事 → 选照片 → 预览送出”完成一份本地照片故事。新入口不要求登录，不调用视频生成接口；原功能在“视频实验室”保留。

第一版支持 3–12 张照片、可调顺序和逐张备注、开场/具体回忆/结尾原话、作者落款、两种画面风格、45/60/90 秒期望时长、导入本人录音及试听、故事画面预览、H.264 720×1280 MP4 本地导出与系统分享。为读完文字或保留完整录音，实际时长可能长于期望值。未导入录音时输出无声短片；没有背景音乐库、自动配音或声线克隆。

当前编排是确定性规则，不是 AI 编造或润色人物经历。照片只做像素级缩图和画面排版，不生成替代照片。录音从片头顺序播放，尚无逐句配图/卡点或应用内录音；可先从语音备忘录导出到“文件”后导入。制作期间不上传素材；分享由用户主动通过系统分享面板发起。

数据独立保存在 `Application Support/FrameMark/Life Chapters/<章节 UUID>/`，不迁移或覆盖旧项目草稿、生成历史与视频。修改章节后旧导出不再作为当前成片显示，原视频文件仍保留；失败/取消只清理该次导出的临时目录。章节保存失败会保留当前编辑内容并提示，不伪装成已保存。

核心实现：`Models/LifeChapter.swift`、`Core/ChapterRepository.swift`、`ChapterFramePainter.swift`、`ChapterMovieRenderer.swift` 和 `Features/Chapters/`。试验目标、操作路径、验收边界见 `docs/LIFE-CHAPTER-MVP.md`。

## 视频实验室：原有能力与边界

客户端通过 `ComfyUISettings.builtInGatewayURL` 中的 Flyingrtx 网关提交 MiniMax H3 工作流，支持参考图片、提示词优化、时长/画幅/分辨率/参考模式、Lightning LoRA、视频播放分享、按项目归档、收藏，以及本地草稿和任务恢复。当前界面支持最多 9 张参考图片；音频参考的旧草稿字段保留兼容，但当前没有音频导入入口。

Apple 登录与生成额度由服务端提供，登录凭据保存在 Keychain。项目、草稿、生成历史和已下载视频保存在设备本地，不是云端同步项目。旧 README 中“无账号/无项目/只连接用户自行配置地址”的描述已经不适用于当前代码。

一次只允许一个未解决的生成任务。网络错误不会自动重新提交生成请求；提交响应丢失时保留提交记录并锁定再次生成，可凭服务端任务 UUID 恢复监控，或在用户确认服务端未接收任务后解除锁定。`client_id` 只用于关联请求，不能视为服务端已实现计费幂等。后台调度是恢复补充，不承诺持续运行或实时完成通知。

## 代码职责

| 模块 | 职责 |
| --- | --- |
| `Core/GenerationCoordinator.swift` | App 级任务所有权、固定提交快照、前后台共用完成流程、退避重试、提交结果不明时的保护 |
| `Core/HistoryRepository.swift` | actor 内串行执行历史增删改与磁盘提交、任务去重、删除标记、旧索引兼容读取 |
| `Core/GenerationHistoryStore.swift` | 主线程 UI 投影、项目索引、收藏；不再自行提交全量历史数组 |
| `Core/CreationWorkspaceStore.swift` | 串行草稿读写、版本检查、项目删除后的草稿归档 |
| `Core/ComfyHistoryParser.swift` | 识别服务端失败/中断，选择 MP4 输出，区分未完成与无视频结果 |
| `Models/GenerationModels.swift` | 不可变提交参数、生成记录和统一画幅类型 |
| `Models/ReferenceAssets.swift` | 按像素降采样图片，统一上传和 AI 优化图片处理 |
| `Features/Shared/` | 稳定播放器和共享缩略图缓存；缩略图解码并发上限为 3 |

`H3ReferenceCreateView` 仍持有编辑器与界面状态，但已不再执行轮询、下载和历史提交。后续可继续拆分编辑状态；不要把已经集中到协调器和仓库的副作用重新放回 View。

## 本地数据与兼容

应用沙盒 `Application Support/FrameMark/` 内：

- `generation-history.json`：当前为带版本号和删除任务标记的索引，能读取原来的 JSON 数组；首次修改前先保留 `generation-history-legacy.json` 备份，成功提交后写入新格式。备份不会随新操作更新，不是持续同步副本。
- `Generated Videos/`：正式视频，不属于可自动清理的缓存。
- `Workspace Drafts/`：项目草稿及参考素材。
- `Archived Drafts/`：删除项目后保留的草稿归档，不会由清理脚本删除。

缩略图单独保存在 `Caches/FrameMark Thumbnails/`，可重建。内存缓存保留已解码的 CGImage，以 `bytesPerRow × height` 计成本，NSCache 淘汰预算为 32 MiB / 96 张；这不是整个 App 的硬内存上限。磁盘缓存启动时及每 20 次写入后整理，超过 80 MiB 时回收至约 64 MiB，并清除 30 天未使用的受管缩略图。原始视频从不参与缓存清理。

`Core/ImageDownsampler.swift` 统一像素预算：参考图 2048、AI 优化图 1600、参考缩略图 192、视频缩略图 512。相机 UIImage 按点尺寸乘图片自身 scale 计算实际像素，再以 scale=1 渲染。`Core/CoalescingWorkQueue.swift` 合并相同请求、限制三个工作槽和 64 个排队任务，取消一个消费者不影响其他消费者，最后一个消费者取消时才停止共享工作。缓存键加入本地文件尺寸与日期元数据；远程地址采用五分钟过期分桶。内存警告会清空共享内存缩略图。

历史仓库缓存按项目和任务 ID 的索引，UI 以 revision 跳过重复快照；空迁移不写文件。视频正式入库优先移动受管暂存文件，失败时才回退复制；用户提供的非受管文件仍保留原件。

**降级注意：旧版本 App 不认识新索引对象格式。升级后的数据目录不应直接交给旧版本写入；降级前需要备份并明确转换索引。** 损坏的历史索引会报错，不会被自动当作空数组覆盖。参考音频字段和草稿版本兼容逻辑保留。

## 草稿保护与任务恢复（2026-09-06 增量）

`Core/WorkspaceRepository.swift` 将草稿读取区分为不存在、完整、部分恢复和失败。只有确认不存在或完整恢复才授予写权限；保存前复核磁盘内容，损坏、缺失素材、外部修改、较新格式和异常路径不会被空白草稿覆盖。当前编辑器只更新自己的图片/提示词/参数字段，旧音频和未知 JSON 字段原样保留。自动保存不再按 image-/audio- 前缀删除历史素材；不再引用的旧素材会占用空间，后续须经专门的恢复/清理流程处理，不能直接当垃圾删除。

`GenerationCoordinator` 已通过 `GenerationRuntime` 分离网络、系统通知、前后台状态和会话刷新，测试直接执行实际协调器。监控读取/下载遇到 401 最多尝试一次会话刷新，再失败即等待登录；磁盘保存问题暂停监控并保留原任务，界面提供“继续原任务（不重新生成）”。提交 POST 不盲目重试。已确认的本地网关前置额度/停用拒绝可解锁；其他上游 4xx、5xx 和超时仍视为不确定，不以状态码推断任务未创建。生产网关部署版本和最终计费幂等仍需独立验证。

内存缩略图命中在进入工作队列前直接返回，已有三个慢解码任务时也不会排队。`PerformanceTrace` 为缩略图请求及历史冷加载记录不包含私密内容的 signpost 区间，可在 Instruments 的 Points of Interest 中测量。实际视图和真机尚未在本次工作中测量。

完整变更、异常用例与基线数字见 `docs/RECOVERY-BASELINE-2026-09-06.md`。

## 验证

在仓库根目录执行；均不访问生成接口、不消耗 AI 额度、不上传 TestFlight：

```bash
rtk proxy python3 -B scripts/verify.py
rtk proxy python3 -B scripts/verify.py --configuration Debug
rtk proxy python3 -B scripts/verify.py --configuration Release
rtk proxy python3 -B scripts/performance_baseline.py  # 独立运行 Release 组件基线
```

`Package.swift` 用于在 macOS 上离线测试实际领域、草稿/历史仓库、生成协调器、工作队列、缩略图缓存和系统图像处理代码；网络、Keychain、系统通知与前后台环境由测试适配替换，不代表这些真实系统行为已验证，也不是替代 iOS 工程。验证脚本检查 Swift 测试、Python 仓库工具测试、发布脚本语法、plist 和改动空白，并可构建不签名的 arm64 模拟器版本。结果和日志写入已忽略的 `build/verification/`，同时记录验证前后源码摘要。

核心回归覆盖并发同任务去重、不同任务不丢失、保存失败不误报成功、删除失败保护原视频、删除后迟到结果、旧索引读取、损坏索引保护、项目迁移、提交快照、画幅和服务端结果解析。构建通过不等于真机耗电、帧率、系统后台调度或生产网关端到端验证通过。

## 清理与发布

```bash
rtk proxy python3 -B scripts/clean_workspace.py          # 预览
rtk proxy python3 -B scripts/clean_workspace.py --apply  # 只清理白名单内容
```

默认只处理未跟踪的 `.DS_Store` 和明确列出的空遗留目录。加 `--development-state` 可清理两个已知 Xcode 状态文件名及其变空的目录；Xcode 正在运行时拒绝执行，不关闭应用，也不删除自定义 `.xcscheme`。构建结果、发布归档及用户数据始终保留。不要使用 `git clean -fdx` 代替项目清理。

视觉中间稿独立归档：`rtk proxy python3 -B scripts/archive_design.py` 默认预览，增加 `--apply` 才执行。只处理明确的 VIP v1/v2 文件，先建立并验证含 SHA-256 清单的 ZIP，再移除已验证原件。最终稿和设计参考留在原位。当前归档为 `design/archive/2026-09-06-home-vip-iterations.zip`，说明见同目录 `README.md`。

本轮验证增加了缩图真实像素、取消传播、共享工作限流、缓存键失效、历史快照复用及暂存文件移动检查。Python unittest 覆盖分页与清理/归档安全；这些测试只使用临时目录和模拟响应。详细结果见 `docs/PERFORMANCE-HYGIENE-2026-09-06.md`。

发布说明见 `TESTFLIGHT.md`。发布脚本会修改构建号、提交代码并上传，只有明确要求发布时才执行。当前构建号需从工程读取，线上最高构建号需从 App Store Connect 查询；二者不可混用。

Xcode Cloud 接入说明见 `docs/XCODE-CLOUD.md`。仓库已包含共享 Scheme 和 `ci_scripts/ci_post_clone.sh` 云端预检入口；它只运行离线检查，不调用本机发布脚本。实际云工作流仍需远程私有 Git 仓库、源码授权与云端自动签名配置，不能把准备文件的存在当作已经启用或发布成功。
