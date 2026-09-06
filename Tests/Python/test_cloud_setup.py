"""Validate cloud scaffolding locally; never trigger a cloud build or a release."""
from pathlib import Path
import os
import subprocess
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
HOOK = ROOT / "ci_scripts/ci_post_clone.sh"
SCHEME = ROOT / "FrameMark.xcodeproj/xcshareddata/xcschemes/FrameMark.xcscheme"


class CloudSetupTests(unittest.TestCase):
    def test_shared_scheme_archives_the_application(self):
        root = ET.parse(SCHEME).getroot()
        archive = root.find("ArchiveAction")
        self.assertIsNotNone(archive)
        self.assertEqual(archive.attrib["buildConfiguration"], "Release")
        entry = root.find("BuildAction/BuildActionEntries/BuildActionEntry")
        self.assertEqual(entry.attrib["buildForArchiving"], "YES")
        reference = entry.find("BuildableReference")
        self.assertEqual(reference.attrib["BlueprintIdentifier"], "A10000000000000000000006")
        self.assertEqual(reference.attrib["ReferencedContainer"], "container:FrameMark.xcodeproj")
        self.assertIn(reference.attrib["BlueprintIdentifier"], (ROOT / "FrameMark.xcodeproj/project.pbxproj").read_text())

    def test_hook_is_executable_and_valid_shell(self):
        self.assertTrue(os.access(HOOK, os.X_OK))
        result = subprocess.run(["/bin/bash", "-n", str(HOOK)], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("run bash -n scripts/release_testflight.sh", HOOK.read_text())
        self.assertNotIn("--upload-app", HOOK.read_text())

    def test_hook_refuses_non_ci_execution(self):
        environment = {key: value for key, value in os.environ.items() if key not in {"CI", "CI_PRIMARY_REPOSITORY_PATH"}}
        result = subprocess.run(["/bin/bash", str(HOOK)], env=environment, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 64)
        self.assertIn("requires the Xcode Cloud CI environment", result.stderr)

    def test_hook_requires_checkout_in_ci(self):
        environment = dict(os.environ, CI="true")
        environment.pop("CI_PRIMARY_REPOSITORY_PATH", None)
        result = subprocess.run(["/bin/bash", str(HOOK)], env=environment, capture_output=True, text=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Missing Xcode Cloud checkout path", result.stderr)


if __name__ == "__main__":
    unittest.main()
