#!/usr/bin/env bash
set -euo pipefail

PROJECT="FrameMark.xcodeproj"
SCHEME="FrameMark"
APP_BUNDLE_ID="com.flyingrtx.framemark"
EXTENSION_BUNDLE_ID="com.flyingrtx.framemark.liveactivity"
TEAM_ID="8BPSC5L74V"
APP_PROFILE="FrameMark App Store Apple Sign In 20260906"
EXTENSION_PROFILE="FrameMark LiveActivity App Store 20260906"
ASC_ENV="${ASC_ENV:-$HOME/.appstoreconnect/assettimemachine.env}"
DESTINATION_SIMULATOR="${DESTINATION_SIMULATOR:-platform=iOS Simulator,name=iPhone 17 Pro Max}"
POLL_ATTEMPTS="${POLL_ATTEMPTS:-40}"
POLL_SLEEP_SECONDS="${POLL_SLEEP_SECONDS:-30}"
COMMIT_MESSAGE="${COMMIT_MESSAGE:-feat: add live generation activity}"
SKIP_SIMULATOR_BUILD=0
RELEASE_CURRENT=0

usage() {
    cat <<'USAGE'
Usage: ios/scripts/release_testflight.sh [options]

Build, commit, archive, validate, upload, and wait for FrameMark TestFlight.
The next build number is selected from App Store Connect, not guessed locally.

Options:
  --commit-message "message"  Release commit message.
  --skip-simulator-build      Skip the Release simulator preflight.
  --release-current           Release the current clean commit without creating
                              another build-bump commit. Its build number must
                              already equal the next build number from ASC.
  -h, --help                  Show this help.

Environment:
  ASC_ENV                     ASC credentials env file. It must define
                              ASC_KEY_ID, ASC_ISSUER_ID, and ASC_KEY_PATH.
  DESTINATION_SIMULATOR       Simulator destination for the preflight build.
  POLL_ATTEMPTS               Build-status attempts (default: 40).
  POLL_SLEEP_SECONDS          Seconds between status checks (default: 30).

The script stages only shipping paths: ios/FrameMark-Info.plist,
ios/FrameMark.xcodeproj, ios/FrameMark, ios/FrameMarkLiveActivity,
and the iOS release scripts.
USAGE
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --commit-message)
            COMMIT_MESSAGE="${2:-}"
            [[ -n "$COMMIT_MESSAGE" ]] || { echo "Missing commit message" >&2; exit 64; }
            shift 2
            ;;
        --skip-simulator-build)
            SKIP_SIMULATOR_BUILD=1
            shift
            ;;
        --release-current)
            RELEASE_CURRENT=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            usage >&2
            exit 64
            ;;
    esac
done

cd "$(dirname "$0")/.."

log() { printf '\n[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }
fail() { echo "ERROR: $*" >&2; exit 1; }
require_file() { [[ -f "$1" ]] || fail "Required file not found: $1"; }
require_command() { command -v "$1" >/dev/null 2>&1 || fail "Required command not found: $1"; }

for command in git python3 xcodebuild xcrun security codesign plutil; do require_command "$command"; done
require_file "$PROJECT/project.pbxproj"
require_file "$ASC_ENV"

[[ "$(git branch --show-current)" == "main" ]] || fail "Release must run from main"
git diff --cached --quiet || fail "Release requires an empty index; commit or unstage existing changes first"

git diff --check
require_file scripts/release_support.py
if [[ "$RELEASE_CURRENT" -eq 1 ]]; then
    git diff --quiet || fail "--release-current requires a clean tracked working tree before preflight"
    [[ -z "$(git ls-files --others --exclude-standard -- FrameMark FrameMarkLiveActivity FrameMark.xcodeproj FrameMark-Info.plist scripts/release_testflight.sh scripts/release_support.py)" ]] || fail "Untracked shipping files would not belong to the release commit"
fi

set -a
# shellcheck disable=SC1090
source "$ASC_ENV"
set +a
for name in ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_PATH; do
    [[ -n "${!name:-}" ]] || fail "Missing $name in $ASC_ENV"
done
require_file "$ASC_KEY_PATH"

XCODE_AUTH_ARGS=(
    -authenticationKeyPath "$ASC_KEY_PATH"
    -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
)

log "Querying App Store Connect for the next build number"
ASC_RESULT="$(python3 - "$APP_BUNDLE_ID" <<'PY'
import json
import os
import sys
import time
import urllib.parse
import urllib.request
import jwt

bundle_id = sys.argv[1]
private_key = open(os.environ["ASC_KEY_PATH"], encoding="utf-8").read()
token = jwt.encode(
    {"iss": os.environ["ASC_ISSUER_ID"], "iat": int(time.time()), "exp": int(time.time()) + 1200, "aud": "appstoreconnect-v1"},
    private_key,
    algorithm="ES256",
    headers={"kid": os.environ["ASC_KEY_ID"], "typ": "JWT"},
)
def get(path):
    request = urllib.request.Request(
        "https://api.appstoreconnect.apple.com" + path,
        headers={"Authorization": "Bearer " + token},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)
apps = get("/v1/apps?filter%5BbundleId%5D=" + urllib.parse.quote(bundle_id) + "&limit=10")["data"]
if len(apps) != 1:
    raise SystemExit(f"Expected one ASC app for {bundle_id}, found {len(apps)}")
sys.path.insert(0, "scripts")
from release_support import maximum_build
maximum = maximum_build(get, apps[0]["id"])
print(apps[0]["id"])
print(maximum)
print(maximum + 1)
PY
)"
ASC_APP_ID="$(sed -n '1p' <<<"$ASC_RESULT")"
ASC_MAX_BUILD="$(sed -n '2p' <<<"$ASC_RESULT")"
NEXT_BUILD="$(sed -n '3p' <<<"$ASC_RESULT")"
[[ "$NEXT_BUILD" =~ ^[0-9]+$ ]] || fail "Invalid next build returned by ASC: $NEXT_BUILD"
log "ASC app $ASC_APP_ID; current max build $ASC_MAX_BUILD; releasing build $NEXT_BUILD"

