# 帧章 iOS

“帧章”原生 iOS 客户端。使用 SwiftUI + URLSession，不引入第三方依赖；只连接用户自己部署的 ComfyUI。

- Bundle ID：`com.flyingrtx.framemark`

## 当前能力

- ComfyUI 地址仅由用户在 App 内填写的 IP/主机名和端口决定，保存在设备本地。
- MiniMax H3 参考图生视频：选择一张参考图、填写提示词，设置时长、画幅、分辨率与参考图保真度。
- 任务直接提交至该 ComfyUI，完成后在 App 内播放、分享或保存输出视频。
- 不包含账号、登录、项目、云端素材、钱包、计费或任何 Story 平台接口。

## 打开与构建

```bash
open FrameMark.xcodeproj
xcodebuild -project FrameMark.xcodeproj -scheme FrameMark -sdk iphonesimulator -configuration Debug CODE_SIGNING_ALLOWED=NO build
```

首次打开后点右上角设置，填写运行 MiniMax H3 工作流的 ComfyUI 地址，例如 `100.96.156.58:55578`。手机必须能访问这个地址。
