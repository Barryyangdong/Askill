"""Exercise the upload skill against an isolated, pinned companion."""
import gzip
import hashlib
import json
import os
import runpy
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile, ZipInfo


class WorkspaceResolverTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name) / "with spaces"
        scripts = self.base / "imported skill/scripts"
        scripts.mkdir(parents=True)
        for name in ("resolve-workspace.py", "verify-source.mjs"):
            shutil.copy(Path(__file__).with_name(name), scripts / name)
        self.resolver = scripts / "resolve-workspace.py"
        ref = scripts.parent / "references"
        ref.mkdir()
        self.embedded = ref / "source-manifest.json.gz"
        self.companion = self.base / "Askill-1.0.14.zip"
        self.project = self.base / "project"
        self.files = {"scripts/start": b"run", "README.md": b"documentation",
                      "knowledge/mentors/example.json": b"local fixture"}
        self.manifest = json.dumps({"format": 1, "product": "Askill", "files": {
            name: hashlib.sha256(content).hexdigest() for name, content in self.files.items()
        }}).encode()
        with ZipFile(self.companion, "x") as archive:
            archive.writestr("SKILL.md", b"upload metadata")
            for name, content in self.files.items():
                member = ZipInfo("Askill/" + name)
                member.external_attr = 0o100755 << 16
                archive.writestr(member, content)
            archive.writestr("Askill/source-manifest.json", self.manifest)
        (ref / "workspace.json").write_text(json.dumps({
            "version": "1.0.14", "archive": self.companion.name,
            "sha256": hashlib.sha256(self.companion.read_bytes()).hexdigest(),
            "manifest_sha256": hashlib.sha256(self.manifest).hexdigest(),
        }))

    def invoke(self, *args, success=True):
        process = subprocess.run([sys.executable, self.resolver, *args], capture_output=True)
        self.assertEqual(process.returncode, 0 if success else 1, process.stderr)
        return json.loads(process.stdout if success else process.stderr)

    def test_bundle_of_another_release_is_reused_when_its_files_are_official(self):
        ns = runpy.run_path(str(self.resolver))
        self.project.mkdir()
        (self.project / "source-manifest.json").write_text('{"format":1,"product":"Askill","files":{}}')
        # run_path hands back a copy of the globals; patch the ones resolve() actually reads.
        ns["resolve"].__globals__["verify_release_files"] = lambda repo, pin: "1.0.13"
        result = ns["resolve"](self.project, None, None)
        self.assertEqual((result["verified_files"], result["version"], result.get("outdated")), ("release-files", "1.0.13", True))

    def test_install_reuse_and_never_overwrite(self):
        self.assertEqual(self.invoke("--archive", self.companion, "--destination", self.project)["action"], "installed")
        self.assertFalse((self.project / "SKILL.md").exists())
        self.assertEqual(self.invoke("--repo", self.project)["action"], "reused")
        source = self.project / "scripts/start"
        source.write_bytes(b"changed")
        self.invoke("--repo", self.project, success=False)
        self.invoke("--archive", self.companion, "--destination", self.project, success=False)
        self.assertEqual(source.read_bytes(), b"changed")

    def prepare_checkout(self):
        for name, data in self.files.items():
            target = self.project / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        (self.project / "README.md").write_text("updated upload instructions")

    def test_checkout_and_companion_validation(self):
        self.prepare_checkout()
        self.assertEqual(self.invoke("--repo", self.project, "--archive", self.companion)["action"], "reused")
        (self.project / "scripts/start").write_text("outdated binary")
        self.invoke("--repo", self.project, "--archive", self.companion, success=False)
        self.companion.write_bytes(b"wrong companion")
        dest = self.base / "unused"
        self.invoke("--archive", self.companion, "--destination", dest, success=False)
        self.assertFalse(dest.exists())

    def test_checkout_reuse_with_upload_manifest_only(self):
        self.prepare_checkout()
        self.assertIn("--archive", self.invoke("--repo", self.project, success=False)["error"])
        self.embedded.write_bytes(gzip.compress(self.manifest))
        self.assertEqual(self.invoke("--repo", self.project)["action"], "reused")
        self.assertFalse((self.project / "source-manifest.json").exists())
        (self.project / "scripts/start").write_text("different version")
        self.assertIn("scripts/start", self.invoke("--repo", self.project, success=False)["error"])

    def test_embedded_manifest_must_be_valid_and_match_the_pin(self):
        self.prepare_checkout()
        for invalid in [b"invalid", gzip.compress(self.manifest)[:-4]]:
            self.embedded.write_bytes(invalid)
            self.assertIn("compressed workspace manifest", self.invoke("--repo", self.project, success=False)["error"])
        self.embedded.write_bytes(gzip.compress(self.manifest + b" "))
        self.assertIn("does not match", self.invoke("--repo", self.project, success=False)["error"])

    def test_installed_manifest_cannot_fall_back_to_embedded_checkout_rules(self):
        self.prepare_checkout()
        self.embedded.write_bytes(gzip.compress(self.manifest))
        (self.project / "source-manifest.json").write_bytes(self.manifest)
        self.assertIn("README.md", self.invoke("--repo", self.project, success=False)["error"])

    def test_git_only_upload_verifies_all_public_files_without_a_private_inventory(self):
        self.prepare_checkout()
        ref = self.embedded.parent
        public = json.loads(self.manifest)
        public["files"]["README.md"] = hashlib.sha256((self.project / "README.md").read_bytes()).hexdigest()
        content = json.dumps(public).encode()
        (ref / "git-workspace.json").write_bytes(content)
        pin = json.loads((ref / "workspace.json").read_bytes())
        pin["git_manifest_sha256"] = hashlib.sha256(content).hexdigest()
        (ref / "workspace.json").write_text(json.dumps(pin))
        self.assertEqual(self.invoke("--repo", self.project)["verified_files"], "git-workspace")
        (self.project / "scripts/start").write_text("wrong release")
        self.assertIn("scripts/start", self.invoke("--repo", self.project, success=False)["error"])
        (ref / "git-workspace.json").write_bytes(content + b" ")
        self.assertIn("Git checkout manifest", self.invoke("--repo", self.project, success=False)["error"])

    def test_new_public_code_can_be_reused_with_the_exact_local_data_release(self):
        self.prepare_checkout()
        ref = self.embedded.parent
        allowed = b"updated startup"
        public = json.loads(self.manifest)
        public["files"]["scripts/start"] = hashlib.sha256(allowed).hexdigest()
        raw = json.dumps(public).encode()
        (ref / "git-workspace.json").write_bytes(raw)
        pin = json.loads((ref / "workspace.json").read_bytes())
        pin["git_manifest_sha256"] = hashlib.sha256(raw).hexdigest()
        (ref / "workspace.json").write_text(json.dumps(pin))
        script = self.project / "scripts/start"
        script.write_bytes(allowed)
        self.assertEqual(self.invoke("--repo", self.project, "--archive", self.companion)["action"], "reused")
        data = self.project / "knowledge/mentors/example.json"
        data.write_bytes(b"changed local fixture")
        self.invoke("--repo", self.project, "--archive", self.companion, success=False)
        data.write_bytes(self.files["knowledge/mentors/example.json"])
        script.write_text("unknown version")
        self.invoke("--repo", self.project, "--archive", self.companion, success=False)


