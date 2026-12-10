"""scripts/voice_tts.py 的离线测试：不联网、不需要模型（下载用 file:// 地址）。"""
from __future__ import annotations

import hashlib
import io
import json
import sys
import tarfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import voice_tts  # noqa: E402


def _tar(path: Path, files: dict[str, bytes]) -> None:
    with tarfile.open(path, "w:bz2") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))


def test_extract_only_named_files(tmp_path: Path) -> None:
    archive = tmp_path / "a.tar.bz2"
    _tar(archive, {"pkg/tokens.txt": b"t", "pkg/espeak-ng-data/x": b"x", "../evil/tokens2.txt": b"e", "pkg/lexicon-zh.txt": b"l"})
    out = tmp_path / "out"
    out.mkdir()
    found = voice_tts.extract(archive, ["tokens.txt", "lexicon-zh.txt"], out)
    assert sorted(p.name for p in out.iterdir()) == ["lexicon-zh.txt", "tokens.txt"]
    assert found["tokens.txt"].read_bytes() == b"t"
    with pytest.raises(RuntimeError, match="缺文件"):
        voice_tts.extract(archive, ["model.int8.onnx"], out)


def test_strip_wasm_loader_removes_bundled_model_package() -> None:
    js = 'var Module={};if(!Module["expectedDataFileDownloads"])Module["expectedDataFileDownloads"]=0;(()=>{async function loadPackage(m){}loadPackage({"files":[]})})();var rest=1;'
    out = voice_tts.strip_wasm_loader(js)
    assert out == "var Module={};var rest=1;"
    with pytest.raises(RuntimeError):
        voice_tts.strip_wasm_loader("var Module={};")


def test_download_checks_sha256_and_tries_next_source(tmp_path: Path) -> None:
    good = tmp_path / "good.bin"
    good.write_bytes(b"hello")
    sha = hashlib.sha256(b"hello").hexdigest()
    dest = tmp_path / "dest.bin"
    voice_tts.download(good.as_uri(), 5, sha, dest, "model", [])
    assert dest.read_bytes() == b"hello"
    with pytest.raises(RuntimeError, match="校验不符"):
        voice_tts.download(good.as_uri(), 5, "0" * 64, dest, "model", [])


def test_prepare_skips_download_when_manifest_matches(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    model = tmp_path / "model"
    model.mkdir()
    (model / "manifest.json").write_text(json.dumps({"model": voice_tts.MODEL_VERSION}), "utf-8")

    def no_download(*_a: object, **_k: object) -> None:
        raise AssertionError("不该再下载")

    monkeypatch.setattr(voice_tts, "download", no_download)
    voice_tts.prepare(tmp_path, False, [])
    assert '"stage": "ready"' in capsys.readouterr().out
