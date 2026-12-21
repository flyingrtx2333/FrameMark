# 历史文档归档

本目录保存已被后续实现替代或不再作为当前开发依据的历史记录。内容按当时的分支、提交和实测数据原样保留，仅用于追溯；当前架构与开发规范请从[模块索引](../ARCHITECTURE-MAP.md)、[桌面端地图](../ARCH-DESKTOP.md)、[演播厅地图](../ARCH-STAGE.md)和[三维开发指引](../stage3d/GUIDELINES.md)进入。

> 仅用于追溯，勿默认读取。以下实验记录互相引用成链，除明确需要核对历史数据外不要整篇加载。

## 原生光追实验记录（2026-12-13）

Windows D3D12 / DXR 与 Metal 原生光追内核在各独立 `codex/stage-*` 分支上的逐轮实验记录。当前实测基线与结论汇总在[三维演播厅升级路线](../stage3d/ROADMAP.md)。

- [三维演播厅历史进展与实测日志](stage3d/STAGE3D-ROADMAP-LOG-2026-12.md)（原 `STAGE3D-ROADMAP.md` 逐轮明细与基线表）

- [自适应光线预算与移动镜头](stage3d/STAGE3D-ADAPTIVE-RAYS.md)（`codex/stage-adaptive-rays`）
- [多光源直接照明时空复用](stage3d/STAGE3D-RESTIR-DI.md)（`codex/stage-restir-di`）
- [多灯间接照明与运动中的阴影变化](stage3d/STAGE3D-MANY-LIGHTS.md)（`codex/stage-many-lights`）
- [Windows 原生渲染的设备保护和多光源树](stage3d/STAGE3D-LIGHT-TREE.md)（`codex/stage-light-tree`）
- [Windows 原生间接光照时空复用](stage3d/STAGE3D-RESTIR-GI.md)（`codex/stage-restir-gi`）
- [Windows 原生间接光时空降噪](stage3d/STAGE3D-SVGF.md)（`codex/stage-svgf`）
- [Windows 原生光追镜面虚像重投影](stage3d/STAGE3D-SPECULAR-MOTION.md)（`codex/stage-reflected-motion`）
- [原生光追的曲面运动与分离降噪](stage3d/STAGE3D-CURVED-REFLECTIONS.md)（`codex/stage-curved-reflections`）
- [镜面亮度恢复与分块重投影](stage3d/STAGE3D-REFLECTION-ENERGY.md)（`codex/stage-reflection-energy`）
- [亚像素反射重投影与间接光显存访问](stage3d/STAGE3D-SUBPIXEL-REFLECTIONS.md)（`codex/stage-subpixel-reflections`）
- [Windows 阴影路径复用和面光源高光稳定性](stage3d/STAGE3D-DXR-STABILITY.md)（`codex/stage-dxr-stability`）
- [原生光追的面光源反射采样和阴影复用](stage3d/STAGE3D-LIGHT-PATHS.md)（`codex/stage-light-paths`）
- [原生光追停帧画质与采样](stage3d/STAGE3D-RAY-FINISH.md)（`codex/stage-ray-finish`）
- [离线路径采样与时域引导帧读取](stage3d/STAGE3D-PATH-SAMPLING.md)（`codex/stage-path-sampling`）
- [离线神经重建与跨帧光照](stage3d/STAGE3D-NEURAL-RECONSTRUCTION.md)（`codex/stage-offline-reconstruction`）
- [反射的双向重建与高亮噪点](stage3d/STAGE3D-REFLECTION-STABILITY.md)（`codex/stage-reflection-stability`）
- [影视分层与交付](stage3d/STAGE3D-CINEMA.md)
