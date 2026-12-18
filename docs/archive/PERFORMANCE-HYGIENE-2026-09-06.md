# 第二、三批：性能与仓库整理 — 2026-09-06

本文记录在第一批维护基础上的实际增量。早期记录 `MAINTENANCE-2026-09-06.md` 保留作为历史快照；其中“分页未实现”“只缓存压缩缩略图”等现状已由本轮更新。

## 性能改动

`Core/ImageDownsampler.swift` 统一 ImageIO 缩图、JPEG 编码和像素预算。参考图 / AI 优化图 / 参考预览 / 视频预览分别使用 2048 / 1600 / 192 / 512 像素最长边。相机 UIImage 按图片自身 scale 还原真实像素后再以 scale=1 渲染；删除无人调用、会同步创建预览的 `SelectedReferenceImage.init(id:data:)`。

`Core/CoalescingWorkQueue.swift` 替换不可取消的缩略图限流器：同键工作合并，三个执行槽，最多 64 个排队工作。取消一个消费者不影响其他消费者；最后一个消费者取消会取消共享工作，执行槽直到工作真实退出才释放，避免超卖并发。AVAssetImageGenerator 的注册与取消在独立 actor 内执行，没有新增 unchecked Sendable 来绕过隔离检查。

`Features/Shared/VideoThumbnailCache.swift` 缓存已解码 CGImage，按位图字节计 NSCache 淘汰预算（32 MiB / 96 项），不再每次把缓存 JPEG 重新解码到 UIImage。磁盘缓存仍是可重建 JPEG，本地键加入尺寸/修改时间/创建时间，远程键五分钟分桶。损坏缓存会重建；磁盘按容量和 30 天未使用期限清理受管的 SHA-256 文件名。内存警告清空共享内存缓存。上述预算不是整个 App 的硬内存上限。

详情页补充显式 appear/disappear 播放状态，复用原有稳定播放器。历史仓库在后台维护按项目和任务 ID 的索引，UI 以 revision 忽略重复结果；追加单条记录不再全量重排，空迁移不重写索引。保留第一批视频移动优先、失败才复制的实现，新增同文件系统文件标识保持不变的测试。

## 仓库整理

已把 9 个 VIP v1/v2 中间 PNG/JSON 文件移入 `design/archive/2026-09-06-home-vip-iterations.zip`。原件合计 20,622,365 字节，归档 20,589,952 字节，净减少 32,413 字节。主要收益是目录整理和证据集中保存，不是删除 20 MB 素材。每个文件先通过 CRC 与 SHA-256 校验，再移除原件；最终稿、参考图、实现规范等未移动。

默认清理脚本仍只处理白名单。新增 `--development-state` 处理 `UserInterfaceState.xcuserstate` / `xcschememanagement.plist`，保留自定义 xcscheme、已跟踪文件和符号链接目标。实际执行时发现 Xcode 正在运行，清理在删除前停止：两份状态文件合计 11,884 字节仍保留，没有强制关闭 Xcode。第一批删除的五个空目录未再出现在白名单预览中。

验证缓存和日志仍在已忽略的 `build/` 内保留，没有删除正式视频、草稿、TestFlight 归档或密钥。当前设计目录和新增代码尚未 Git 提交。

## 发布保护

新增纯函数模块 `scripts/release_support.py`，不包含凭据或网络访问。发布脚本调用它遍历构建分页；限定 HTTPS 同源、builds 路径和应用过滤条件，拒绝循环链接、异常结构、非整数构建号及超过页数限制。任一页失败时不返回部分最大值。辅助模块已加入发布路径检查。

保留暂存区检查，并新增 release-current 预检前的脏工作区/未跟踪发布源码检查。已有 archive/export 时拒绝覆盖，删除原先覆盖归档前的 rm -rf。没有声称实现跨进程发布锁；不要并行启动发布脚本。

README、TESTFLIGHT 和设计目录说明已同步。发布分页通过模拟响应验证，未查询线上 App Store Connect；未执行签名归档、上传、版本递增或 Git 提交。

## 验证证据

`rtk proxy python3 -B scripts/verify.py --configuration Release` 与 `--configuration Debug` 均返回 0；每次验证都检查开始/结束的源码与运行资源摘要一致性。

| 检查 | 结果 |
| --- | --- |
| Swift Testing | 24 项通过（上一批 14 项，本轮增加 10 项） |
| Python unittest | 17 项通过：分页 8 项，清理/归档 9 项 |
| Debug arm64 模拟器 | 构建成功，退出码 0 |
| Release arm64 模拟器 | 构建成功，退出码 0 |
| Bash 语法 / plist / git diff --check | 通过 |
| 真实设计归档 | 9 个文件摘要逐项验证成功 |

日志与报告位于 `build/verification/Debug-results.json`、`Release-results.json`、`design-archive.json` 及相邻日志。构建仍有 Xcode 的 supported platforms 提示，但最终退出码为 0。

新增 Swift 测试覆盖：24 个同键消费者一次执行、取消单个消费者、取消排队工作、最后一个消费者取消后同键重试、24 个不同工作最多三个槽、1x/2x/3x 点像素转换、真实 JPEG 四种尺寸输出、缓存键失效、100 次历史快照复用/空迁移，以及受管暂存视频移动。

测试使用临时目录、合成图片、模拟响应与受控工作函数；没有发送实际 AI 生成请求。真机滚动帧率、完整 App 峰值内存、耗电和真实解码器负载尚未测量，不能由测试耗时推算性能提升百分比。生产网关、系统后台调度和线上发布端到端也未在本轮验证。

## 遗留清理项

关闭 Xcode 后，在仓库根目录执行 `rtk proxy python3 -B scripts/clean_workspace.py --development-state --apply`，即可再次检查并清理两份开发状态文件。不要绕过运行中保护；没有后台等待或自动清理任务。
