import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path


MODULE = Path(__file__).with_name("intake.py")
spec = importlib.util.spec_from_file_location("fork_intake", MODULE)
intake = importlib.util.module_from_spec(spec)
spec.loader.exec_module(intake)


class TrustedIntakeTest(unittest.TestCase):
    # INA-41 requires a reviewed exact fork ref, base and check set.
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.repo = self.root / "fork"
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")
        (self.repo / "README.md").write_text("Fork CI\n")
        self.git("add", "README.md")
        self.git("commit", "-qm", "Initial test repository")
        self.base = self.git("rev-parse", "HEAD")
        self.git("checkout", "-qb", "inf/example")
        (self.repo / "README.md").write_text("Fork CI branch\n")
        self.git("commit", "-qam", "Change test repository")
        self.head = self.git("rev-parse", "HEAD")
        self.request = {"repository": intake.FORK, "ref": "refs/heads/inf/example", "commit": self.head,
                        "base": self.base, "checks": ["linux-branch"]}
        self.approval = self.root / "approval.json"
        self.approval.write_text(json.dumps(self.request))
        self.approval.chmod(0o600)

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.repo, check=True, capture_output=True, text=True).stdout.strip()

    def test_exact_approved_ref_and_base_fetch(self):
        request = intake.approved_request(self.approval)
        store = intake._fetch_approved(request, self.root / "result", str(self.repo))
        self.assertEqual(intake.git(["rev-parse", "refs/heads/approved"], store), self.head)

    def test_moved_branch_is_rejected(self):
        (self.repo / "README.md").write_text("Moved after approval\n")
        self.git("commit", "-qam", "Move test branch")
        with self.assertRaisesRegex(ValueError, "moved"):
            intake._fetch_approved(self.request, self.root / "result", str(self.repo))

    def test_moved_base_is_rejected(self):
        self.git("checkout", "-q", "main")
        (self.repo / "README.md").write_text("Base moved after approval\n")
        self.git("commit", "-qam", "Move test base")
        with self.assertRaisesRegex(ValueError, "moved"):
            intake._fetch_approved(self.request, self.root / "result", str(self.repo))

    def test_other_repository_and_unsupported_checks_are_rejected(self):
        for field, value in (("repository", "other/project"), ("checks", ["mac"])):
            with self.subTest(field=field):
                self.approval.write_text(json.dumps({**self.request, field: value}))
                with self.assertRaises(ValueError):
                    intake.approved_request(self.approval)

    def test_approval_readable_by_others_is_rejected(self):
        self.approval.chmod(0o644)
        with self.assertRaisesRegex(ValueError, "owner-only"):
            intake.approved_request(self.approval)

    def test_symlink_to_approval_is_rejected(self):
        link = self.root / "link.json"
        link.symlink_to(self.approval)
        with self.assertRaises(OSError):
            intake.approved_request(link)


if __name__ == "__main__":
    unittest.main()