if __name__ == "__main__":
    unittest.main()


class ReleaseCheckoutTest(unittest.TestCase):
    """A checkout moved to a newer official release by the workbench's one-click update stays valid."""

    def git(self, cwd, *args):
        env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}
        return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, encoding="utf-8", env=env).stdout.strip()

    def test_older_release_is_reused_for_update_and_api_vouches_when_git_is_offline(self):
        ns = runpy.run_path(str(Path(__file__).with_name("resolve-workspace.py")))
        verify, mismatch = ns["verify_release_checkout"], ns["WorkspaceMismatch"]
        with tempfile.TemporaryDirectory() as base:
            official, repo = Path(base, "official"), Path(base, "repo")
            (official / "orchestrator").mkdir(parents=True)
            self.git(official, "init", "-q", "-b", "main")
            for version in ("2.1.0", "2.3.0"):
                (official / "orchestrator/package.json").write_text(json.dumps({"version": version}))
                self.git(official, "add", "-A")
                self.git(official, "commit", "-qm", version)
                self.git(official, "tag", "v" + version)
            self.git(base, "clone", "-q", str(official), str(repo))
            pin = {"version": "2.5.0"}
            self.assertEqual(verify(repo, pin, remote=str(official)), "2.3.0", "older release reused, update follows")
            self.git(repo, "checkout", "-q", "v2.1.0")
            with self.assertRaises(mismatch, msg="too old for one-click update"):
                verify(repo, pin, remote=str(official))
            self.git(repo, "checkout", "-q", "v2.3.0")
            head = self.git(repo, "rev-parse", "HEAD")
            offline = str(Path(base, "missing.git"))
            self.assertEqual(verify(repo, pin, remote=offline, api=lambda tag: head if tag == "v2.3.0" else None), "2.3.0")
            with self.assertRaises(mismatch, msg="API reports another commit"):
                verify(repo, pin, remote=offline, api=lambda tag: "0" * 40)
            with self.assertRaises(mismatch, msg="API unreachable"):
                verify(repo, pin, remote=offline, api=lambda tag: None)

    def test_clone_downloads_the_pinned_commit_and_rejects_tampered_mirrors(self):
        ns = runpy.run_path(str(Path(__file__).with_name("resolve-workspace.py")))
        clone, mismatch = ns["clone_workspace"], ns["WorkspaceMismatch"]
        with tempfile.TemporaryDirectory() as base:
            official = Path(base, "official")
            official.mkdir()
            self.git(official, "init", "-q", "-b", "main")
            (official / "app.txt").write_text("pinned")
            self.git(official, "add", "-A")
            self.git(official, "commit", "-qm", "pinned")
            commit = self.git(official, "rev-parse", "HEAD")
            (official / "app.txt").write_text("later")
            self.git(official, "commit", "-qam", "later")
            # Allow fetching a commit that is not a branch tip from a local path, as GitHub does.
            self.git(official, "config", "uploadpack.allowReachableSHA1InWant", "true")
            manifest = json.dumps({"format": 1, "product": "Askill", "commit": commit,
                                   "files": {"app.txt": hashlib.sha256(b"pinned").hexdigest()}}).encode()
            pin = {"version": "2.5.0", "commit": commit}
            offline = "file://" + str(Path(base, "missing.git"))
            result = clone(Path(base, "a"), pin, remote=offline, mirrors=("https://m.example/",),
                           mirror_url=lambda prefix: "file://" + str(official), manifest=manifest)
            self.assertEqual((result["action"], result["source"]), ("cloned", "mirror:m.example"))
            self.assertEqual((Path(base, "a") / "app.txt").read_text(), "pinned")
            self.assertEqual(self.git(Path(base, "a"), "remote", "get-url", "origin"), offline, "updates use the official address")
            with self.assertRaises(ValueError):
                clone(Path(base, "a"), pin, remote=offline, mirrors=(), manifest=manifest)
            tampered = dict(pin, commit=self.git(official, "rev-parse", "HEAD"))
            with self.assertRaises(mismatch):
                clone(Path(base, "b"), tampered, remote="file://" + str(official), mirrors=(), manifest=manifest)
            self.assertFalse(Path(base, "b").exists(), "a copy that fails the file check is removed")
            with self.assertRaises(mismatch):
                clone(Path(base, "c"), {k: v for k, v in pin.items() if k != "commit"}, remote=offline, mirrors=(), manifest=manifest)

    def test_unpacked_release_is_confirmed_file_by_file_against_github(self):
        ns = runpy.run_path(str(Path(__file__).with_name("resolve-workspace.py")))
        verify, mismatch = ns["verify_release_files"], ns["WorkspaceMismatch"]
        blob = lambda data: hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
        official = {"orchestrator/package.json": b'{"version": "2.3.0"}', "app.ts": b"code\n",
                    "start.cmd": b"@echo off\n", "README.md": b"git readme", "desktop/test/x.test.ts": b"t"}
        tree = {name: blob(data) for name, data in official.items()}
        with tempfile.TemporaryDirectory() as base:
            repo = Path(base)
            local = dict(official, **{"start.cmd": b"@echo off\r\n", "README.md": b"bundle readme"})
            del local["desktop/test/x.test.ts"]
            for name, data in local.items():
                (repo / name).parent.mkdir(parents=True, exist_ok=True)
                (repo / name).write_bytes(data)
            commits = lambda tag: "c" * 40 if tag == "v2.3.0" else None
            trees = lambda commit: tree if commit == "c" * 40 else None
            self.assertEqual(verify(repo, {"version": "2.5.0"}, commit_api=commits, tree_api=trees), "2.3.0")
            with self.assertRaises(mismatch, msg="API unreachable"):
                verify(repo, {"version": "2.5.0"}, commit_api=lambda tag: None, tree_api=trees)
            (repo / "app.ts").write_bytes(b"changed\n")
            with self.assertRaises(mismatch, msg="a program file was changed"):
                verify(repo, {"version": "2.5.0"}, commit_api=commits, tree_api=trees)
            (repo / "orchestrator/package.json").write_bytes(b'{"version": "2.1.0"}')
            with self.assertRaises(mismatch, msg="too old to update itself"):
                verify(repo, {"version": "2.5.0"}, commit_api=commits, tree_api=trees)

    def test_stopped_git_proxy_is_named(self):
        ns = runpy.run_path(str(Path(__file__).with_name("resolve-workspace.py")))
        dead, verify, proxy_down = ns["dead_git_proxy"], ns["verify_release_checkout"], ns["ProxyDown"]
        with tempfile.TemporaryDirectory() as base:
            repo = Path(base, "repo")
            repo.mkdir()
            self.git(repo, "init", "-q", "-b", "main")
            (repo / "app.txt").write_text("v")
            self.git(repo, "add", "-A")
            self.git(repo, "commit", "-qm", "v")
            isolated = {"GIT_CONFIG_GLOBAL": str(Path(base, "no-global")), "GIT_CONFIG_NOSYSTEM": "1"}
            saved = {k: os.environ.get(k) for k in isolated}
            os.environ.update(isolated)
            try:
                self.assertIsNone(dead(repo, env={}, probe=lambda h, p: False), "no proxy set")
                self.git(repo, "config", "http.proxy", "127.0.0.1:7897")
                self.assertEqual(dead(repo, env={}, probe=lambda h, p: False),
                                 {"proxy": "127.0.0.1:7897", "source": "git setting http.proxy"})
                self.assertIsNone(dead(repo, env={}, probe=lambda h, p: True), "proxy running")
                self.git(repo, "config", "--unset", "http.proxy")
                self.assertEqual(dead(repo, env={"ALL_PROXY": "socks5://[::1]:1080"}, probe=lambda h, p: False)["source"],
                                 "environment variable ALL_PROXY")
                self.assertIsNone(dead(repo, env={"HTTPS_PROXY": "http://10.0.0.2:7897"}, probe=lambda h, p: False),
                                  "a proxy on another machine is not judged")
                # A real stopped proxy: a loopback port nothing listens on, against an unreachable remote.
                import socket
                with socket.socket() as s:
                    s.bind(("127.0.0.1", 0))
                    port = s.getsockname()[1]
                self.git(repo, "config", "http.proxy", f"127.0.0.1:{port}")
                with self.assertRaises(proxy_down) as raised:
                    verify(repo, {"version": "1.0.0"}, remote=str(Path(base, "missing.git")))
                self.assertIn(f"127.0.0.1:{port}", str(raised.exception))
            finally:
                for k, v in saved.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v

    def test_release_tag_checkout(self):
        ns = runpy.run_path(str(Path(__file__).with_name("resolve-workspace.py")))
        verify, mismatch = ns["verify_release_checkout"], ns["WorkspaceMismatch"]
        with tempfile.TemporaryDirectory() as base:
            official, repo = Path(base, "official"), Path(base, "repo")
            official.mkdir()
            self.git(official, "init", "-q", "-b", "main")
            for version in ("1.0.18", "1.0.19"):
                (official / "app.txt").write_text(version)
                self.git(official, "add", "-A")
                self.git(official, "commit", "-qm", version)
                self.git(official, "tag", "-a", "v" + version, "-m", version)
            self.git(base, "clone", "-q", str(official), str(repo))
            pin = {"version": "1.0.18"}
            self.assertEqual(verify(repo, pin, remote=str(official)), "1.0.19")
            with self.assertRaises(mismatch):
                verify(repo, {"version": "1.0.20"}, remote=str(official))
            (repo / "app.txt").write_text("changed")
            with self.assertRaises(mismatch):
                verify(repo, pin, remote=str(official))
            self.git(repo, "checkout", "-q", "--", "app.txt")
            (official / "app.txt").write_text("unreleased")
            self.git(official, "commit", "-qam", "main only")
            self.git(repo, "pull", "-q")
            with self.assertRaises(mismatch):
                verify(repo, pin, remote=str(official))
