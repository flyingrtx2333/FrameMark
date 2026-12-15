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

CONTRACT = json.loads(Path(__file__).with_name("shot.v2.schema.json").read_text("utf8"))
AIR = CONTRACT["$defs"]["localAir"]
DETAIL_RULES = CONTRACT["$defs"]["environmentOptics"]["properties"]
FIELDS = CONTRACT["oneOf"][1]["properties"]
VALID_PROFILES = FIELDS["profile"]["enum"]
EXPECTED_SPACE = {k: FIELDS["space"]["properties"][k]["const"] for k in FIELDS["space"]["required"]}
POSE = FIELDS["motion"]["additionalProperties"]["items"]
VECTORS = {k: POSE["properties"][k]["minItems"] for k in POSE["required"]}
SCALARS = tuple(k for k, rule in POSE["properties"].items() if rule["type"] == "number")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")


def _physics_field(value, rule):
    if '$ref' in rule:
        return _physics_field(value, CONTRACT['$defs'][rule['$ref'].split('/')[-1]])
    if 'enum' in rule:
        return value in rule['enum']
    if 'const' in rule:
        return _is_num(value) and value == rule['const']
    kind = rule['type']
    if kind == 'object':
        fields = rule['properties']
        return (isinstance(value, dict) and all(k in value for k in rule['required']) and
                all(k in fields and _physics_field(v, fields[k]) for k, v in value.items()))
    if kind == 'array':
        return (isinstance(value, list) and rule['minItems'] <= len(value) <= rule['maxItems']
                and all(_physics_field(item, rule['items']) for item in value))
    if kind == 'string':
        return isinstance(value, str) and rule['minLength'] <= len(value) <= rule['maxLength']
    if kind == 'boolean':
        return isinstance(value, bool)
    return ((_is_int if kind == 'integer' else _is_num)(value)
            and rule['minimum'] <= value <= rule['maximum'])


def _valid_performance(node):
    d = node.get('direction')
    if d is None:
        return True
    if not isinstance(d, dict):
        return False
    fields = CONTRACT['$defs']['direction']['properties']
    if node.get('kind') != 'model':
        return all(d.get(k) is None for k in fields)
    if any(d.get(k) is not None and not _physics_field(d[k], rule)
           for k, rule in fields.items() if k != 'cues'):
        return False
    cues = d.get('cues')
    if cues is None:
        return True
    cue_fields = fields['cues']['items']['properties']
    return (isinstance(cues, list) and len(cues) <= fields['cues']['maxItems']
            and all(isinstance(c, dict) and all(c.get(k) is None or _physics_field(c[k], rule)
                    for k, rule in cue_fields.items()) for c in cues))


def _valid_physics(node):
    if node.get('finishes') is not None and not isinstance(node['finishes'], list):
        return False
    for f in node.get('finishes') or []:
        if isinstance(f, dict) and 'fabric' in f and (
                f.get('style') != 'cloth' or not _physics_field(f['fabric'], CONTRACT['$defs']['fabric'])):
            return False
    if 'surfacePhysics' in node:
        config = node['surfacePhysics']
        if node.get('kind') != 'model' or not _physics_field(config, CONTRACT['$defs']['surfacePhysics']):
            return False
        if config.get('lockDynamics'):
            rig = node.get('secondary')
            if (not config['hair'] or not isinstance(rig, dict) or not isinstance(rig.get('chains'), list)
                    or not any(isinstance(c, dict) and c.get('kind') == 'hair' for c in rig['chains'])):
                return False
        drape = config.get('drape')
        cloth = config['cloth'] + (drape['follow'] + drape.get('anchors', []) if drape else [])
        if drape and (not config['cloth'] or any(f.get('simulate') and f.get('slot') in cloth
                for f in node.get('finishes') or [] if isinstance(f, dict))):
            return False
        if config.get('fibreCollision') and not config.get('fibreDynamics'):
            return False
        if config.get('fibreDynamics') and not any(
                isinstance(f, dict) and f.get('style') == 'hair' and f.get('slot') in config['hair']
                and isinstance(f.get('portrait'), dict) and _is_int(f['portrait'].get('curves'))
                and f['portrait']['curves'] > 0 for f in node.get('finishes') or []):
            return False
        slots = config['skin'] + config['hair'] + cloth
        if len(slots) > 128 or len(slots) != len(set(slots)) or config['gap'] >= config['reach']:
            return False
        if config.get('handLimit') and not (config['skin'] and config['cloth']):
            return False
        if not (config['hair'] or config['cloth']):
            return False
        if not config['skin'] and (config['hair'] or not (config['wrinkle'] or drape)):
            return False
    if 'secondary' not in node:
        return True
    s = node['secondary']
    if node.get('kind') != 'model' or node.get('springs') or not _physics_field(s, CONTRACT['$defs']['secondary']):
        return False
    names = [b for c in s['chains'] for b in c['bones']]
    used = set(names)
    if len(names) > 192 or len(used) != len(names) or any(c['a'] in used or c['b'] in used for c in s['colliders']):
        return False
    return 'entry' not in s or (s['entry']['bones'] == names and len(s['entry']['state']) == 6*len(names))


