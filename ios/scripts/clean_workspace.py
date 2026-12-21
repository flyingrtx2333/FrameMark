#!/usr/bin/env python3
"""Conservative cleanup. Dry-run by default; developer state requires an explicit option."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
IOS_ROOT = Path(__file__).resolve().parents[1]
SKIP = {".git", "design", "build", "DerivedData", ".build", ".swiftpm"}
EMPTY_DIRECTORIES = (
    "ios/FrameMark/Features/Account", "ios/FrameMark/Features/Assets",
    "ios/FrameMark/Features/Auth", "ios/FrameMark/Features/Home", "ios/FrameMark/Resources",
)
STATE_NAMES = {"UserInterfaceState.xcuserstate", "xcschememanagement.plist"}


def safe_path(root: Path, path: Path) -> bool:
    try:
        relative = path.relative_to(root)
    except ValueError:
        return False
    current = root
    for part in relative.parts:
        current /= part
        if current.is_symlink():
            return False
    return True


def candidates(root: Path, tracked: set[str], development_state: bool = False) -> list[Path]:
    result: list[Path] = []
    for parent, directories, files in os.walk(root, followlinks=False):
        directories[:] = [name for name in directories if name not in SKIP and not (Path(parent) / name).is_symlink()]
        for name in files:
            path = Path(parent) / name
            relative = path.relative_to(root)
            is_state = (development_state and relative.parts[:2] == ("ios", "FrameMark.xcodeproj")
                        and "xcuserdata" in relative.parts and name in STATE_NAMES)
            if (name == ".DS_Store" or is_state) and relative.as_posix() not in tracked and safe_path(root, path):
                result.append(path)
    for name in EMPTY_DIRECTORIES:
        path = root / name
        if safe_path(root, path) and path.is_dir() and not any(path.iterdir()):
            result.append(path)
    return sorted(result)


def xcode_running() -> bool:
    output = subprocess.check_output(["rtk", "proxy", "ps", "-A", "-o", "comm="], text=True)
    return any(Path(line.strip()).name == "Xcode" for line in output.splitlines())


def clean(root: Path, tracked: set[str], *, apply: bool, development_state: bool = False) -> dict:
    paths = candidates(root, tracked, development_state)
    entries = []
    for path in paths:
        data = path.read_bytes() if path.is_file() else None
        entries.append({"path": path.relative_to(root).as_posix(), "bytes": len(data) if data is not None else 0,
                        "sha256": hashlib.sha256(data).hexdigest() if data is not None else None})
    if apply and development_state and xcode_running():
        raise RuntimeError("Xcode is running; refusing to remove live development state")
    for entry in entries:
        path = root / entry["path"]
        if not apply:
            continue
        if not safe_path(root, path):
            raise RuntimeError("Cleanup path changed to a symlink")
        if entry["sha256"] is None:
            path.rmdir()  # Safe failure if the previously empty directory became nonempty.
        else:
            if hashlib.sha256(path.read_bytes()).hexdigest() != entry["sha256"]:
                raise RuntimeError(f"File changed during cleanup: {entry['path']}")
            path.unlink()
    empty_state_directories = []
    if apply and development_state:
        project = root / "ios/FrameMark.xcodeproj"
        for parent, directories, files in os.walk(project, topdown=False, followlinks=False):
            path = Path(parent)
            if "xcuserdata" in path.relative_to(root).parts and safe_path(root, path):
                try:
                    path.rmdir()
                    empty_state_directories.append(path.relative_to(root).as_posix())
                except OSError:
                    pass  # Custom user schemes and any other files are retained.
    return {"applied": apply, "entries": entries, "file_bytes": sum(item["bytes"] for item in entries),
            "empty_state_directories": empty_state_directories}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--development-state", action="store_true", help="Include two known Xcode state filenames; requires Xcode to be closed")
    args = parser.parse_args()
    if not (IOS_ROOT / "FrameMark.xcodeproj").is_dir() or not (ROOT / ".git").exists():
        raise SystemExit("Refusing to run outside FrameMark")
    output = subprocess.check_output(["rtk", "proxy", "git", "-C", str(ROOT), "ls-files", "-z"])
    tracked = set(output.decode("utf-8").split("\0"))
    report = clean(ROOT, tracked, apply=args.apply, development_state=args.development_state)
    report["date"] = datetime.now(timezone.utc).isoformat()
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if args.apply:
        folder = IOS_ROOT / "build/verification"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "workspace-cleanup.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
