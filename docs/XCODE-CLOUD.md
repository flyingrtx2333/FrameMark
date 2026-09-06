# FrameMark 接入 Xcode Cloud

## 当前状态（2026-09-06）

可以使用 Xcode Cloud 构建并分发 TestFlight，但本仓库尚未完成云端开户/源码授权和工作流配置。`git remote -v` 当前为空；没有擅自创建远端、公开仓库或上传源码。此次没有启动 Xcode Cloud 构建。

已添加并纳入版本管理的准备文件：

- `FrameMark.xcodeproj/xcshareddata/xcschemes/FrameMark.xcscheme`：共享 App Scheme，归档使用 Release，LiveActivity 通过项目依赖构建。
- `ci_scripts/ci_post_clone.sh`：云端检出后执行 macOS Swift 组件测试、Python 仓库工具测试、发布脚本语法和 plist 检查。无需安装 RTK；不运行本地发布脚本，不读取 API key，也不上传任何产物。
- `Tests/Python/test_cloud_setup.py`：共享 Scheme、脚本语法/执行位和非 CI 环境保护测试。它不是线上云构建测试。

## 尚需完成的接入步骤

首先将当前仓库放到用户选定的私有 GitHub、GitLab 或 Bitbucket 仓库，设置远端并推送。随后在 Xcode 的 Product > Xcode Cloud > Create Workflow 中选择 FrameMark，按向导授权 Apple 访问该仓库；不要通过复制源码或密钥到不明服务来替代正式授权。

当前 App 和 LiveActivity 的 Release 配置仍为手工签名，绑定了 20260901 的旧描述文件。启用云端归档前，应为两个 target 配置自动签名（或独立的云构建配置），保留现有 Team ID、Bundle ID 与 Apple 登录 entitlement；不能以关闭签名或删除权限声明的方式绕过。旧的本地 `release_testflight.sh` 仍依赖指定的分发描述文件，切换工程签名方式时需同步调整本地发布路径，不能混用两套假设。

建议首个工作流手动触发，确认一次成功后再启用 main 分支变更触发：

| 配置项 | 选择 |
| --- | --- |
| 工程 / Scheme | FrameMark.xcodeproj / FrameMark |
| Xcode | 先使用与本机已验证兼容的正式版本，不自动切换 beta |
| 检出后 | 运行 ci_post_clone.sh 的离线检查 |
| Archive | iOS，Release，TestFlight 分发 |
| Post-action | 指定已有的 TestFlight 内部测试组 |
| 后续触发 | main 分支修改 App/扩展/工程/测试/CI 文件；纯设计归档修改不必触发 |

当前 Xcode 工程没有 XCTest test target：Swift 组件测试通过检出后脚本运行，不能把空的 TestAction 当作已经执行 iOS UI 测试。外部测试分发须遵循该 App 在 App Store Connect 的实际审核与分组状态，不默认添加陌生测试者。

正式启用时以 App Store Connect 的真实最新构建号设置云端起始编号；由云端统一递增，不同时执行本地编号脚本，不猜测下一个编号。

## 本次本地发布尝试

业务修改已提交为 `5a006ee`，并重新通过 Release 模拟器构建与离线回归。原 API 发布脚本在任何线上查询、编号递增或上传前停止：`~/.appstoreconnect/assettimemachine.env` 不存在，`.appstoreconnect/` 与 `.private_keys/` 目录也未找到。

本机存在有效 Apple Distribution / Apple Development 身份，但两份旧分发描述文件不包含当前分发证书，原 Release 手工签名归档明确失败。

另行尝试 Xcode 账号自动签名归档：Xcode 已取得匹配的开发描述文件，保留 App 的 Apple 登录权限；后续停在 LiveActivity 的 codesign。工具超时后发现两条本轮遗留 codesign 进程及 SecurityAgent，提示很可能需要本机钥匙串交互。已仅终止本轮两条签名进程，没有终止 Xcode、修改钥匙串访问控制或扩大私钥权限。

**此次未生成已确认成功的归档、未上传 IPA、没有 Delivery ID 或 VALID 处理结果，不能视为 TestFlight 发布成功。** 本地版本仍为 0.1.0 (24)，未推送远端。中断产物不是正式发布归档，不应手工上传。

继续本机发布需要恢复 API 配置及与当前证书匹配的分发描述文件，或完成 Xcode 账号签名/上传路径的本机授权。密码、私钥内容只在本机系统界面或凭据目录处理，不粘贴到聊天或提交进 Git。

## Apple 官方资料（2026-09-06 核对）

- 项目准备：https://developer.apple.com/documentation/xcode/setting-up-your-project-to-use-xcode-cloud
- 首个工作流：https://developer.apple.com/documentation/xcode/configuring-your-first-xcode-cloud-workflow
- 自定义脚本：https://developer.apple.com/documentation/xcode/writing-custom-build-scripts
- 环境变量：https://developer.apple.com/documentation/xcode/environment-variable-reference
- 订阅与用量：https://developer.apple.com/xcode-cloud/get-started/

Apple Developer Program 当前包含每月 25 个 Xcode Cloud 计算小时；超额订阅由账号持有人决定，本次没有购买或启用额外付费套餐。
