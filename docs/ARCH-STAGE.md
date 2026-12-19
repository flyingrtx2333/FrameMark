# 演播厅 · 路径相对 desktop/

- 导演台 src/stage/ · StageEditor.vue 组合状态，useStageSelection.js 选择、变换与关键帧，useStageTimeline.js 播放与切镜，useStageDelivery.js 出片设置，useStageReview.js 审片，StageInspector.vue 检查器，StageTimeline.vue 关键帧，viewport.js 预览。
- 服务 desktop/stage/ · service.cjs 组合与素材上传，validate.cjs 工程校验，jobs.cjs 渲染队列与续渲，routes.cjs HTTP 分发，assistant.cjs 创作助手。以下文件均在本目录。
- 表演 · timeline.mjs 采样，direction.mjs 调度 acting.mjs、pose.mjs 与 lighting.mjs。预览和 bake.mjs 共用求解。模型 direction.eyes、head、torso 依次跟随注视目标。stance.mjs 在 plant 开启时按 support 和 cues 计算双脚定点及左脚承重，腿部 IK 优先。启用 direction.gesture 后，articulation 控制肩部随动和单节手指弯曲。articulation.mjs 仅在演员副本上拆分指骨及蒙皮，烘焙同步写出逆绑定矩阵。gesture.mjs 按肩部局部坐标采样前臂，direction.gesture 控制肩肘腕联动，leftCurl、rightCurl 和 cues 按掌面轴收指。手调骨骼和 IK 优先。
- 角色物理 · 检查器 CharacterPhysics.vue → rig-inspect.cjs / rig-report.mjs 检查 GLB。secondary.mjs 在原动作后按 30 Hz 解算发束、衣摆和饰带，motion-cache.mjs 复用逐帧骨链状态。旧 springs 与 secondary 互斥。cloth_physics.py 负责离线布料、分层碰撞、风场与补算预热。不同衣层用独立网格。
- 骨链版本 · secondary.version 1 经典、2 惯性、3 跟随原动作。新建议绑定默认用 2，当前内置动作已驱动动态骨链时用 3。follow-motion.mjs 按原骨段方向解算附加弯曲。版本 3 离线烘焙时手臂避让使用前后帧，发束按上次表面接触修正。切换版本清除 entry。离线细发由 portrait.py 生成，fibre_motion.py 根据表面加速度和局部风场驱动。
- 离线表面物理 · SurfacePhysics.vue → surface-physics.mjs → surface_physics.py。模型 surfacePhysics 按槽指定身体、发束与衣料。Cycles 在变形后按毫米留隙，按静止边长与当前边长之差生成褶皱。独立发丝沿用电影发束的生成设置。hand-clearance.mjs 按衣料三角面与手部蒙皮计算可选肩部旋转，已有手臂 IK 优先。表面校正不写入骨链缓存。
- 物理缓存 · deformation.py 预热并写入任务内 PC2。普通连续审片满足 surface_physics.initial_pose 时由 motion_stream.py 逐帧追加，第 2 帧起每 3 帧保存求解状态。续算核对版本、配置和已写前缀哈希。快门、多帧重建、母版与区间输出保留完整预解算。
- 衣料 · garment_motion.py 按布片解算 drape，anchors 固定衬层附近的衣料，follow 绑定镶边与饰件。可选 pinBones 按指定骨骼的蒙皮权重同步固定贴身衣料和饰边，保留自由垂落区。同一网格与 Blender Cloth 互斥。drape.selfCollision 在 gpu_contacts.py 和 contacts.cl 做弹性约束、顶点扫面和边间避让，surface_physics.py 对原始布片自交区做局部校正。
- 发束与发丝 · lockDynamics 依赖 secondary 发束骨链和身体、发束槽。lock_motion.py 按导向曲线与发束截面避让，flex 按截面加速度驱动发梢回弹，layers 在 lock_layers.py 分别采样每束两侧的运动，独立解算回摆并随主导向避让衣料，twist 根据蒙皮绕导向轴的角速度驱动扭转，启用衣层碰撞时同步修正发束外沿。strand_dynamics.py 按 fibreDynamics 约束七点曲线，开启 fibreCollision 后按父网格变形更新锚点、在角色内跨槽解算锥形线段互撞，再执行头饰和身体避让。
- 首帧 · 普通整段审片先画起始姿态，由 output.py 在第二帧起按需推进。HDR、补帧、时域滤波与快门采样保留预热。worker.cjs 的 firstReceiptMs 从任务执行开始计至首帧回执，secondReceiptGapMs 记录前两帧回执间隔，含延后解算时间。
- 交换 · bake.mjs → shot.json 与 GLB → engine.py。契约和两端校验器在 shared/schemas/。保留静态单样本轨道、逐帧机位与绝对时间。
- 执行 · executors.cjs 负责版本与兼容性，worker.cjs 负责本机调度与远端传输。新增执行文件同步清单与摘要，旧任务必须验证后才能继续复用。
- 适配器 · engine-bundle.cjs 统一分发，cycles_setup.py 采样与设备（普通审片与 HDR 可指定 lightSampling=classic，适合大量发光三角面变形的镜头），stage_lighting.py 环境与受光组，stage_motion.py 摄影机与姿态，stage_composite.py 合成。
- 画面 · portrait.py 角色，grounding.py 接触，transport.py 分层，variance.py 与 sampling_gpu.py 补算，linear.py 线性时域，output.py 审片，masters.cjs 母版。原生扩展见 native/stage/。
