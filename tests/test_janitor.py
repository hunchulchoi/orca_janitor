import json
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path

TOOL = str(Path(__file__).parent.parent / "orca-janitor")


def sh(cwd, *cmd):
    subprocess.run(cmd, cwd=cwd, check=True, capture_output=True)


class Clean(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.repo = self.root / "repo"
        self.repo.mkdir()
        sh(self.repo, "git", "init", "-qb", "main")
        sh(self.repo, "git", "config", "user.name", "t")
        sh(self.repo, "git", "config", "user.email", "t@example.invalid")
        sh(self.repo, "git", "config", "commit.gpgsign", "false")
        self.commit(self.repo, ".gitignore", ".env\nnode_modules/\n")

    def tearDown(self):
        self.tmp.cleanup()

    def commit(self, tree, name, text):
        (tree / name).write_text(text)
        sh(tree, "git", "add", ".")
        sh(tree, "git", "commit", "-qm", name)

    def tree(self, name, *args):
        path = self.root / name
        sh(self.repo, "git", "worktree", "add", "-q", *(args or ("-b", name)), str(path))
        return path

    def clean(self, *args):
        r = subprocess.run([sys.executable, TOOL, "clean", "--no-orca", "--repo", str(self.repo), *args],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        return r.stdout

    def test_dry_run_removes_nothing(self):
        w = self.tree("a")
        self.assertIn("would remove", self.clean("--merged-days", "0"))
        self.assertTrue(w.exists())

    def test_removes_merged_and_keeps_branch_and_main(self):
        w = self.tree("a")
        (w / "node_modules").mkdir()
        (w / "node_modules/x").write_text("x")
        self.clean("--merged-days", "0", "--apply")
        self.assertFalse(w.exists())
        self.assertTrue(self.repo.exists())
        sh(self.repo, "git", "rev-parse", "--verify", "refs/heads/a")

    def test_squash_merge_counts_as_merged(self):
        w = self.tree("a")
        self.commit(w, "one", "1")
        self.commit(w, "two", "2")
        sh(self.repo, "git", "merge", "--squash", "a")
        sh(self.repo, "git", "commit", "-qm", "squash")
        self.clean("--merged-days", "0", "--apply")
        self.assertFalse(w.exists())

    def test_keeps_recent_merged(self):
        w = self.tree("a")
        self.assertIn("keep", self.clean("--apply"))
        self.assertTrue(w.exists())

    def test_unmerged_only_goes_when_idle(self):
        w = self.tree("a")
        self.commit(w, "one", "1")
        self.assertIn("not merged", self.clean("--merged-days", "0", "--apply"))
        self.assertTrue(w.exists())
        self.clean("--idle-days", "0", "--apply")
        self.assertFalse(w.exists())

    def test_only_limits_removal_and_json_reports_it(self):
        a, b = self.tree("a"), self.tree("b")
        result = json.loads(self.clean("--merged-days", "0", "--apply", "--json", "--only", str(a)))
        self.assertEqual({i["path"]: i["action"] for i in result["items"]},
                         {str(self.repo): "main", str(a): "removed", str(b): "would remove"})
        self.assertFalse(a.exists())
        self.assertTrue(b.exists())

    def test_only_ignores_age_but_not_safety(self):
        young, dirty = self.tree("young"), self.tree("dirty")
        (dirty / "new").write_text("x")
        items = {i["path"]: i for i in json.loads(self.clean("--json"))["items"]}
        self.assertTrue(items[str(young)]["deletable"])
        self.assertFalse(items[str(dirty)]["deletable"])
        self.assertFalse(items[str(self.repo)]["deletable"])
        result = json.loads(self.clean("--apply", "--json", "--only", str(young), "--only", str(dirty),
                                       "--only", str(self.repo)))
        actions = {i["path"]: i["action"] for i in result["items"]}
        self.assertEqual(actions, {str(self.repo): "main", str(young): "removed", str(dirty): "failed"})
        self.assertTrue(dirty.exists())
        self.assertFalse(young.exists())

    def test_reports_size_without_counting_nested_worktrees_twice(self):
        inner = self.repo / "node_modules/inner"
        sh(self.repo, "git", "worktree", "add", "-q", "-b", "inner", str(inner))
        (inner / "node_modules").mkdir()
        (inner / "node_modules/big").write_bytes(b"x" * 5_000_000)
        size = {i["path"]: i["bytes"] for i in json.loads(self.clean("--json"))["items"]}
        self.assertGreaterEqual(size[str(inner)], 5_000_000)
        self.assertLess(size[str(self.repo)], 2_000_000)

    def assertKept(self, w, reason):
        self.assertIn(reason, self.clean("--merged-days", "0", "--idle-days", "0", "--apply"))
        self.assertTrue(w.exists())

    def test_keeps_untracked(self):
        w = self.tree("a")
        (w / "new").write_text("x")
        self.assertKept(w, "uncommitted")

    def test_keeps_modified(self):
        w = self.tree("a")
        (w / ".gitignore").write_text("changed")
        self.assertKept(w, "uncommitted")

    def test_keeps_env_file(self):
        w = self.tree("a")
        (w / ".env").write_text("X=1")
        self.assertKept(w, "local files: .env")

    def test_keeps_locked(self):
        w = self.tree("a")
        sh(self.repo, "git", "worktree", "lock", str(w))
        self.assertKept(w, "locked")

    def test_keeps_detached_only_copy(self):
        w = self.tree("a", "--detach")
        self.commit(w, "one", "1")
        self.assertKept(w, "detached commits")

    def test_keeps_in_use(self):
        w = self.tree("a")
        p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], cwd=w)
        try:
            self.assertKept(w, "in use")
        finally:
            p.kill()
            p.wait()

    def test_keeps_in_use_by_cmdline(self):
        w = self.tree("a")
        p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)", str(w)], cwd=self.root)
        try:
            self.assertKept(w, "in use")
        finally:
            p.kill()
            p.wait()

    def test_only_matches_posix_style_path(self):
        a, b = self.tree("a"), self.tree("b")
        result = json.loads(self.clean("--merged-days", "0", "--apply", "--json", "--only", a.as_posix()))
        self.assertEqual({i["path"]: i["action"] for i in result["items"]},
                         {str(self.repo): "main", str(a): "removed", str(b): "would remove"})
        self.assertFalse(a.exists())
        self.assertTrue(b.exists())


