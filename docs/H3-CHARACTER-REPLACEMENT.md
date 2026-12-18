# H3 人物替换方案与操作流程

记录日期：2026-11-17。依据「帧章」聊天、实际 API 工作流及本地试片记录整理；本文记录已做过的实验，不代表 FrameMark 客户端已集成这些能力。

## 方案选择

| 需求 | 已采用的方案 | 验证情况 |
| --- | --- | --- |
| 源视频中同时替换两个人物 | H3 Ref2VA 多参考图，提示词绑定人物与左右位置；不加载 Character Swap LoRA | 黄仁勋／苏姿丰约 3 秒舞蹈试片已获用户认可；手部、局部脸型和动作时序仍有偏差 |
| 单个人物替换，沿用原表演 | 一张人物照 + `MiniMaxH3AddGuide` 逐帧对齐引导 + Character Swap v1.1 LoRA | 讲话片段约 10 秒已完成，保留生成的完整人物及黑皮衣 |
| 多参考图 + 文字生成新场景，无源视频 | 沿用 Ref2VA，移除源视频输入 | 工作流已准备，尚未实际生成验收 |
| 换新台词、配音及口型 | 人物替换完成后另做配音和口型驱动 | 截至本文记录时仍在原聊天处理中，未验收 |

人物替换会重生成画面；原动作、背景和文字不保证逐像素保留。字幕、声音和需要严格保留的区域由后期处理。

## 环境与模型

### 机器分工

| 机器 | 硬件／目录 | 职责与服务 |
| --- | --- | --- |
| 3070 Ti 编码端 | 8GB 显存、32GB 内存；`D:\ComfyUI-H3-Encode`，模型放在 `C:\FrameMarkH3-Models` | 参考图、提示词及视频编码；`127.0.0.1:8194` |
| 4080 生成端 | RTX 4080 Laptop，12GB 显存、32GB 内存；`D:\ComfyUI-H3` | Q3 采样、视频解码；`127.0.0.1:8190` |
| Mac | 原实验目录见文末 | 准备素材、提交任务、缓存中转、剪辑与交付 |

两端使用 ComfyUI 0.45.0 / `ee34406` 源码快照。编码端记录为 Python 3.10.19、PyTorch 2.10.0+cu126；生成端为 Python 3.12.9、PyTorch 2.14.1+cu130。这里是试片环境快照；更新模型、节点或缓存格式后需重新验收兼容性。

### 固定模型

| 用途 | 文件 |
| --- | --- |
| 视频主模型，生成端 | `MiniMax-H3-Ref2VA-Pruned-Q3_K_M.gguf` |
| 参考／文字编码器，编码端 | `qwen3vl-32B-MiniMax-H3-Q2_K.gguf` |
| 视频 VAE，两端 | `minimax_h3_video_vae_int8_convrot.safetensors` |
| 音频 VAE，原双人生成工作流 | `minimax_h3_audio_vae_fp32.safetensors` |
| DMD 加速 LoRA，强度 1 | `minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors` |
| 单人替换 LoRA，仅单人方案启用，强度 1 | `minimax_h3_character_swap_v1.1_ref2va_fro.safetensors` |

两端还需安装对应 H3、GGUF 节点，以及自定义缓存节点 `H3SaveReferenceConditioning` / `H3LoadReferenceConditioning`。缓存实现原文件位于实验目录的 `work/h3-deploy/h3_conditioning_cache.py`，部署到各端 `ComfyUI/custom_nodes/`。它将 conditioning 张量和结构一起保存为 safetensors；不是只传普通图片或裸 latent。

### 低显存设置

- 4080：`--reserve-vram 1.0 --disable-dynamic-vram --disable-pinned-memory --cache-none --preview-method none`。
- 3070 Ti：同上，但用 `--reserve-vram 4.0`，保持 NORMAL_VRAM，不加 `--lowvram`。模型目录通过 `extra_model_paths.yaml` 接入。
- 确保 `ComfyUI/output/conditioning/` 可写；新部署同时确认 `output/` 已存在。
- 3070 Ti 低预留配置曾在 GGUF 词嵌入展开时显存不足。提前卸载 VAE 没解决；最终通过预留 4 GiB，让更多权重留在系统内存跑通，无需保留实验中的源码修改。

单机运行也可以，但必须先编码、队列空闲后重启释放编码器，再加载主模型生成。此前同时保留两套模型使系统内存不足、采样显著变慢；ComfyUI Desktop 界面本身不能解决内存问题。

## 通用流程：3070 Ti 编码 → 4080 生成

```text
人物参考照 + 提示词 + 源视频
            ↓ 3070 Ti
参考编码／引导编码 → output/conditioning/<任务名>.safetensors
            ↓ 传输并校验 SHA-256
4080 载入缓存 → Q3 + LoRA → 采样 → VAE 解码 → 视频
            ↓ Mac
声音／字幕／必要区域合成 → 检查全片 → 交付
```

