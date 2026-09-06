# 帧章 TestFlight 发布

本文以仓库中的 `scripts/release_testflight.sh` 为发布入口，不再复制另一套容易失效的签名、构建号和导出步骤。**运行该脚本会修改构建号、Git 提交、归档、验证并上传；普通代码检查、清理和构建不得执行它。**

## 工程与版本

| 项目 | 值 |
| --- | --- |
| 工程 / Scheme | `FrameMark.xcodeproj` / `FrameMark` |
| 主应用 Bundle ID | `com.flyingrtx.framemark` |
| 扩展 Bundle ID | `com.flyingrtx.framemark.liveactivity` |
| 当前工作目录 | `FrameMark`；脚本本身可从任意位置调用 |
| 本次整理时的本地版本 | `0.1.0 (24)`，此次未递增 |
| 线上最新构建 | 本次未查询，不能由本地构建号推断 |

旧文档中的“当前已上传 Build 4”和固定 `BUILD=5` 示例已移除。真正发布前必须查询 App Store Connect；App 和扩展的版本及构建号须一致。

## 发布前验证

```bash
rtk proxy python3 -B scripts/verify.py --configuration Release
```

该命令只运行离线测试、语法/plist 检查与不签名的模拟器构建，不会运行发布脚本。详细日志位于 `build/verification/`。模拟器构建通过不代表分发签名、生产网关或 TestFlight 上传已验证。

## 凭据与依赖

发布脚本沿用机器已有的 `ASC_ENV` 配置；默认配置文件为 `~/.appstoreconnect/assettimemachine.env`。它需要 `ASC_KEY_ID`、`ASC_ISSUER_ID`、`ASC_KEY_PATH`，不要把真实值放入仓库或日志。本次整理不读取、不修改这些凭据。

发布环境还需要 Xcode 命令行工具、有效分发证书/Provisioning Profiles，以及能提供 `jwt` 模块和 ES256 支持的 Python 环境。App/扩展的 Profile 名称以脚本及工程配置为准，不要靠关闭签名、删除 entitlement 或修改 Bundle ID 绕过问题。

## 显式发布入口

仅在已经明确要求发布，并审查过待提交代码后执行：

```bash
rtk proxy bash scripts/release_testflight.sh --commit-message "chore: release FrameMark"
```

`--release-current` 用于发布已有的干净提交，仍需满足脚本的线上构建号检查。不要把 `--skip-simulator-build` 当作日常默认设置。

## 防误操作保护

脚本现在会在读取发布配置前检查暂存区，并在构建后、添加待发布文件前再次检查；已有暂存内容时停止，避免将无关修改一起提交。它仍会自动暂存指定的 App、扩展和发布脚本路径，所以发布前必须审查这些路径中的全部改动。

**构建分页已经补齐，并通过离线模拟响应测试。** `scripts/release_support.py` 遍历 `links.next`，只接受 App Store Connect 的 HTTPS 同源 `/v1/builds` 路径及相同的应用过滤条件。循环链接、超过 200 页、异常响应、非本项目整数构建号或任一页请求失败都会停止，不会返回局部最大值。该辅助模块不读取凭据、不执行 HTTP；网络仍由发布脚本原有的查询函数负责。本次没有访问线上 App Store Connect，因此不把离线测试当作线上发布验证。

`--release-current` 现在在预检前拒绝已跟踪修改和未跟踪的发布源码；分页辅助模块也包含在提交与发布路径复核中。已有 `.xcarchive` 或 export 目录时拒绝覆盖，原先的自动 `rm -rf` 已移除。脚本仍不是跨进程发布锁，不能同时启动两个发布进程。

## 产物与完成标准

脚本把正式归档保存在 Xcode Archives 下，将导出 IPA 和执行日志放在 `build/TestFlight-<版本>-<构建号>/`。发布后应保留归档、符号文件、IPA、Delivery ID 和处理日志，不能混同于随时可删的缓存。

只有签名/归档校验通过、IPA 验证通过、上传返回 Delivery ID、App Store Connect 处理达到有效状态，且归档日志保留完整，才能记录一次发布成功。仅本地编译成功或上传命令退出码为零都不充分。

2026-09-06 在用户明确授权发布后，业务改动已提交为 `5a006ee`。原发布脚本因默认 ASC 配置文件不存在而在上传前停止；旧分发描述文件与当前分发证书不匹配。Xcode 自动签名尝试已获得匹配开发描述文件，但归档停在 codesign 并被工具超时中断，本轮遗留签名进程已停止。此次没有上传 IPA、Delivery ID 或 VALID 处理结果，版本仍为 `0.1.0 (24)`。不能将离线验证或本地提交记录当作 TestFlight 发布成功。

Xcode Cloud 的共享 Scheme、预检脚本及接入说明见 `docs/XCODE-CLOUD.md`。仓库尚无 Git 远端，云端授权、自动签名和实际工作流仍需完成；本次未启动云构建。
