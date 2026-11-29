"""Check the mobile entry point in a clean WorkBuddy import, independent of the build list."""
from pathlib import Path
import os
import json
import re
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


class WorkBuddyPackageTest(unittest.TestCase):
    def test_import_includes_runnable_mobile_workflow(self):
        scripts = Path(__file__).resolve().parent
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            output = folder / "skill.zip"
            subprocess.run(
                [sys.executable, str(scripts / "package-workbuddy.py"), "--output", str(output)],
                check=True, capture_output=True,
            )
            download = scripts.parents[2] / "assets/askill/Askill-WorkBuddy-Skill.zip"
            with ZipFile(output) as archive, ZipFile(download) as published:
                self.assertLess(download.stat().st_size, 3_000_000)
                self.assertTrue(set(archive.namelist()).issubset(published.namelist()))
                for name in [n for n in archive.namelist() if n.startswith("scripts/")] + ["references/mobile-access.md"]:
                    self.assertEqual(archive.read(name), published.read(name), name)
                header = published.read("SKILL.md").decode("utf-8").split("---", 2)[1]
                metadata = dict(line.split(":", 1) for line in header.strip().splitlines())
                for key in ("examples_zh", "examples_en"):
                    examples = json.loads(metadata[key])
                    self.assertIsInstance(examples, list)
                    self.assertLessEqual(len(examples), 3)
                published.extractall(folder / "installed")
            installed = folder / "installed"
            targets = re.findall(r"\]\((references/[^)]+)\)", (installed / "SKILL.md").read_text("utf-8"))
            self.assertIn("references/mobile-access.md", targets)
            for target in targets:
                self.assertTrue((installed / target).is_file(), target)
            guide = (installed / "references/mobile-access.md").read_text("utf-8")
            self.assertIn("scripts/remote.mjs", guide)
            # Resolve the modules using only the files available after import.
            subprocess.run(
                ["node", "--input-type=module", "-e",
                 "await import('./scripts/remote.mjs'); await import('./scripts/remote-gateway.mjs');"],
                cwd=installed, check=True, timeout=15,
            )
            status = subprocess.run(
                ["node", "scripts/remote.mjs", "--status", "--repo", str(folder)],
                cwd=installed, capture_output=True, check=True, timeout=15,
            )
            self.assertEqual(json.loads(status.stdout)["state"], "stopped")

    @unittest.skipUnless(os.environ.get("ASKILL_WORKBUDDY_PACKAGE"), "Provide the optional full workspace bundle")
    def test_full_bundle_verifies_all_workspace_sources(self):
        with tempfile.TemporaryDirectory() as temp, ZipFile(os.environ["ASKILL_WORKBUDDY_PACKAGE"]) as published:
            installed = Path(temp)
            self.assertIn("Askill/source-manifest.json", published.namelist())
            self.assertFalse(any(name.lower().endswith(".zip") for name in published.namelist()))
            self.assertTrue(published.getinfo("Askill/scripts/setup").external_attr >> 16 & 0o111)
            published.extractall(installed)
            verified = subprocess.run(["node", "scripts/verify-source.mjs", "--repo", str(installed / "Askill")],
                                      cwd=installed, capture_output=True, text=True, check=True)
            self.assertTrue(json.loads(verified.stdout)["verified"])


if __name__ == "__main__":
    unittest.main()
