from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import archive_design
import clean_workspace
from release_support import build_page_path, maximum_build


def page(versions, next_link=None):
    return {"data": [{"type": "builds", "attributes": {"version": str(value)}} for value in versions],
            "links": {"next": next_link}}


class ReleasePagingTests(unittest.TestCase):
    def test_reads_every_page_not_just_first(self):
        values = [page([3, 2], "https://api.appstoreconnect.apple.com/v1/builds?filter%5Bapp%5D=123&cursor=next"), page([41, 7])]
        paths = []
        def fetch(path):
            paths.append(path)
            return values.pop(0)
        self.assertEqual(maximum_build(fetch, "123"), 41)
        self.assertEqual(len(paths), 2)
        self.assertTrue(all(path.startswith("/v1/builds?") for path in paths))

    def test_empty_history(self):
        self.assertEqual(maximum_build(lambda _: page([]), "123"), 0)

    def test_rejects_external_or_wrong_resource_links(self):
        for link in ["https://evil.invalid/v1/builds?filter%5Bapp%5D=123",
                     "//api.appstoreconnect.apple.com/v1/builds?filter%5Bapp%5D=123",
                     "http://api.appstoreconnect.apple.com/v1/builds?filter%5Bapp%5D=123",
                     "/v1/users?filter%5Bapp%5D=123", "/v1/builds?filter%5Bapp%5D=456",
                     "/v1/builds?cursor=next", "/v1/builds?filter%5Bapp%5D=123#fragment"]:
            with self.subTest(link=link), self.assertRaises(ValueError):
                build_page_path(link, "123")

    def test_cycle_is_rejected(self):
        with self.assertRaises(ValueError):
            maximum_build(lambda _: page([9], "/v1/builds?filter%5Bapp%5D=123&limit=200"), "123")

    def test_page_limit_does_not_return_partial_maximum(self):
        with self.assertRaises(ValueError):
            maximum_build(lambda _: page([9], "/v1/builds?filter%5Bapp%5D=123&cursor=next"), "123", max_pages=1)

    def test_malformed_response_fails_closed(self):
        for value in [{}, {"data": None}, {"data": [None]}, {"data": [{"type": "other"}]}, page(["1.2"]), page(["１２"])]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                maximum_build(lambda _: value, "123")

    def test_invalid_next_link_does_not_issue_second_request(self):
        calls = []
        def fetch(path):
            calls.append(path)
            return page([9], "https://evil.invalid/v1/builds?filter%5Bapp%5D=123")
        with self.assertRaises(ValueError):
            maximum_build(fetch, "123")
        self.assertEqual(len(calls), 1)

    def test_error_in_later_page_propagates(self):
        calls = []
        def fetch(path):
            calls.append(path)
            if len(calls) == 2:
                raise OSError("offline")
            return page([9], "/v1/builds?filter%5Bapp%5D=123&cursor=next")
        with self.assertRaises(OSError):
            maximum_build(fetch, "123")


class RepositoryHygieneTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="framemark-tools-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "FrameMark.xcodeproj").mkdir()

    def file(self, name, data=b"fixture"):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def test_dry_run_preserves_every_file(self):
        state = self.file(".DS_Store")
        result = clean_workspace.clean(self.root, set(), apply=False)
        self.assertEqual(len(result["entries"]), 1)
        self.assertTrue(state.exists())

    def test_tracked_files_and_design_are_preserved(self):
        state = self.file(".DS_Store")
        design = self.file("design/.DS_Store")
        result = clean_workspace.clean(self.root, {".DS_Store"}, apply=True)
        self.assertFalse(result["entries"])
        self.assertTrue(state.exists() and design.exists())

    def test_developer_state_keeps_custom_scheme(self):
        state = self.file("FrameMark.xcodeproj/xcuserdata/user.xcuserdatad/xcschemes/xcschememanagement.plist")
        scheme = self.file("FrameMark.xcodeproj/xcuserdata/user.xcuserdatad/xcschemes/Personal.xcscheme")
        with patch.object(clean_workspace, "xcode_running", return_value=False):
            clean_workspace.clean(self.root, set(), apply=True, development_state=True)
        self.assertFalse(state.exists())
        self.assertTrue(scheme.exists())

    def test_live_xcode_state_is_not_deleted(self):
        state = self.file("FrameMark.xcodeproj/xcuserdata/user.xcuserdatad/UserInterfaceState.xcuserstate")
        with patch.object(clean_workspace, "xcode_running", return_value=True), self.assertRaises(RuntimeError):
            clean_workspace.clean(self.root, set(), apply=True, development_state=True)
        self.assertTrue(state.exists())

    def test_symlink_is_not_followed(self):
        target = self.file("keep.txt")
        (self.root / ".DS_Store").symlink_to(target)
        self.assertFalse(clean_workspace.candidates(self.root, set()))
        self.assertTrue(target.exists())

    def test_archive_dry_run(self):
        original = self.file("design/concepts/evidence/vip-gilded-render-v1.png")
        archive_design.archive_design(self.root, apply=False)
        self.assertTrue(original.exists())
        self.assertFalse((self.root / archive_design.ARCHIVE).exists())

    def test_archive_roundtrip_and_idempotence(self):
        original = self.file("design/concepts/evidence/vip-gilded-render-v1.png", b"preserve exactly")
        final = self.file("design/concepts/evidence/vip-gilded-render-final.png")
        report = archive_design.archive_design(self.root, apply=True)
        self.assertEqual(report["removed_originals"], 1)
        self.assertFalse(original.exists())
        self.assertTrue(final.exists())
        archive = self.root / archive_design.ARCHIVE
        archive_design.verify_archive(archive)
        with zipfile.ZipFile(archive) as value:
            self.assertEqual(value.read("design/concepts/evidence/vip-gilded-render-v1.png"), b"preserve exactly")
        self.assertEqual(archive_design.archive_design(self.root, apply=True)["removed_originals"], 0)

    def test_existing_archive_never_overwrites_changed_original(self):
        path = "design/concepts/evidence/vip-gilded-render-v1.png"
        self.file(path, b"first")
        archive_design.archive_design(self.root, apply=True)
        changed = self.file(path, b"changed")
        with self.assertRaises(RuntimeError):
            archive_design.archive_design(self.root, apply=True)
        self.assertEqual(changed.read_bytes(), b"changed")

    def test_corrupt_archive_keeps_originals(self):
        original = self.file("design/concepts/evidence/vip-gilded-render-v1.png")
        self.file(archive_design.ARCHIVE, b"broken zip")
        with self.assertRaises(zipfile.BadZipFile):
            archive_design.archive_design(self.root, apply=True)
        self.assertTrue(original.exists())


if __name__ == "__main__":
    unittest.main()
