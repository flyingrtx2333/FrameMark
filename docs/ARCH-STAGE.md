# 演播厅 · 路径相对 desktop/

- 导演台 src/stage/ · StageEditor.vue 组合状态，useStageDelivery.js 出片设置，useStageReview.js 审片，StageInspector.vue 检查器，StageTimeline.vue 关键帧，viewport.js 预览。
- 服务 desktop/stage/ · service.cjs 保存工程与任务，assistant.cjs 创作助手。以下文件均在本目录。
- 表演 · timeline.mjs 采样，direction.mjs 调度 acting.mjs、pose.mjs 与 lighting.mjs。预览和 bake.mjs 共用求解。
- 交换 · bake.mjs → shot.json 与 GLB → engine.py。契约和两端校验器在 shared/schemas/。保留静态单样本轨道、逐帧机位与绝对时间。
- 执行 · executors.cjs 负责版本与兼容性，worker.cjs 负责本机调度与远端传输。新增执行文件同步清单与摘要，旧任务必须验证后才能继续复用。
- 适配器 · engine-bundle.cjs 统一分发，cycles_setup.py 采样与设备，stage_lighting.py 环境与受光组，stage_motion.py 摄影机与姿态，stage_composite.py 合成。
- 画面 · portrait.py 角色，grounding.py 接触，transport.py 分层，variance.py 与 sampling_gpu.py 补算，linear.py 线性时域，output.py 审片，masters.cjs 母版。原生扩展见 native/stage/。