VERSION_RESULT="$(python3 - "$NEXT_BUILD" "$RELEASE_CURRENT" <<'PY'
from pathlib import Path
import re
import sys
path = Path("FrameMark.xcodeproj/project.pbxproj")
text = path.read_text()
versions = sorted(set(re.findall(r"MARKETING_VERSION = ([^;]+);", text)))
if len(versions) != 1:
    raise SystemExit(f"Unexpected marketing versions: {versions}")
current_builds = sorted(set(re.findall(r"CURRENT_PROJECT_VERSION = ([^;]+);", text)))
if sys.argv[2] == "1":
    if current_builds != [sys.argv[1]]:
        raise SystemExit(
            f"--release-current requires build {sys.argv[1]}, found {current_builds}"
        )
    count = 0
else:
    text, count = re.subn(r"CURRENT_PROJECT_VERSION = [^;]+;", f"CURRENT_PROJECT_VERSION = {sys.argv[1]};", text)
    if count < 2:
        raise SystemExit(f"Expected app and extension build settings, updated only {count}")
    path.write_text(text)
print(versions[0])
print(count)
PY
)"
MARKETING_VERSION="$(sed -n '1p' <<<"$VERSION_RESULT")"
UPDATED_BUILD_SETTINGS="$(sed -n '2p' <<<"$VERSION_RESULT")"
if [[ "$RELEASE_CURRENT" -eq 1 ]]; then
    log "Verified current version $MARKETING_VERSION ($NEXT_BUILD)"
else
    log "Set version $MARKETING_VERSION ($NEXT_BUILD) in $UPDATED_BUILD_SETTINGS build settings"
fi

RELEASE_ROOT="$PWD/build/TestFlight-$MARKETING_VERSION-$NEXT_BUILD"
ARCHIVE_DATE="$(date '+%Y-%m-%d')"
ARCHIVE="$HOME/Library/Developer/Xcode/Archives/$ARCHIVE_DATE/FrameMark $MARKETING_VERSION ($NEXT_BUILD).xcarchive"
EXPORT="$RELEASE_ROOT/export"
IPA="$EXPORT/FrameMark.ipa"
SIMULATOR_LOG="$RELEASE_ROOT/simulator-release.log"
ARCHIVE_LOG="$RELEASE_ROOT/archive.log"
EXPORT_LOG="$RELEASE_ROOT/export.log"
VALIDATE_LOG="$RELEASE_ROOT/validate.log"
UPLOAD_LOG="$RELEASE_ROOT/upload.log"
STATUS_LOG="$RELEASE_ROOT/build-status.log"
mkdir -p "$RELEASE_ROOT" "$(dirname "$ARCHIVE")"