class Deps(unittest.TestCase):
    def plan(self, *names):
        with tempfile.TemporaryDirectory() as d:
            for n in names:
                Path(d, n).write_text("")
            return subprocess.run([sys.executable, TOOL, "deps", "--dry-run", d],
                                  capture_output=True, text=True, encoding="utf-8", errors="replace",
                                  check=True).stdout

    def test_picks_package_manager(self):
        self.assertIn("pnpm install --frozen-lockfile", self.plan("pnpm-lock.yaml", "package-lock.json"))
        self.assertIn("npm install --prefer-offline", self.plan("package-lock.json"))
        self.assertIn("uv sync --frozen", self.plan("uv.lock", "requirements.txt"))
        self.assertIn("uv pip install", self.plan("requirements.txt"))
        self.assertIn("nothing to do", self.plan())

    @unittest.skipUnless(sys.platform == "darwin", "clonefile is macOS only")
    def test_clones_only_finished_install_with_same_lockfile(self):
        tool = types.ModuleType("janitor")
        exec(Path(TOOL).read_text(), tool.__dict__)
        with tempfile.TemporaryDirectory() as d:
            root = Path(d).resolve()
            main = root / "main"
            main.mkdir()
            (main / "package-lock.json").write_text("{}")
            (main / ".gitignore").write_text("node_modules/\n")
            sh(main, "git", "init", "-qb", "main")
            sh(main, "git", "add", ".")
            sh(main, "git", "-c", "user.name=t", "-c", "user.email=t@example.invalid",
               "-c", "commit.gpgsign=false", "commit", "-qm", "i")
            for name in ("a", "b", "c"):
                sh(main, "git", "worktree", "add", "-q", str(root / name))
            (root / "a/node_modules").mkdir()
            self.assertIsNone(tool.clone_node_modules(root / "b"))  # unfinished install
            (root / "a/node_modules/.package-lock.json").write_text("{}")
            self.assertEqual(tool.clone_node_modules(root / "b"), root / "a")
            self.assertTrue((root / "b/node_modules/.package-lock.json").exists())
            (root / "c/package-lock.json").write_text('{"x":1}')
            self.assertIsNone(tool.clone_node_modules(root / "c"))


if __name__ == "__main__":
    unittest.main()
