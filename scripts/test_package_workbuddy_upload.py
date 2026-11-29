import hashlib
import gzip
import json
import os
from pathlib import Path
import re
import runpy
import tempfile
import unittest
from zipfile import ZipFile


SCRIPTS = Path(__file__).resolve().parent
build_upload = runpy.run_path(str(SCRIPTS / "package-workbuddy-upload.py"))["build"]
source_packager = runpy.run_path(str(SCRIPTS.parent / "skills/askill/scripts/package-workbuddy.py"))
build_skill = source_packager["build"]


class WorkBuddyUploadTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.full = Path(temp.name) / "complete.zip"
        self.upload = self.full.with_name("upload.zip")
        skill = self.full.with_name("source-skill.zip")
        build_skill(skill)
        with ZipFile(skill) as source, ZipFile(self.full, "w") as bundle:
            for entry in source.infolist():
                content = source.read(entry)
                if entry.filename == "SKILL.md":
                    before, header, body = content.decode().split("---", 2)
                    header = re.sub(r'^version: .+$', 'version: "1.0.14"', header, count=1, flags=re.MULTILINE)
                    content = (before + "---" + header + "---" + body).encode()
                bundle.writestr(entry, content)
            bundle.writestr("Askill/scripts/setup", b"setup")
            self.manifest = json.dumps({"product": "Askill", "format": 1, "release": False,
                "files": {"scripts/setup": hashlib.sha256(b"setup").hexdigest()}}).encode()
            bundle.writestr("Askill/source-manifest.json", self.manifest)

    def test_repository_metadata_reaches_the_generated_root_skill(self):
        source_metadata = json.loads((SCRIPTS.parent / "skills/askill/workbuddy-metadata.json").read_bytes())
        with ZipFile(self.full.with_name("source-skill.zip")) as source:
            header = source.read("SKILL.md").decode().split("---", 2)[1]
            fields = {k: json.loads(v) for k, v in (line.split(":", 1) for line in header.strip().splitlines())}
        self.assertEqual(fields["version"], source_metadata["version"])
        for key in ("examples_zh", "examples_en"):
            self.assertEqual(fields[key], source_metadata[key])
            self.assertEqual(len(fields[key]), 3)

    def test_pins_full_delivery_and_preserves_its_workbuddy_scripts(self):
        build_upload(self.full, self.upload)
        self.assertLess(self.upload.stat().st_size, 3_000_000)
        with ZipFile(self.full) as full, ZipFile(self.upload) as upload:
            pin = json.loads(upload.read("references/workspace.json"))
            self.assertEqual(pin["sha256"], hashlib.sha256(self.full.read_bytes()).hexdigest())
            self.assertEqual(pin["manifest_sha256"], hashlib.sha256(self.manifest).hexdigest())
            self.assertEqual(gzip.decompress(upload.read("references/source-manifest.json.gz")), self.manifest)
            self.assertEqual(upload.read("references/full-package-deployment.md"), full.read("references/deployment.md"))
            self.assertEqual(full.read("SKILL.md").split(b"---\n")[1], upload.read("SKILL.md").split(b"---\n")[1])
            self.assertFalse(any(name.startswith("Askill/") for name in upload.namelist()))
            self.assertIn("scripts/resolve-workspace.py", upload.namelist())
            for name in full.namelist():
                if name.startswith("scripts/") or name == "references/mobile-access.md":
                    self.assertEqual(upload.read(name), full.read(name))

    def test_skill_only_update_preserves_workspace_pin_and_its_deployment_checks(self):
        checkout_manifest = self.full.with_name("git-workspace.json")
        checkout_manifest.write_bytes(b'{"format":1}')
        build_upload(self.full, self.upload, skill_version="1.0.16", checkout_manifest=checkout_manifest)
        with ZipFile(self.full) as full, ZipFile(self.upload) as upload:
            original = full.read("SKILL.md").decode()
            skill = upload.read("SKILL.md").decode()
            pin = json.loads(upload.read("references/workspace.json"))
            self.assertIn(f'version: "{pin["version"]}"', original)
            self.assertIn('version: "1.0.16"', skill)
            self.assertEqual(upload.read("references/git-workspace.json"), checkout_manifest.read_bytes())
            self.assertEqual(pin["git_manifest_sha256"], hashlib.sha256(checkout_manifest.read_bytes()).hexdigest())
            self.assertNotIn("references/source-manifest.json.gz", upload.namelist())
            self.assertEqual(original.split("使用启动器的实际页面地址")[1], skill.split("使用启动器的实际页面地址")[1])
            guide = upload.read("references/deployment.md").decode()
            for term in ("node -p process.features.typescript", "python.org", "PATH", "doctor.ps1", "VRA_DATA_ROOT"):
                self.assertIn(term, guide)
            self.assertIn("scripts/connect-workbuddy.mjs", guide)

    def test_legacy_companion_with_four_examples_yields_upload_with_three_in_both_languages(self):
        legacy = self.full.with_name("legacy.zip")
        with ZipFile(self.full) as original, ZipFile(legacy, "w") as old:
            for entry in original.infolist():
                content = original.read(entry)
                if entry.filename == "SKILL.md":
                    front, header, body = content.decode().split("---", 2)
                    fields = {key: json.loads(value) for key, value in
                              (line.split(":", 1) for line in header.strip().splitlines())}
                    for key in ("examples_zh", "examples_en"):
                        legacy_examples = [*fields[key][:3], "legacy fourth example"]
                        with self.assertRaisesRegex(ValueError, "at most 3"):
                            source_packager["render_skill"]({**fields, key: legacy_examples}, body)
                    for key in ("examples_zh", "examples_en"):
                        fields[key] = [*fields[key][:3], "legacy fourth example"]
                    lines = [f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in fields.items()]
                    content = (front + "---\n" + "\n".join(lines) + "\n---" + body).encode()
                old.writestr(entry, content)
        build_upload(legacy, self.upload, skill_version="1.0.16")
        with ZipFile(self.upload) as upload:
            header = upload.read("SKILL.md").decode().split("---", 2)[1]
            fields = {k: json.loads(v) for k, v in (line.split(":", 1) for line in header.strip().splitlines())}
            for key in ("examples_zh", "examples_en"):
                self.assertEqual(len(fields[key]), 3)
                self.assertNotIn("legacy fourth example", fields[key])

    def test_oversize_fails_before_writing_the_upload(self):
        with ZipFile(self.full, "a") as bundle:
            bundle.writestr("references/large.bin", os.urandom(3_000_000))
        with self.assertRaisesRegex(ValueError, "exceeds"):
            build_upload(self.full, self.upload)
        self.assertFalse(self.upload.exists())


if __name__ == "__main__":
    unittest.main()
