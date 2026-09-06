#!/usr/bin/env python3
"""Offline checks and optional unsigned simulator build; never invokes the release script."""
from __future__ import annotations

import argparse
import ast
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]


def source_digest() -> str:
    paths = set()
    for folder in (ROOT / "FrameMark", ROOT / "FrameMarkLiveActivity", ROOT / "Tests", ROOT / "scripts",
                   ROOT / "ci_scripts", ROOT / "FrameMark.xcodeproj/xcshareddata"):
        paths.update(path for path in folder.rglob("*") if path.is_file() and path.suffix in {".swift", ".py", ".sh", ".plist", ".strings", ".entitlements", ".png", ".json", ".xcscheme"})
    paths.update([ROOT / "Package.swift", ROOT / "FrameMark-Info.plist", ROOT / "FrameMark.xcodeproj/project.pbxproj"])
    digest = hashlib.sha256()
    for path in sorted(paths):
        digest.update(path.relative_to(ROOT).as_posix().encode())
        digest.update(path.read_bytes())
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--configuration", choices=("Debug", "Release"), help="Also build for arm64 iOS Simulator, without signing")
    args = parser.parse_args()
    for script in (ROOT / "scripts").glob("*.py"):
        ast.parse(script.read_text(), filename=str(script))
    output = ROOT / "build/verification"
    output.mkdir(parents=True, exist_ok=True)
    label = args.configuration or "core"
    steps = [
        ("core-tests", ["swift", "test", "--scratch-path", "build/swift-tests"], 180),
        ("repository-tool-tests", ["python3", "-B", "-m", "unittest", "discover", "-s", "Tests/Python", "-v"], 60),
        ("release-script-syntax", ["bash", "-n", "scripts/release_testflight.sh"], 15),
        ("property-lists", ["plutil", "-lint", "FrameMark-Info.plist", "FrameMarkLiveActivity/Info.plist", "FrameMark.xcodeproj/project.pbxproj"], 30),
        ("diff-whitespace", ["git", "diff", "--check"], 30),
    ]
    if args.configuration:
        steps.append(("simulator-build", [
            "xcodebuild", "-project", "FrameMark.xcodeproj", "-scheme", "FrameMark",
            "-configuration", args.configuration, "-sdk", "iphonesimulator",
            "-destination", "generic/platform=iOS Simulator", "-derivedDataPath", "build/audit-derived-data",
            "ARCHS=arm64", "ONLY_ACTIVE_ARCH=YES", "CODE_SIGNING_ALLOWED=NO", "-jobs", "2", "-quiet", "build",
        ], 480))
    report = {"started_at": datetime.now(timezone.utc).isoformat(), "source_sha256_before": source_digest(), "steps": []}
    for name, command, timeout in steps:
        log = output / f"{label}-{name}.log"
        started = time.monotonic()
        print(f"Running {name}", flush=True)
        with subprocess.Popen(["rtk", "proxy", *command], cwd=ROOT, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, start_new_session=True) as process:
            try:
                raw, _ = process.communicate(timeout=timeout)
                code, text = process.returncode, raw.decode("utf-8", errors="replace")
            except subprocess.TimeoutExpired:
                # Stop only this verification's process group, including child compilers.
                try: os.killpg(process.pid, signal.SIGTERM)
                except ProcessLookupError: pass
                try:
                    raw, _ = process.communicate(timeout=10)
                except subprocess.TimeoutExpired:
                    try: os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError: pass
                    raw, _ = process.communicate()
                code, text = 124, raw.decode("utf-8", errors="replace") + "\nVERIFICATION TIMED OUT\n"
        log.write_text(text)
        report["steps"].append({"name": name, "return_code": code, "seconds": round(time.monotonic() - started, 3),
                                "command": command, "log": log.relative_to(ROOT).as_posix()})
        print(f"{name}: {'PASS' if code == 0 else 'FAIL'} ({code})", flush=True)
        print("\n".join(text.splitlines()[-32:]), flush=True)
        if code:
            break
    report["source_sha256_after"] = source_digest()
    report["source_unchanged_during_verification"] = report["source_sha256_before"] == report["source_sha256_after"]
    report["passed"] = len(report["steps"]) == len(steps) and all(s["return_code"] == 0 for s in report["steps"]) and report["source_unchanged_during_verification"]
    report["completed_at"] = datetime.now(timezone.utc).isoformat()
    report_file = output / f"{label}-results.json"
    report_file.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(f"Report: {report_file.relative_to(ROOT)}", flush=True)
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