1. **准备素材**：检查人物照片、源动作、遮挡和镜头切换。照片、视频放入编码端 `ComfyUI/input/`；先从短片、480p 开始。
2. **选择工作流**：双人使用 `encode-split-api.json` / `render-split-api.json`；单人使用 `encode-gorbachev-swap-api.json` / `render-gorbachev-swap-api.json`。原文件位置见文末。
3. **修改编码图**：替换 `LoadImage`、`LoadVideo`、提示词、尺寸及帧数；给每次任务独立的缓存文件名。按下文选择普通视频参考或逐帧引导。
4. **提交编码**：向编码端 `POST /prompt`，请求体为 `{"prompt": <API 工作流对象>, "client_id": "<独立任务标识>"}`。保存响应中的 `prompt_id`，检查 `GET /history/<prompt_id>` 明确成功及实际输出文件。
5. **传缓存**：从编码端 `ComfyUI/output/conditioning/` 传至生成端同名目录，核对两端 SHA-256；本次已验证经 Mac 临时中转的 SCP。编码缓存通常为几十 MB，不必每次搬模型。
6. **修改生成图**：`H3LoadReferenceConditioning` 使用同一缓存名；`EmptyMiniMaxH3LatentAV` 的尺寸、帧数必须与编码一致；使用独立视频输出前缀。
7. **提交生成**：向 4080 的 `/prompt` 提交并保存新的任务 ID；等待历史明确成功，再按 `SaveVideo` 输出取文件。双机流程不需为释放编码器而重启 4080。
8. **后期及验收**：按需求处理原声、配音、字幕、画面合成，检查全片后交付。生成任务成功不等于换人成功。

这些 JSON 是 **ComfyUI API 工作流**，不是可直接打开为节点画布的前端工作流。端口均绑定各机器本地回环地址，Mac 访问需使用相应 SSH 转发；生成端转发示例（SSH 别名按现有配置填写）：

```bash
ssh -o ProxyJump=none -N -L 18190:127.0.0.1:8190 <生成机 SSH 别名>
```

此时 Mac 上通过 `http://127.0.0.1:18190` 访问 4080。3070 Ti 可按同样方式将远端 8194 转发到 Mac 的 18194，SSH 主机名按现有配置填写。