if [[ "$SKIP_SIMULATOR_BUILD" -eq 0 ]]; then
    log "Running Release simulator preflight"
    xcodebuild \
        -project "$PROJECT" \
        -scheme "$SCHEME" \
        -configuration Release \
        -destination "$DESTINATION_SIMULATOR" \
        build >"$SIMULATOR_LOG" 2>&1 || { tail -n 180 "$SIMULATOR_LOG"; exit 1; }
    grep -E "warning:|error:" "$SIMULATOR_LOG" || true
    tail -n 20 "$SIMULATOR_LOG"
fi

if [[ "$RELEASE_CURRENT" -eq 1 ]]; then
    git diff --quiet || fail "--release-current requires a clean tracked working tree"
    git diff --cached --quiet || fail "--release-current requires an empty index"
    RELEASE_COMMIT="$(git rev-parse --short HEAD)"
    log "Releasing existing clean commit $RELEASE_COMMIT"
else
    log "Staging shipping source and release script"
    git diff --cached --quiet || fail "Index changed during preflight; refusing to include unrelated staged files"
    git add FrameMark-Info.plist FrameMark.xcodeproj FrameMark FrameMarkLiveActivity scripts/release_testflight.sh scripts/release_support.py
    git diff --cached --check
    git diff --cached --stat
    if git diff --cached --quiet; then
        fail "Nothing is staged; refusing to archive an uncommitted build bump"
    fi
    git commit -m "$COMMIT_MESSAGE"
    RELEASE_COMMIT="$(git rev-parse --short HEAD)"
fi

if ! git diff --quiet -- FrameMark-Info.plist FrameMark.xcodeproj FrameMark FrameMarkLiveActivity scripts/release_testflight.sh scripts/release_support.py; then
    fail "Shipping paths changed after commit"
fi

[[ ! -e "$ARCHIVE" && ! -e "$EXPORT" && ! -L "$ARCHIVE" && ! -L "$EXPORT" ]] || fail "Archive/export already exists; refusing to overwrite release evidence"
mkdir -p "$EXPORT"
log "Archiving committed Release build $RELEASE_COMMIT"
xcodebuild archive \
    -project "$PROJECT" \
    -scheme "$SCHEME" \
    -configuration Release \
    -archivePath "$ARCHIVE" \
    -destination 'generic/platform=iOS' \
    -allowProvisioningUpdates \
    "${XCODE_AUTH_ARGS[@]}" \
    >"$ARCHIVE_LOG" 2>&1 || { tail -n 220 "$ARCHIVE_LOG"; exit 1; }
tail -n 35 "$ARCHIVE_LOG"

APP="$ARCHIVE/Products/Applications/FrameMark.app"
EXTENSION="$APP/PlugIns/FrameMarkLiveActivity.appex"
require_file "$APP/Info.plist"
require_file "$EXTENSION/Info.plist"
ARCHIVE_BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Info.plist")"
ARCHIVE_VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Info.plist")"
ARCHIVE_BUILD="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Info.plist")"
EXTENSION_BUNDLE_ACTUAL="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$EXTENSION/Info.plist")"
[[ "$ARCHIVE_BUNDLE_ID" == "$APP_BUNDLE_ID" ]] || fail "Archive bundle ID mismatch: $ARCHIVE_BUNDLE_ID"
[[ "$ARCHIVE_VERSION" == "$MARKETING_VERSION" ]] || fail "Archive version mismatch: $ARCHIVE_VERSION"
[[ "$ARCHIVE_BUILD" == "$NEXT_BUILD" ]] || fail "Archive build mismatch: $ARCHIVE_BUILD"
[[ "$EXTENSION_BUNDLE_ACTUAL" == "$EXTENSION_BUNDLE_ID" ]] || fail "Extension bundle ID mismatch: $EXTENSION_BUNDLE_ACTUAL"
codesign --verify --deep --strict "$APP"

verify_distribution_signature() {
    local bundle="$1" expected_profile="$2" label="$3"
    local entitlements="$RELEASE_ROOT/$label-entitlements.plist"
    local profile="$RELEASE_ROOT/$label-profile.plist"
    codesign -d --entitlements :- "$bundle" >"$entitlements" 2>/dev/null
    plutil -lint "$entitlements" >/dev/null
    if [[ "$(/usr/libexec/PlistBuddy -c 'Print :get-task-allow' "$entitlements" 2>/dev/null || echo false)" == "true" ]]; then
        fail "$label archive has get-task-allow=true"
    fi
    security cms -D -i "$bundle/embedded.mobileprovision" >"$profile"
    local actual_profile
    actual_profile="$(/usr/libexec/PlistBuddy -c 'Print :Name' "$profile")"
    [[ "$actual_profile" == "$expected_profile" ]] || fail "$label profile mismatch: $actual_profile"
    log "$label signature/profile verified: $actual_profile"
}
verify_distribution_signature "$APP" "$APP_PROFILE" app
verify_distribution_signature "$EXTENSION" "$EXTENSION_PROFILE" extension

