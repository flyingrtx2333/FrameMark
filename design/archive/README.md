# 视觉迭代归档

> 仅用于追溯，勿默认读取。当前实现规范以 `ios/FrameMark/Design/FrameMarkTheme.swift` 与 `design/concepts/evidence/vip-gilded-implementation-spec.md` 为准。

`2026-09-06-home-vip-iterations.zip` 保存 9 个早期 VIP v1/v2 中间文件，包含 diff、overlay、render、分析和报告。每个成员都保留原仓库相对路径；ZIP 内 `manifest.json` 记录文件字节数与 SHA-256。

归档前合计 20,622,110 字节；ZIP 为 20,589,798 字节。PNG 原本已压缩，归档只减少约 32 KB；主要目的是减少工作目录散落文件，不是删除约 20 MB 设计资产。

原文件只在 ZIP CRC 和逐文件 SHA-256 校验全部成功后移除。最终稿、最终差异/叠加图、参考图、区域与归一化数据、实现规范仍留在 `design/concepts/evidence/`。历史 JSON 中的本机绝对路径已统一改为仓库相对路径，数值证据未改动；需要对应 v1/v2 图时按清单在归档中查找。

在仓库根目录运行 `rtk proxy python3 -B ios/scripts/archive_design.py` 可复核归档；默认不会修改文件。恢复时先解压到独立目录，核对 `manifest.json`，再选择需要的版本复制回工作区，不要覆盖已有的新稿。

归档属于应保留的设计资产，不在常规清理白名单内。

`home-vip-white-gold-prompts.md` 是早期首页白金 VIP 概念 Prompt 集，已被 `design/concepts/` 中选定并落地的方案取代，仅作追溯保留。
