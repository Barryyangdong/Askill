"""Derive a size-limited WorkBuddy skill upload from a matching full delivery ZIP."""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import re
import runpy
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


UPLOAD_LIMIT = 3_000_000
SKILL_DIR = Path(__file__).resolve().parents[1] / "skills/askill"
START_SECTION = "## 启动并接入 AI"


def split_section(text: str, heading: str) -> tuple[str, str]:
    parts = text.split(f"\n{heading}\n")
    if len(parts) != 2:
        raise ValueError(f"Check the deployment instructions in the full bundle: {heading}")
    return parts[0], parts[1]


def build(bundle: Path, output: Path, *, skill_version: str | None = None,
          checkout_manifest: Path | None = None) -> dict:
    if output.suffix.lower() != ".zip" or output.exists():
        raise ValueError("Choose a new .zip for the upload")
    data = io.BytesIO()
    with bundle.open("rb") as stream, ZipFile(stream) as source:
        names = [name for name in source.namelist() if not name.startswith("Askill/")]
        for name in ("SKILL.md", "references/deployment.md", "references/mobile-access.md",
                     "scripts/connect-workbuddy.mjs", "scripts/remote.mjs", "scripts/verify-source.mjs"):
            source.getinfo(name)
        if len(set(names)) != len(names):
            raise ValueError("Duplicate skill resource")
        resources = {name: source.read(name) for name in names}
        skill = resources["SKILL.md"].decode("utf-8")
        _, header, body = skill.split("---\n", 2)
        fields = {key: json.loads(value) for key, value in
                  (line.split(":", 1) for line in header.strip().splitlines())}
        version = fields.get("version")
        if not isinstance(version, str) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
            raise ValueError("Missing WorkBuddy release version")
        upload_version = skill_version or version
        if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", upload_version):
            raise ValueError("Expected a three-part WorkBuddy skill version")
        fields["version"] = upload_version
        # The immutable 1.0.14 companion predates the portal's three-example limit.
        if version == "1.0.14":
            for key in ("examples_zh", "examples_en"):
                if isinstance(fields.get(key), list) and len(fields[key]) == 4:
                    fields[key] = fields[key][:3]
        render_skill = runpy.run_path(str(SKILL_DIR / "scripts/package-workbuddy.py"))["render_skill"]
        skill = render_skill(fields, body)
        manifest = source.read("Askill/source-manifest.json")
        source.getinfo("Askill/scripts/setup")
        stream.seek(0)
        pin = {"version": version, "archive": f"Askill-{version}.zip",
               "sha256": hashlib.file_digest(stream, "sha256").hexdigest(),
               "manifest_sha256": hashlib.sha256(manifest).hexdigest()}
        if checkout_manifest is not None:
            checkout = checkout_manifest.read_bytes()
            resources["references/git-workspace.json"] = checkout
            pin["git_manifest_sha256"] = hashlib.sha256(checkout).hexdigest()
            commit = json.loads(checkout).get("commit")
            if commit:
                # The skill can download exactly this commit when the user has no workspace yet.
                pin["commit"] = commit
        # Replace only the directions that assume the source is inside the uploaded ZIP.
        before, start, rest = skill.partition("检查 Skill 同目录的 `Askill/` 工作台。")
        _, resume, after = rest.partition("使用启动器的实际页面地址")
        if not start or not resume:
            raise ValueError("Check the workspace-selection instructions in the incoming SKILL.md")
        resources["SKILL.md"] = (before + "按部署说明核对本版工作台，完成必要的部署。"
                                 + resume + after).encode()
        original_guide = resources["references/deployment.md"]
        resources["references/full-package-deployment.md"] = original_guide
        _, startup = split_section(original_guide.decode("utf-8"), START_SECTION)
        workspace_guide = (SKILL_DIR / "references/upload-workspace.md").read_text(encoding="utf-8")
        resources["references/deployment.md"] = (
            workspace_guide.rstrip() + "\n\n" + START_SECTION + "\n" + startup
        ).encode()
        resources["references/workspace.json"] = (json.dumps(pin, indent=2) + "\n").encode()
        if checkout_manifest is None:
            compressed_manifest = io.BytesIO()
            with gzip.GzipFile(fileobj=compressed_manifest, mode="wb", compresslevel=6, mtime=0) as compressed:
                compressed.write(manifest)
            resources["references/source-manifest.json.gz"] = compressed_manifest.getvalue()
        resources["scripts/resolve-workspace.py"] = (SKILL_DIR / "scripts/resolve-workspace.py").read_text(
            encoding="utf-8").encode()
        with ZipFile(data, "w") as archive:
            for name, content in resources.items():
                entry = ZipInfo(name)
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, content, compress_type=ZIP_DEFLATED)
    size = data.tell()
    if size > UPLOAD_LIMIT:
        raise ValueError(f"WorkBuddy upload exceeds {UPLOAD_LIMIT} bytes: {size}")
    with ZipFile(data) as archive:
        if archive.testzip() is not None:
            raise ValueError("Invalid WorkBuddy upload")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("xb") as target:
        target.write(data.getbuffer())
    return {"upload": str(output), "bytes": size, "skill_version": upload_version,
            "workspace_version": version, "workspace_sha256": pin["sha256"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--skill-version", help="Upload revision when only the Skill has changed")
    parser.add_argument("--checkout-manifest", type=Path, help="Source manifest for the supported Git checkout")
    args = parser.parse_args()
    print(json.dumps(build(args.bundle, args.output, skill_version=args.skill_version,
                           checkout_manifest=args.checkout_manifest), ensure_ascii=False))
