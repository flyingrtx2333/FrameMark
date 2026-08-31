# 帧章 TestFlight 上传说明

本文档用于在本机手工构建并上传 **帧章（FrameMark）** 到 TestFlight，不依赖 GitHub Actions。

## 项目信息

| 项目 | 当前值 |
| --- | --- |
| Xcode 工程 | `FrameMark.xcodeproj` |
| Scheme | `FrameMark` |
| Bundle ID | `com.flyingrtx.framemark` |
| Team ID | `8BPSC5L74V` |
| App Store Connect App ID | `6806787673` |
| 当前已上传版本 | `0.1.0 (4)` |

> 再次上传时，必须使用高于 App Store Connect 中现有最大值的构建号。例如当前最新为 Build 4，下一次至少使用 Build 5。

## 1. 准备 App Store Connect 凭据

本机凭据统一放在：

```bash
~/.appstoreconnect/assettimemachine.env
```

文件只需提供以下变量，**不要把真实值提交到仓库或粘贴到日志中**：

```bash
ASC_KEY_ID="..."
ASC_ISSUER_ID="..."
ASC_KEY_PATH="/absolute/path/AuthKey_XXXXXXXXXX.p8"
```

加载并检查变量；这里只检查是否存在，不打印密钥内容：

```bash
set -a
source ~/.appstoreconnect/assettimemachine.env
set +a

test -n "$ASC_KEY_ID"
test -n "$ASC_ISSUER_ID"
test -f "$ASC_KEY_PATH"
```

`altool`需要能按Key ID找到私钥。当前机器已经配置完成；如果换新机器，可建立标准路径链接：

```bash
mkdir -p ~/.private_keys
ln -sf "$ASC_KEY_PATH" ~/.private_keys/AuthKey_${ASC_KEY_ID}.p8
```

## 2. 确认签名和版本

进入项目目录：

```bash
cd ~/Desktop/AllProjects/FrameMark
```

读取Release的实际构建设置：

```bash
xcodebuild \
  -project FrameMark.xcodeproj \
  -scheme FrameMark \
  -configuration Release \
  -showBuildSettings \
  | egrep 'PRODUCT_BUNDLE_IDENTIFIER|DEVELOPMENT_TEAM|MARKETING_VERSION|CURRENT_PROJECT_VERSION|CODE_SIGN_STYLE'

security find-identity -v -p codesigning
```

上传前应确认：

- Bundle ID为`com.flyingrtx.framemark`；
- Team ID为`8BPSC5L74V`；
- Apple Distribution签名证书有效；
- `CURRENT_PROJECT_VERSION`大于App Store Connect里已经上传的所有Build；
- `FrameMark-Info.plist`中的`CFBundleVersion`必须保持为`$(CURRENT_PROJECT_VERSION)`，不得写死旧Build；
- 普通更新只递增Build，除非需要开新版本列车，否则不要随意修改`MARKETING_VERSION`。

## 3. 递增构建号

下面示例把Build改为5；以后上传时替换为新的未占用数字：

```bash
BUILD=5

python3 - "$BUILD" <<'PY'
from pathlib import Path
import re
import sys

build = sys.argv[1]
path = Path("FrameMark.xcodeproj/project.pbxproj")
text = path.read_text()
updated, count = re.subn(
    r"CURRENT_PROJECT_VERSION = [^;]+;",
    f"CURRENT_PROJECT_VERSION = {build};",
    text,
)
if count == 0:
    raise SystemExit("没有找到 CURRENT_PROJECT_VERSION")
path.write_text(updated)
print(f"已更新 {count} 处 CURRENT_PROJECT_VERSION 为 {build}")
PY
```

复核所有配置已经统一：

```bash
grep -n 'CURRENT_PROJECT_VERSION\|MARKETING_VERSION' \
  FrameMark.xcodeproj/project.pbxproj
```

## 4. 上传前构建检查

先做Release模拟器构建，避免等到归档时才发现编译问题：

