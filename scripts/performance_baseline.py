#!/usr/bin/env python3
"""Run reproducible offline component measurements; never launches the app or a generation request."""
from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import signal
import subprocess
from verify import source_digest

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    folder = ROOT / "build/performance"
    folder.mkdir(parents=True, exist_ok=True)
    output = folder / "component-baseline.json"
    output.unlink(missing_ok=True)
    before = source_digest()
    env = dict(os.environ, FRAMEMARK_BASELINE_OUTPUT=str(output))
    command = ["rtk", "proxy", "swift", "test", "--configuration", "release", "--scratch-path", "build/swift-tests",
               "--filter", "capturePerformanceBaseline"]
    with subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          start_new_session=True) as process:
        try:
            raw, _ = process.communicate(timeout=240)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGTERM)
                raw, _ = process.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                raw, _ = process.communicate()
            (folder / "baseline.log").write_bytes(raw)
            return 124
    (folder / "baseline.log").write_bytes(raw)
    if process.returncode or not output.exists():
        print(raw.decode(errors="replace")[-16000:])
        return process.returncode or 1
    report = json.loads(output.read_text())
    report["source_sha256_before"] = before
    report["source_sha256_after"] = source_digest()
    report["source_unchanged"] = before == report["source_sha256_after"]
    report["measured_at_utc"] = datetime.now(timezone.utc).isoformat()
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(report["scope"])
    for row in report["history"]:
        cold, warm = row["repository_cold_load"], row["cached_snapshot_lookup"]
        print(f"{row['records']} records: cold p50={cold['p50_ms']:.3f}ms p95={cold['p95_ms']:.3f}ms; "
              f"snapshot p50={warm['p50_ms']:.6f}ms")
    for row in report["images"]:
        values = row["decode_resize_encode"]
        print(f"JPEG -> {row['maximum_pixels']}px: p50={values['p50_ms']:.3f}ms p95={values['p95_ms']:.3f}ms")
    hot = report["thumbnail_memory_hit"]
    print(f"Thumbnail memory hit: p50={hot['p50_ms']:.3f}ms p95={hot['p95_ms']:.3f}ms")
    print(f"Source unchanged: {report['source_unchanged']}; report: {output.relative_to(ROOT)}")
    return 0 if report["source_unchanged"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
