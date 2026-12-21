#!/usr/bin/env python3
"""Archive only known VIP visual iterations; verify every byte before removing originals."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import zipfile
from clean_workspace import safe_path

ROOT = Path(__file__).resolve().parents[2]
IOS_ROOT = Path(__file__).resolve().parents[1]
PATTERN = re.compile(r"vip-gilded-(?:diff|overlay|render|report)-v[12](?:-analysis)?\.(?:png|json)$")
ARCHIVE = "design/archive/2026-09-06-home-vip-iterations.zip"


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def verify_archive(path: Path) -> dict:
    with zipfile.ZipFile(path) as archive:
        if archive.testzip() is not None:
            raise RuntimeError("Archive CRC validation failed")
        manifest = json.loads(archive.read("manifest.json"))
        expected = {"manifest.json"}
        for entry in manifest["entries"]:
            name = entry["path"]
            relative = Path(name)
            if relative.parent.as_posix() != "design/concepts/evidence" or not PATTERN.fullmatch(relative.name):
                raise RuntimeError("Archive contains an unexpected path")
            data = archive.read(name)
            if len(data) != entry["bytes"] or digest(data) != entry["sha256"]:
                raise RuntimeError(f"Archive digest mismatch: {name}")
            expected.add(name)
        if set(archive.namelist()) != expected or len(archive.namelist()) != len(expected):
            raise RuntimeError("Unexpected or duplicate archive members")
        return manifest


def archive_design(root: Path, *, apply: bool) -> dict:
    evidence = root / "design/concepts/evidence"
    destination = root / ARCHIVE
    if not safe_path(root, evidence) or not safe_path(root, destination):
        raise RuntimeError("Refusing symlinked design paths")
    files = sorted(path for path in evidence.glob("*") if PATTERN.fullmatch(path.name))
    entries = []
    for path in files:
        if not safe_path(root, path) or not path.is_file():
            raise RuntimeError("Unexpected design entry")
        data = path.read_bytes()
        entries.append({"path": path.relative_to(root).as_posix(), "bytes": len(data), "sha256": digest(data)})
    manifest = {"version": 1, "entries": entries}
    if apply and entries and not destination.exists():
        destination.parent.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(prefix=".visual-archive-", suffix=".partial", dir=destination.parent)
        os.close(fd)
        partial = Path(name)
        try:
            with zipfile.ZipFile(partial, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
                archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
                for entry in entries:
                    data = (root / entry["path"]).read_bytes()
                    if digest(data) != entry["sha256"]:
                        raise RuntimeError("A design file changed during archiving")
                    archive.writestr(entry["path"], data)
            verify_archive(partial)
            os.link(partial, destination)  # Exclusive publication; never overwrite another archive.
        finally:
            partial.unlink(missing_ok=True)
    if destination.exists():
        manifest = verify_archive(destination)
        archived = {entry["path"]: entry for entry in manifest["entries"]}
        for entry in entries:
            if archived.get(entry["path"]) != entry:
                raise RuntimeError("Existing archive does not match current originals; nothing will be removed")
        if apply:
            # Recheck every source before deleting any source.
            for entry in entries:
                path = root / entry["path"]
                if not safe_path(root, path) or digest(path.read_bytes()) != entry["sha256"]:
                    raise RuntimeError("Source changed after archive verification")
            for entry in entries:
                (root / entry["path"]).unlink()
    return {"applied": apply, "archive": ARCHIVE, "entries": manifest["entries"],
            "original_bytes": sum(entry["bytes"] for entry in manifest["entries"]),
            "archive_bytes": destination.stat().st_size if destination.exists() else None,
            "removed_originals": len(entries) if apply else 0}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not (IOS_ROOT / "FrameMark.xcodeproj").is_dir():
        raise SystemExit("Not a FrameMark repository")
    report = archive_design(ROOT, apply=args.apply)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if args.apply:
        path = IOS_ROOT / "build/verification/design-archive.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