```bash
xcodebuild \
  -project FrameMark.xcodeproj \
  -scheme FrameMark \
  -configuration Release \
  -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO \
  build
```

必须看到：

```text
** BUILD SUCCEEDED **
```

## 5. 归档

设置本次版本与构建号。这里仍以`0.1.0 (5)`为例：

```bash
VERSION=0.1.0
BUILD=5
ARCHIVE="/tmp/FrameMark-${VERSION}-${BUILD}.xcarchive"
EXPORT_DIR="/tmp/FrameMark-${VERSION}-${BUILD}-export"

rm -rf "$ARCHIVE" "$EXPORT_DIR"

set -a
source ~/.appstoreconnect/assettimemachine.env
set +a

xcodebuild \
  -project FrameMark.xcodeproj \
  -scheme FrameMark \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE" \
  -allowProvisioningUpdates \
  -authenticationKeyPath "$ASC_KEY_PATH" \
  -authenticationKeyID "$ASC_KEY_ID" \
  -authenticationKeyIssuerID "$ASC_ISSUER_ID" \
  clean archive \
  | tee "/tmp/FrameMark-${VERSION}-${BUILD}-archive.log"
```

必须看到：

```text
** ARCHIVE SUCCEEDED **
```

## 6. 核验归档内容

不要只相信项目设置，要读取归档内真正生成的App：

```bash
APP="$ARCHIVE/Products/Applications/FrameMark.app"

/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Info.plist"
/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Info.plist"
/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Info.plist"
codesign --verify --deep --strict --verbose=2 "$APP"
codesign -d --entitlements :- "$APP" 2>/dev/null | plutil -p -
```

结果必须与计划上传的Bundle ID、版本号和构建号一致。

## 7. 导出IPA

生成临时导出配置：

```bash
EXPORT_OPTIONS="/tmp/FrameMark-ExportOptions.plist"

cat > "$EXPORT_OPTIONS" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>destination</key>
    <string>export</string>
    <key>manageAppVersionAndBuildNumber</key>
    <false/>
    <key>method</key>
    <string>app-store-connect</string>
    <key>signingStyle</key>
    <string>automatic</string>
    <key>stripSwiftSymbols</key>
    <true/>
    <key>teamID</key>
    <string>8BPSC5L74V</string>
    <key>uploadSymbols</key>
    <true/>
</dict>
</plist>
PLIST

xcodebuild \
  -exportArchive \
  -archivePath "$ARCHIVE" \
  -exportPath "$EXPORT_DIR" \
  -exportOptionsPlist "$EXPORT_OPTIONS" \
  -allowProvisioningUpdates \
  -authenticationKeyPath "$ASC_KEY_PATH" \
  -authenticationKeyID "$ASC_KEY_ID" \
  -authenticationKeyIssuerID "$ASC_ISSUER_ID" \
  | tee "/tmp/FrameMark-${VERSION}-${BUILD}-export.log"
```

必须看到：

```text
** EXPORT SUCCEEDED **
```

确认IPA存在：

```bash
IPA="$EXPORT_DIR/帧章.ipa"
test -f "$IPA"
ls -lh "$IPA"
```

## 8. Apple预验证

先验证，成功后再上传：

```bash
set -o pipefail
xcrun altool \
  --validate-app \
  -f "$IPA" \
  --type ios \
  --apiKey "$ASC_KEY_ID" \
  --apiIssuer "$ASC_ISSUER_ID" \
  2>&1 | tee "/tmp/FrameMark-${VERSION}-${BUILD}-validate.log"
```

除了检查退出码，还要检查日志中没有`ERROR:`、`Validation failed`、`STATE_ERROR`或`ENTITY_ERROR`。

## 9. 上传TestFlight

```bash
set -o pipefail
xcrun altool \
  --upload-app \
  -f "$IPA" \
  --type ios \
  --apiKey "$ASC_KEY_ID" \
  --apiIssuer "$ASC_ISSUER_ID" \
  2>&1 | tee "/tmp/FrameMark-${VERSION}-${BUILD}-upload.log"
```