def _valid_air(air):
    if not isinstance(air, dict) or air.get("shape", "ellipsoid") not in AIR["properties"]["shape"]["enum"]:
        return False
    color = air.get("color")
    if not isinstance(color, str) or len(color) != 7 or not color.startswith("#"):
        return False
    if not all(c in "0123456789abcdef" for c in color[1:].lower()):
        return False
    for key, rule in AIR["properties"].items():
        if rule.get("type") != "number" or (key not in air and key not in AIR["required"]):
            continue
        value = air.get(key)
        if not _is_num(value) or not rule["minimum"] <= value <= rule["maximum"]:
            return False
    return True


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
        if len(spec) != 1:
            errors.append("unexpected conversion fields")
        if not isinstance(spec["convert"], str) or not spec["convert"].strip():
            errors.append("convert must be a non-empty string")
        return len(errors) == 0, errors

    if spec.get("sceneVersion") != FIELDS["sceneVersion"]["const"]:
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
        count = (spec["end"] - spec["start"] + 1
                 if _is_int(spec.get("start")) and _is_int(spec.get("end")) else 0)
        if (not isinstance(time, dict) or not _is_int(time.get("first")) or not _is_int(time.get("last"))
                or time["last"] - time["first"] + 1 != count):
            errors.append("time range does not match frame count")
        mix = shot.get('lightMix', {'enabled': False})
        roles = CONTRACT['$defs']['lightMix']['properties'].keys() - {'enabled'}
        if (not isinstance(mix, dict) or not isinstance(mix.get('enabled'), bool) or
                any(k not in roles or not _is_vec(pair, 2) or any(abs(v) > 4 for v in pair)
                    for k, pair in mix.items() if k != 'enabled')):
            errors.append('shot.lightMix invalid')
        if 'windField' in shot and not _physics_field(shot['windField'], CONTRACT['$defs']['windField']):
            errors.append('shot.windField invalid')
        if 'clothLead' in spec and not (_is_int(spec['clothLead']) and 0 <= spec['clothLead'] < count):
            errors.append('clothLead invalid')
        nodes = {}
        motion = spec.get("motion")
        for idx, node in enumerate(shot["nodes"]):
            if (not isinstance(node, dict) or not isinstance(node.get("id"), str)
                    or not node["id"] or node["id"] in nodes):
                errors.append(f"shot.nodes[{idx}].id must be a unique non-empty string")
                continue
            if not isinstance(node.get("kind"), str) or not node["kind"]:
                errors.append(f"shot.nodes[{idx}].kind is missing")
            if not _valid_performance(node):
                errors.append(f'shot.nodes[{idx}].direction invalid')
            if not _valid_physics(node):
                errors.append(f'shot.nodes[{idx}] physics invalid')
            if 'lightZone' in node and (node['lightZone'] not in [*roles, 'neutral'] or
                    node.get('kind') not in ('model', 'box', 'sphere', 'plane', 'torus', 'cylinder', 'group')
                    or node.get('lightRig') or node.get('air')):
                errors.append(f'shot.nodes[{idx}].lightZone invalid')
            overrides = node.get('zoneOverride', {})
            if ('zoneOverride' in node and (node.get('kind') != 'area' or not isinstance(overrides, dict)
                    or any(k not in roles or not _is_vec(pair, 2) or any(abs(v) > 4 for v in pair)
                           for k, pair in overrides.items()))):
                errors.append(f'shot.nodes[{idx}].zoneOverride invalid')
            if 'bypassZones' in node and (node.get('kind') != 'area' or not isinstance(node['bypassZones'], bool)):
                errors.append(f'shot.nodes[{idx}].bypassZones invalid')
            if node.get("air") is not None and (node.get("kind") != "group" or node.get("lightRig") or
                                                not _valid_air(node["air"])):
                errors.append(f"shot.nodes[{idx}].air invalid")
            slots = node.get("finishes")
            for surface in [node] + (slots if isinstance(slots, list) else []):
                if not isinstance(surface, dict) or "optics" not in surface:
                    continue
                optics = surface["optics"]
                if not isinstance(optics, dict):
                    errors.append(f"shot.nodes[{idx}].optics must be an object")
                    continue
                for key, rule in DETAIL_RULES.items():
                    v = optics.get(key)
                    if key in optics and (not _is_num(v) or not rule["minimum"] <= v <= rule["maximum"]):
                        errors.append(f"shot.nodes[{idx}].optics.{key} out of range")
            nodes[node["id"]] = node.get("kind")
            if not isinstance(motion, dict) or node["id"] not in motion:
                errors.append(f'missing motion.{node["id"]}')

        cameras = spec.get("cameras")
        if isinstance(cameras, list):
            if len(cameras) != count:
                errors.append("cameras must contain one entry per frame")
            for i, key in enumerate(cameras):
                if not isinstance(key, str) or nodes.get(key) != "camera":
                    errors.append(f'cameras[{i}] references invalid camera "{key}"')
                    break

        if isinstance(motion, dict):
            for key, poses in motion.items():
                if key not in nodes:
                    errors.append(f"motion.{key} references unknown node")
                if not isinstance(poses, list) or not poses or len(poses) not in (1, count):
                    errors.append(f"motion.{key} must have one or {count} samples")
                    continue
                kind = nodes.get(key)
                for i, v in enumerate(poses):
                    if (not isinstance(v, dict) or any(not _is_vec(v.get(k), size) for k, size in VECTORS.items())
                            or any(k in v and not _is_num(v[k]) for k in SCALARS)
                            or (kind == "camera" and not (v.get("lens", 0) > 0 and _is_num(v.get("focus"))))
                            or (kind in ("area", "sun", "point", "spot") and not _is_num(v.get("power")))):
                        errors.append(f"invalid pose at motion.{key}[{i}]")
                        break
        regions = spec.get("faceRegions")
        if "faceRegions" in spec and (not isinstance(regions, list) or len(regions) not in (1, count)
                or any(not isinstance(frame, list) or any(not _is_vec(r, 3) for r in frame) for frame in regions)):
            errors.append("invalid faceRegions")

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

    if "rigSources" in spec:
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
