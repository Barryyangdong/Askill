"""Hash a clean materialization of the public Git index for the WorkBuddy upload."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile


def build(repo: Path, output: Path) -> int:
    repo = repo.resolve()
    if output.resolve().is_relative_to(repo):
        raise ValueError("Write the manifest outside the project being hashed")
    with tempfile.TemporaryDirectory() as folder:
        checkout = Path(folder)
        subprocess.run(["git", "checkout-index", "--all", "--prefix", checkout.as_posix() + "/"],
                       cwd=repo, check=True)
        tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=repo).decode().split("\0")
        files = {}
        for name in sorted(filter(None, tracked)):
            if name in {"assets/askill/Askill-WorkBuddy-Skill.zip", "assets/askill/Askill-WorkBuddy.zip"}:
                continue
            if name.startswith(("desktop/public/mentor-archives/", "desktop/public/mentor-dialogues/",
                                "knowledge/mentors/evidence/", ".local/")):
                raise ValueError(f"Local-only material found in the public Git index: {name}")
            source = checkout / name
            if source.is_symlink() or not source.is_file():
                raise ValueError(f"Expected a regular Git file: {name}")
            with source.open("rb") as stream:
                files[name] = hashlib.file_digest(stream, "sha256").hexdigest()
        if not {"desktop/package.json", "orchestrator/package.json", "scripts/start"} <= files.keys():
            raise ValueError("Incomplete public workspace")
        manifest = {"format": 1, "product": "Askill", "files": files}
        # The skill clones exactly this commit, so the index must be the committed tree.
        staged = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=repo).returncode
        if staged:
            raise ValueError("Commit the staged changes first: the manifest pins the current commit")
        manifest["commit"] = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
        output.write_text(json.dumps(manifest,
                                     ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        return len(files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(f"Public workspace files: {build(args.repo, args.output)}")