成功时会返回Delivery UUID。记录它，但此时只能说明传输完成，**不能说明TestFlight已经可用**。

## 10. 等待App Store Connect处理完成

使用Hermes自带查询脚本等待指定Build到达`VALID`：

```bash
python3 \
  ~/.hermes/skills/apple/ios-swiftui-app-development/scripts/asc_wait_for_build.py \
  --app-id 6806787673 \
  --build "$BUILD" \
  --env-file ~/.appstoreconnect/assettimemachine.env \
  --timeout 900 \
  --interval 15
```

只有出现以下状态才算本次上传闭环：

```text
processingState=VALID
```

如果超时，应登录App Store Connect检查构建处理状态和Apple邮件，不要重复上传相同Build。

## 11. 保存归档、IPA和日志

处理成功后，把归档和导出文件保存到Xcode Archives，避免`/tmp`被系统清理：

```bash
DATE_DIR="$HOME/Library/Developer/Xcode/Archives/$(date +%F)"
ARCHIVE_DEST="$DATE_DIR/FrameMark ${VERSION} (${BUILD}).xcarchive"
EXPORT_DEST="$DATE_DIR/FrameMark ${VERSION} (${BUILD})-Export"

mkdir -p "$DATE_DIR"
rm -rf "$ARCHIVE_DEST" "$EXPORT_DEST"
mv "$ARCHIVE" "$ARCHIVE_DEST"
mkdir -p "$EXPORT_DEST"
cp -R "$EXPORT_DIR"/. "$EXPORT_DEST"/
cp \
  "/tmp/FrameMark-${VERSION}-${BUILD}-archive.log" \
  "/tmp/FrameMark-${VERSION}-${BUILD}-export.log" \
  "/tmp/FrameMark-${VERSION}-${BUILD}-validate.log" \
  "/tmp/FrameMark-${VERSION}-${BUILD}-upload.log" \
  "$EXPORT_DEST"/
```

## 常见问题

### Build已经存在

错误通常包含：

```text
The bundle version must be higher than the previously uploaded version
```

处理方式：把`CURRENT_PROJECT_VERSION`改成比App Store Connect当前最大Build更大的数字，重新构建、归档、验证和上传。不能重复使用旧Build。

### 版本列车关闭

错误通常包含：

```text
Invalid Pre-Release Train
CFBundleShortVersionString must contain a higher version
```

处理方式：提高`MARKETING_VERSION`，例如从`0.1.0`改为`0.1.1`，同时使用尚未上传过的Build，然后重新归档。

### Provisioning Profile或签名错误

先确认Xcode已登录正确的Apple Developer账号，再检查：

```bash
security find-identity -v -p codesigning
xcodebuild -project FrameMark.xcodeproj -scheme FrameMark -configuration Release -showBuildSettings \
  | egrep 'DEVELOPMENT_TEAM|CODE_SIGN_STYLE|PROVISIONING_PROFILE_SPECIFIER'
```

不要为了绕过错误关闭签名、删除Entitlement或更换Bundle ID。

### 上传命令返回0但日志有ERROR

`altool`偶尔会在输出错误时仍让外层命令表现为成功。因此必须同时检查日志内容：

```bash
grep -E 'ERROR:|Failed to upload|Validation failed|STATE_ERROR|ENTITY_ERROR' \
  "/tmp/FrameMark-${VERSION}-${BUILD}-upload.log"
```

有匹配项时，不要继续等待`VALID`，应先解决错误并重新上传新的Build。

## 完成标准

一次完整的TestFlight发布必须同时满足：

1. Release构建成功；
2. Archive成功，归档内Bundle ID、版本和Build正确；
3. IPA导出成功；
4. Apple预验证成功；
5. 上传返回Delivery UUID且日志无错误；
6. App Store Connect中对应Build达到`VALID`；
7. `.xcarchive`、IPA和四份日志已持久保存。
