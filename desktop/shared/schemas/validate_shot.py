"""Zero-dependency Python validator for Stage3D baked shot.json (sceneVersion 2).

Mirrors desktop/shared/schemas/validate-shot.mjs so engine.py and bake.mjs share
one cross-language contract.
"""
from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path
from typing import Any

VALID_PROFILES = {"draft", "standard", "cinema", "feature"}
EXPECTED_SPACE = {
    "units": "m",
    "up": "Y",
    "handedness": "right",
    "rotation": "xyzw",
    "lens": "mm",
    "color": "sRGB",
}
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_num(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _is_vec(value: Any, length: int) -> bool:
    return isinstance(value, list) and len(value) == length and all(_is_num(x) for x in value)


def validate_shot_spec(spec: Any) -> tuple[bool, list[str]]:
    errors: list[str] = []
    if not isinstance(spec, dict):
        return False, ["spec must be a JSON object"]

    if "convert" in spec:
        if not isinstance(spec["convert"], str) or not spec["convert"].strip():
            errors.append("convert must be a non-empty string")
        return len(errors) == 0, errors

    if spec.get("sceneVersion") != 2:
        errors.append(f"sceneVersion must be 2 (got {spec.get('sceneVersion')!r})")

    space = spec.get("space")
    if not isinstance(space, dict):
        errors.append("space must be an object")
    else:
        for key, expected in EXPECTED_SPACE.items():
            if space.get(key) != expected:
                errors.append(f"space.{key} must be {expected!r} (got {space.get(key)!r})")

    time = spec.get("time")
    if not isinstance(time, dict):
        errors.append("time must be an object")
    else:
        if not (_is_num(time.get("ticksPerSecond")) and time["ticksPerSecond"] > 0):
            errors.append("time.ticksPerSecond must be a positive number")
        if not isinstance(time.get("rate"), str) or not time["rate"]:
            errors.append("time.rate must be a non-empty string")
        if not (_is_int(time.get("first")) and time["first"] >= 0):
            errors.append("time.first must be a non-negative integer")
        if not (_is_int(time.get("last")) and _is_int(time.get("first")) and time["last"] >= time["first"]):
            errors.append("time.last must be an integer >= time.first")
        if not (_is_num(time.get("ticksPerFrame")) and time["ticksPerFrame"] > 0):
            errors.append("time.ticksPerFrame must be a positive number")

    deps = spec.get("dependencies")
    if not isinstance(deps, dict):
        errors.append("dependencies must be an object")

    shot = spec.get("shot")
    if not isinstance(shot, dict) or not isinstance(shot.get("nodes"), list):
        errors.append("shot.nodes must be an array")
    else:
        node_ids: set[str] = set()
        for idx, node in enumerate(shot["nodes"]):
            if not isinstance(node, dict) or not isinstance(node.get("id"), str) or not node["id"]:
                errors.append(f"shot.nodes[{idx}].id must be a non-empty string")
            else:
                node_ids.add(node["id"])
            if not isinstance(node, dict) or not isinstance(node.get("kind"), str) or not node["kind"]:
                errors.append(f"shot.nodes[{idx}].kind must be a non-empty string")

        cameras = spec.get("cameras")
        if isinstance(cameras, list):
            for idx, cam_id in enumerate(cameras):
                if not isinstance(cam_id, str) or not cam_id:
                    errors.append(f"cameras[{idx}] must be a non-empty string")
                elif node_ids and cam_id not in node_ids:
                    errors.append(f'cameras[{idx}] references unknown node "{cam_id}"')

        motion = spec.get("motion")
        if isinstance(motion, dict):
            for node_id, poses in motion.items():
                if not isinstance(poses, list) or not poses:
                    errors.append(f"motion.{node_id} must be a non-empty array")
                    continue
                first = poses[0]
                if not isinstance(first, dict) or not _is_vec(first.get("p"), 3) or not _is_vec(first.get("q"), 4):
                    errors.append(f"motion.{node_id}[0] must have numeric vec3 p and vec4 q")

    res = spec.get("resolution")
    if not (isinstance(res, list) and len(res) == 2 and all(_is_int(x) and x >= 1 for x in res)):
        errors.append("resolution must be [width, height] positive integers")

    start = spec.get("start")
    end = spec.get("end")
    if not (_is_int(start) and start >= 0):
        errors.append("start must be a non-negative integer")
    if not (_is_int(end) and _is_int(start) and end >= start):
        errors.append("end must be an integer >= start")
    if not isinstance(spec.get("device"), str) or not spec["device"]:
        errors.append("device must be a non-empty string")
    if not (_is_int(spec.get("samples")) and spec["samples"] >= 1):
        errors.append("samples must be a positive integer")
    if spec.get("profile") not in VALID_PROFILES:
        errors.append(f"profile must be one of {', '.join(sorted(VALID_PROFILES))}")
    if not isinstance(spec.get("motion"), dict):
        errors.append("motion must be an object")
    if not isinstance(spec.get("cameras"), list) or not spec["cameras"]:
        errors.append("cameras must be a non-empty array")

    if "rigSources" in spec and spec["rigSources"] is not None:
        rigs = spec["rigSources"]
        if not isinstance(rigs, dict):
            errors.append("rigSources must be an object")
        else:
            for rig_name, rec in rigs.items():
                if not isinstance(rec, dict) or not isinstance(rec.get("source"), str) or not rec["source"]:
                    errors.append(f"rigSources.{rig_name}.source must be a non-empty string")
                elif isinstance(deps, dict) and rec["source"] not in deps:
                    errors.append(f'rigSources.{rig_name}.source "{rec["source"]}" missing from dependencies')
                if not isinstance(rec, dict) or not (_is_int(rec.get("header")) and rec["header"] >= 0):
                    errors.append(f"rigSources.{rig_name}.header must be a non-negative integer")
                if not isinstance(rec, dict) or not (_is_int(rec.get("bytes")) and rec["bytes"] >= 0):
                    errors.append(f"rigSources.{rig_name}.bytes must be a non-negative integer")
                if not isinstance(rec, dict) or not isinstance(rec.get("sha256"), str) or not SHA256_RE.match(rec["sha256"]):
                    errors.append(f"rigSources.{rig_name}.sha256 must be a 64-char hex sha256")

    return len(errors) == 0, errors


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("Usage: validate_shot.py <shot.json>", file=sys.stderr)
        return 2
    payload = json.loads(Path(argv[1]).read_text("utf-8"))
    ok, errors = validate_shot_spec(payload)
    if not ok:
        for err in errors:
            print(f"ERROR: {err}", file=sys.stderr)
        return 1
    print("OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
