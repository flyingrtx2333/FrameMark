# 视觉迭代归档

`2026-09-06-home-vip-iterations.zip` 保存 9 个早期 VIP v1/v2 中间文件，包含 diff、overlay、render、分析和报告。每个成员都保留原仓库相对路径；ZIP 内 `manifest.json` 记录文件字节数与 SHA-256。

归档前合计 20,622,365 字节；ZIP 为 20,589,952 字节。PNG 原本已压缩，归档只减少约 32 KB；主要目的是减少工作目录散落文件，不是删除约 20 MB 设计资产。

原文件只在 ZIP CRC 和逐文件 SHA-256 校验全部成功后移除。最终稿、最终差异/叠加图、参考图、区域与归一化数据、实现规范仍留在 `design/concepts/evidence/`。历史 JSON 里的路径保持原样，避免篡改审查证据；需要对应 v1/v2 图时按清单在归档中查找。

在仓库根目录运行 `rtk proxy python3 -B scripts/archive_design.py` 可复核归档；默认不会修改文件。恢复时先解压到独立目录，核对 `manifest.json`，再选择需要的版本复制回工作区，不要覆盖已有的新稿。

归档属于应保留的设计资产，不在常规清理白名单内。
