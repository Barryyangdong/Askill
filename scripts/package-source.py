"""Create a local reviewable source bundle; never includes ignored user data or publishes."""
from __future__ import annotations
import argparse
import hashlib
import json
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

def write_source_files(repo: Path, archive: ZipFile, *, include_zip_assets: bool) -> dict:
    raw = subprocess.check_output(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], cwd=repo)
    paths = sorted(set(raw.decode('utf-8').split('\0')) - {''})
    index = subprocess.check_output(['git', 'ls-files', '--stage', '-z'], cwd=repo)
    executable = set()
    for item in index.decode('utf-8').split('\0'):
        if item:
            meta, name = item.split('\t', 1)
            if meta.split()[0] == '100755':
                executable.add(name)
    hashes = {}
    blocked = {'.git', '.local', '.venv', 'node_modules', '__pycache__', 'dist', '.aws', '.codex'}
    for name in paths:
        relative = Path(name)
        if relative.is_absolute() or '..' in relative.parts or blocked.intersection(relative.parts):
            continue
        if not include_zip_assets and relative.suffix.lower() == '.zip':
            continue
        if relative.name.startswith('.env') or relative.suffix.lower() in {'.pem', '.key', '.pfx', '.log', '.pyc'}:
            continue
        file = repo / relative
        if not file.exists():
            continue
        if file.is_symlink() or not file.resolve().is_relative_to(repo):
            raise ValueError(f'External link not bundled: {name}')
        if file.is_file():
            content = file.read_bytes()
            entry = ZipInfo('Askill/' + name)
            entry.create_system = 3
            entry.external_attr = (0o100755 if name in executable else 0o100644) << 16
            archive.writestr(entry, content, compress_type=ZIP_DEFLATED)
            hashes[name] = hashlib.sha256(content).hexdigest()
    manifest = {'format': 1, 'product': 'Askill', 'release': False, 'files': hashes}
    manifest_entry = ZipInfo('Askill/source-manifest.json')
    manifest_entry.create_system = 3
    manifest_entry.external_attr = 0o100644 << 16
    archive.writestr(manifest_entry, json.dumps(manifest, ensure_ascii=False, indent=2), compress_type=ZIP_DEFLATED)
    return hashes


def build(repo: Path, output: Path, *, include_zip_assets: bool = True) -> dict:
    repo, output = repo.resolve(), output.resolve()
    if output.is_relative_to(repo) or output.suffix.lower() != '.zip' or output.exists():
        raise ValueError('Choose a new ZIP outside the repository')
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, 'x', ZIP_DEFLATED) as archive:
        hashes = write_source_files(repo, archive, include_zip_assets=include_zip_assets)
    with ZipFile(output) as archive:
        for name, expected in hashes.items():
            if hashlib.sha256(archive.read('Askill/' + name)).hexdigest() != expected:
                raise ValueError(f'Hash mismatch: {name}')
    with output.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    return {'output': str(output), 'files': len(hashes), 'sha256': digest, 'published': False}

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(build(Path(__file__).resolve().parents[1], args.output), ensure_ascii=False))
