#!/bin/bash
# Xcode Cloud preflight only. Signing, archiving and TestFlight distribution belong to the workflow.
set -euo pipefail

if [[ "${CI:-}" != "true" && "${CI:-}" != "TRUE" ]]; then
    echo "This hook requires the Xcode Cloud CI environment; use scripts/verify.py locally." >&2
    exit 64
fi
: "${CI_PRIMARY_REPOSITORY_PATH:?Missing Xcode Cloud checkout path}"
cd "$CI_PRIMARY_REPOSITORY_PATH"
[[ -f FrameMark.xcodeproj/project.pbxproj ]] || { echo "Unexpected checkout root" >&2; exit 64; }

# RTK is optional on Apple's clean workers. Never install tools or upload credentials here.
run() {
    if command -v rtk >/dev/null 2>&1; then
        rtk proxy "$@"
    else
        "$@"
    fi
}

run bash -n scripts/release_testflight.sh
run plutil -lint FrameMark-Info.plist FrameMarkLiveActivity/Info.plist FrameMark.xcodeproj/project.pbxproj

echo "Cloud source preflight passed. Xcode Cloud owns archive/signing/distribution next."