提交响应丢失或网络断开，先查 `/queue` 与 `/history`，不要直接重复提交。服务重启前必须确认队列空闲。单机释放编码器使用现有启动脚本：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:/ComfyUI-H3/start-h3.ps1 -Restart
```

换人物图、提示词、引导视频、尺寸或时长后必须重新编码；仅改生成随机种子可复用缓存。双机可让编码端准备下一条、生成端处理当前条，但目前没有批量吞吐实测。

## 双人替换：多参考绑定

编码连接：两张 `LoadImage` 分别接 `ref_images.ref_image_0`、`ref_images.ref_image_1`；`LoadVideo → GetVideoComponents` 接 `ref_videos.ref_video_0`；由 `MiniMaxH3ReferenceToVideo → H3SaveReferenceConditioning` 保存缓存。

提示词沿用六段结构：`subject_definitions`、`summary`、`retention_analysis`、`detailed_description`、`overall_soundscape`、`non_diegetic_music`。重点写清：

- Picture 1 / Subject 1 对应左侧人物，Picture 2 / Subject 2 对应右侧人物。
- 每个人的脸型、头发、眼镜及衣服分别来自哪张图。
- Video 1 提供动作、站位、遮挡、场景和机位；不要把参考照片的静态姿势带进动作。
- 手臂交叠时也要保持身份和服装归属，不能互换。

成功配方：832×480、73 帧、24fps，约 3.04 秒；引导视频 416×240；`ref_image_size=match`；Q3、DMD 强度 1、Euler / simple、8 步，种子 `20261117`，video shift 12、audio shift 3。分块视频解码为 tile 512、overlap 64、temporal 32、temporal overlap 8。

本方案不加 Character Swap LoRA：此前双人实验出现串脸。这个结论只针对当前双人试片，不表示单人 LoRA 不可用。

## 单人替换：逐帧引导 + Character Swap

普通视频参考的首版成功解码，但仍保留原人物的秃头及额头特征，换人失败。修正方案为：

1. 一张人物图进入 `MiniMaxH3ReferenceToVideo`，定义替换身份及所需服装。
2. 源视频经 `LoadVideo → GetVideoComponents` 后，进入 `MiniMaxH3AddGuide.image`。
3. `MiniMaxH3ReferenceToVideo` 的 conditioning 与 latent 分别接 `MiniMaxH3AddGuide.positive`、`.latent`，并连接视频 VAE，`frame_idx=0`。
4. 保存 **AddGuide 输出**的 conditioning；本版不再将源片接成普通 `ref_videos.ref_video_0`。
5. 生成端按 **Q3 → DMD LoRA → Character Swap v1.1 LoRA → SigmaShift** 顺序加载；两项 LoRA 强度均为 1，提示词以 `body_swap:` 开头。

实测源片为辞职讲话录像第 6–16 秒，编码时取至 16.125 秒；引导视频 320×240，生成 640×480、243 帧、24fps，种子 `2026111702`。先生成约 10.125 秒，最终裁成 240 帧、正好 10 秒；不为凑时长拉伸原声。

用户最终选择保留生成的完整人物及黑皮衣，因此使用整幅生成画面；此前只将头部合成回原西装的草稿已被替代。按需求决定整幅采用还是局部合成，不能把两种交付混成同一版。

### 声音与字幕边界

该 10 秒试片恢复的是原俄语讲话音轨，并未完成新台词配音或音素级口型同步。后续恶搞版本替换了中文字幕，但仍保留俄语原声；中文字幕不是原声翻译。原声相关性检查只证明音轨保留，不能证明口型准确。

新中文台词需另做配音及口型驱动；截至记录时，原聊天正在选择方案，不能记为已跑通。双人舞蹈交付的是静音版本，生成音轨也未验收。真实人物合成应在交付说明中明确其合成／虚构性质；具体字幕及可见标识按对应版本记录。

## 实测结果与已知限制

| 试验 | 结果 |
| --- | --- |
| 单机 4080 双人成功样例 | 编码 52.57 秒，生成 194.52 秒；显存峰值约 10.6 GiB，进程内存峰值约 13.5 GiB |
| 双机同素材 | 编码 35.88 秒，缓存约 36 MB、传输 11.13 秒，生成 190.78 秒；合计约 237.79 秒 |
| 双机资源采样 | 3070 Ti 编码 GPU 最高约 5.35 GiB、进程 RSS 20.56 GiB；4080 生成 GPU 最高约 11.17 GiB |
| 单人 10 秒修正版 | Character Swap + 对齐引导换人成功；生成约 1256 秒，约 21 分钟 |
| Q2 与 Q3 对照 | Q2 约 174 秒、Q3 约 203 秒；Q2 仅省约 0.5 GiB 显存，人物和手臂重影明显，默认保留 Q3 |

以上均为特定素材的单次记录，部分显存数据为定时采样；不包含首次模型部署、失败重试和人工协调。10 秒单人逐帧引导明显更慢，不能按 3 秒双人试片线性估时。Q4 尚未实测。

双机分工主要让 4080 不必加载编码器、减少模型切换，并为并行处理不同任务留出空间；生成阶段的显存压力仍存在。单条任务总耗时未明显缩短。

验收时检查整段身份是否稳定、左右是否互换、低头抬头及遮挡是否串脸、衣服是否正确、手与道具是否接触合理、动作是否完成、字幕是否损坏，以及音轨、时长和口型是否符合本次需求。已知仍有手指和局部脸型变形、动作时序偏差；未验证更多人物、长视频或更高分辨率。

## 原始工作流与证据位置

本文保存在仓库；下列素材、JSON 和试片仍在原实验目录，**尚未随仓库归档**。迁移机器时应连同节点实现、启动配置及任务记录一起备份，不能只复制本文。

Mac 原实验根目录（作者本机路径，未随仓库归档）：`~/Documents/Codex/2026-11-17/qu/`。

| 相对实验根目录的位置 | 内容 |
| --- | --- |
| `outputs/h3-huang-su/` | `SUCCESS-RECIPE.txt`、`trial-record.json`、双人 encode/render API JSON、提示词、参考照、静音试片 |
| `outputs/h3-split-test/` | `README.txt`、`trial-record.json`、`encode-split-api.json` / `render-split-api.json`、哈希及资源采样、`huang-su-split.mp4` |
| `outputs/h3-gorbachev/` | `trial-record.json`、单人原版与修正版 API JSON、提示词、10 秒成片及后续字幕版本 |
| `outputs/h3-multi-reference/` | 无源视频的 `1-encode-api.json` / `2-render-api.json`、提示词及说明；待实测 |
| `work/h3-deploy/` | 自定义缓存节点、启动脚本、部署说明 |
| `work/h3-gorbachev/` | 源片、选段、低分辨率引导及检查用画面 |

4080 已保存 `D:\ComfyUI-H3\SUCCESS-RECIPE.txt`，多参考图待运行包在 `D:\ComfyUI-H3\workflows\multi-reference`。任务 ID、源素材出处和哈希以各目录 `trial-record.json` 为准；单人记录中早期 head-only 方案已被 `user_correction` 和 `final_compositing` 字段替代。

后续每次改方案，补记：输入来源与哈希、模型和节点版本、工作流与提示词、缓存名与哈希、编码／生成任务 ID、实际耗时、交付版本、全片检查结论及未解决问题。未实测的流程保持“待验证”，不要仅凭任务成功或文件存在标记效果通过。