cat >"$RELEASE_ROOT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key><string>app-store-connect</string>
    <key>destination</key><string>export</string>
    <key>teamID</key><string>$TEAM_ID</string>
    <key>signingStyle</key><string>manual</string>
    <key>signingCertificate</key><string>Apple Distribution</string>
    <key>provisioningProfiles</key>
    <dict>
        <key>$APP_BUNDLE_ID</key><string>$APP_PROFILE</string>
        <key>$EXTENSION_BUNDLE_ID</key><string>$EXTENSION_PROFILE</string>
    </dict>
    <key>uploadSymbols</key><true/>
</dict>
</plist>
PLIST

log "Exporting IPA"
xcodebuild -exportArchive \
    -archivePath "$ARCHIVE" \
    -exportPath "$EXPORT" \
    -exportOptionsPlist "$RELEASE_ROOT/ExportOptions.plist" \
    -allowProvisioningUpdates \
    "${XCODE_AUTH_ARGS[@]}" \
    >"$EXPORT_LOG" 2>&1 || { tail -n 220 "$EXPORT_LOG"; exit 1; }
if [[ ! -f "$IPA" ]]; then IPA="$(find "$EXPORT" -name '*.ipa' -print -quit)"; fi
[[ -n "${IPA:-}" && -f "$IPA" ]] || fail "IPA not found under $EXPORT"
ls -lh "$IPA"

log "Validating IPA"
xcrun altool --validate-app --type ios --file "$IPA" --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID" >"$VALIDATE_LOG" 2>&1 || { tail -n 180 "$VALIDATE_LOG"; exit 1; }
if grep -Eq 'ERROR:|Validation failed|STATE_ERROR|ENTITY_ERROR' "$VALIDATE_LOG"; then tail -n 180 "$VALIDATE_LOG"; exit 1; fi
tail -n 60 "$VALIDATE_LOG"

log "Uploading IPA"
xcrun altool --upload-app --type ios --file "$IPA" --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID" >"$UPLOAD_LOG" 2>&1 || { tail -n 180 "$UPLOAD_LOG"; exit 1; }
if grep -Eq 'ERROR:|Failed to upload|Upload failed|STATE_ERROR|ENTITY_ERROR' "$UPLOAD_LOG"; then tail -n 180 "$UPLOAD_LOG"; exit 1; fi
tail -n 100 "$UPLOAD_LOG"
DELIVERY_ID="$(grep -Eo '[0-9a-fA-F-]{36}' "$UPLOAD_LOG" | tail -n 1)"
[[ -n "$DELIVERY_ID" ]] || fail "Delivery UUID not found in upload log"
printf 'DELIVERY_ID=%s\n' "$DELIVERY_ID" >"$RELEASE_ROOT/delivery-id.txt"

log "Waiting for App Store Connect VALID"
: >"$STATUS_LOG"
for attempt in $(seq 1 "$POLL_ATTEMPTS"); do
    echo "--- attempt $attempt $(date) ---" | tee -a "$STATUS_LOG"
    set +e
    STATUS_OUTPUT="$(xcrun altool --build-status --delivery-id "$DELIVERY_ID" --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID" 2>&1)"
    STATUS_CODE=$?
    set -e
    printf '%s\n' "$STATUS_OUTPUT" | tee -a "$STATUS_LOG"
    if grep -q 'BUILD-STATUS: VALID' <<<"$STATUS_OUTPUT"; then
        cat <<SUMMARY

TestFlight release complete.
Version: $MARKETING_VERSION ($NEXT_BUILD)
Commit: $RELEASE_COMMIT
Delivery UUID: $DELIVERY_ID
Status: BUILD-STATUS: VALID
Archive: $ARCHIVE
IPA: $IPA
Logs: $RELEASE_ROOT
SUMMARY
        exit 0
    fi
    if grep -Eq 'BUILD-STATUS: (FAILED|INVALID)' <<<"$STATUS_OUTPUT"; then fail "ASC processing failed"; fi
    [[ "$STATUS_CODE" -eq 0 ]] || echo "Status request returned $STATUS_CODE; retrying" | tee -a "$STATUS_LOG"
    sleep "$POLL_SLEEP_SECONDS"
done
fail "Timed out waiting for ASC VALID; inspect $STATUS_LOG"
