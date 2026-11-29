"""Build an importable local WorkBuddy skill with its matching source workspace."""
import argparse
import json
import runpy
import shutil
import tempfile
from pathlib import Path
from zipfile import ZipFile


def build(repo: Path, output: Path) -> dict:
    repo, output = repo.resolve(), output.resolve()
    if output.is_relative_to(repo) or output.suffix.lower() != ".zip" or output.exists():
        raise ValueError("Choose a new ZIP outside the repository")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as scratch:
        staging = Path(scratch)
        skill = staging / "skill.zip"
        combined = staging / "combined.zip"
        runpy.run_path(str(repo / "skills/askill/scripts/package-workbuddy.py"))["build"](skill)
        with ZipFile(combined, "x") as target:
            with ZipFile(skill) as archive:
                for entry in archive.infolist():
                    content = archive.read(entry)
                    target.writestr(entry, content)
            runpy.run_path(str(repo / "scripts/package-source.py"))["write_source_files"](
                repo, target, include_zip_assets=False)
        with ZipFile(combined) as archive:
            if archive.testzip() is not None or len(archive.namelist()) != len(set(archive.namelist())):
                raise ValueError("Combined archive is corrupt or contains duplicate paths")
            for name in ("SKILL.md", "scripts/verify-source.mjs", "Askill/source-manifest.json"):
                archive.getinfo(name)
            if not archive.getinfo("Askill/scripts/setup").external_attr >> 16 & 0o111:
                raise ValueError("Setup script lost its executable mode")
        # Create exclusively even when another build started with the same destination.
        with output.open("xb") as destination:
            try:
                with combined.open("rb") as source_stream:
                    shutil.copyfileobj(source_stream, destination)
            except BaseException:
                destination.close()
                output.unlink()
                raise
    return {"output": str(output), "workspace": "Askill/", "published": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(build(Path(__file__).resolve().parents[1], args.output), ensure_ascii=False))
