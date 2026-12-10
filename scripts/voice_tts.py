"""
开源中文音色（Kokoro-82M v1.1-zh，经 sherpa-onnx 运行）：下载模型、在本机合成。由 orchestrator/src/voice_tts.ts 调用。

两个子命令：
- prepare <目录> [--wasm] [--mirror 前缀 ...]：下载固定版本的模型包，校验 sha256，只解出中文要用的几个文件；--wasm 时再下载 sherpa-onnx 官方的浏览器运行库（WASM），
  去掉它自带的示例模型包，留给浏览器里合成用。音色表（voices.bin）整份留着：sherpa-onnx 按模型里登记的 103 个音色校验它的大小。进度按行打成 JSON 写到标准输出。
- serve <目录>：常驻，标准输入每行一个 JSON 请求 {"id","text","sid","speed","out"}，合成成 WAV 写到 out，
  标准输出回一行 {"id","ok"[,"error"]}。

模型来源与许可证：
- Kokoro-82M v1.1-zh（hexgrad，Apache-2.0）https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh
  sherpa-onnx 转换版 kokoro-int8-multi-lang-v1_1 https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models
- sherpa-onnx（k2-fsa，Apache-2.0）https://github.com/k2-fsa/sherpa-onnx
模型文件下载到 .local/，不进仓库。
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import tarfile
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any

MODEL_VERSION = "kokoro-int8-multi-lang-v1_1"
MODEL_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_1.tar.bz2"
MODEL_SHA256 = "259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c"
MODEL_SIZE = 147052523
# 中文合成要这些（英文词典留着念名字里的字母，如 ST、TCL；espeak 数据不要）
MODEL_FILES = ["model.int8.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-zh.txt", "date-zh.fst", "phone-zh.fst", "number-zh.fst", "LICENSE"]
LEXICONS = ["lexicon-us-en.txt", "lexicon-zh.txt"]

WASM_VERSION = "2.0.4"
WASM_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-wasm-simd-2.0.4-matcha-icefall-zh-en.tar.bz2"
WASM_SHA256 = "115a58fe6038a97f8d0c6200ce345c9577a574514bd8b6f173acf5f40d595c5b"
WASM_SIZE = 126603036
WASM_FILES = ["sherpa-onnx-wasm-main-tts.js", "sherpa-onnx-wasm-main-tts.wasm", "sherpa-onnx-tts.js"]



def emit(**kw: Any) -> None:
    sys.stdout.write(json.dumps(kw, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def download(url: str, size: int, sha256: str, dest: Path, stage: str, mirrors: list[str]) -> None:
    """按「官方地址 → 镜像」的顺序下载，sha256 对得上才算数（镜像只管搬运，内容以校验为准）"""
    errors: list[str] = []
    for prefix in [""] + mirrors:
        src = prefix + url
        h = hashlib.sha256()
        done = 0
        try:
            req = urllib.request.Request(src, headers={"User-Agent": "Askill-voice-tts"})
            with urllib.request.urlopen(req, timeout=30) as res, open(dest, "wb") as f:
                last = 0.0
                while True:
                    chunk = res.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
                    h.update(chunk)
                    done += len(chunk)
                    now = time.monotonic()
                    if now - last > 0.5:
                        last = now
                        emit(stage=stage, done=done, total=size)
            if h.hexdigest() != sha256:
                raise ValueError(f"校验不符（下载了 {done} 字节）")
            emit(stage=stage, done=size, total=size)
            return
        except Exception as e:  # noqa: BLE001 —— 换下一个来源
            errors.append(f"{src.split('/')[2]}：{e}")
    raise RuntimeError("下载失败：" + "；".join(errors))


def extract(archive: Path, names: list[str], out: Path) -> dict[str, Path]:
    """只解出要的文件（按文件名匹配，不认目录、链接，路径一律落在 out 里）"""
    found: dict[str, Path] = {}
    with tarfile.open(archive, "r:bz2") as tar:
        for m in tar:
            base = os.path.basename(m.name)
            if base in names and m.isfile() and base not in found:
                src = tar.extractfile(m)
                if src is None:
                    continue
                dest = out / base
                with src, open(dest, "wb") as f:
                    shutil.copyfileobj(src, f)
                found[base] = dest
    missing = [n for n in names if n not in found]
    if missing:
        raise RuntimeError("包里缺文件：" + "、".join(missing))
    return found


def strip_wasm_loader(js: str) -> str:
    """官方浏览器包把示例模型打进了 .data，启动时会去取：去掉这段加载器，模型由我们自己写进虚拟文件系统"""
    a = js.find('if(!Module["expectedDataFileDownloads"])')
    load = js.find("loadPackage({", a)
    b = js.find("})();", load)
    if a < 0 or load < 0 or b < 0:
        raise RuntimeError("浏览器运行库的格式和预期不符")
    return js[:a] + js[b + 5:]


def prepare(root: Path, wasm: bool, mirrors: list[str]) -> None:
    root.mkdir(parents=True, exist_ok=True)
    model_dir = root / "model"
    manifest_path = model_dir / "manifest.json"
    manifest: dict[str, Any] = {}
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text("utf-8"))
        except ValueError:
            manifest = {}
    with tempfile.TemporaryDirectory(dir=root) as tmp_s:
        tmp = Path(tmp_s)
        if manifest.get("model") != MODEL_VERSION:
            archive = tmp / "model.tar.bz2"
            download(MODEL_URL, MODEL_SIZE, MODEL_SHA256, archive, "model", mirrors)
            emit(stage="extract")
            stage = tmp / "model"
            stage.mkdir()
            extract(archive, MODEL_FILES, stage)
            archive.unlink()
            if model_dir.exists():
                shutil.rmtree(model_dir)
            stage.rename(model_dir)
            manifest = {"model": MODEL_VERSION}
            manifest_path.write_text(json.dumps(manifest), "utf-8")
        if wasm and manifest.get("wasm") != WASM_VERSION:
            archive = tmp / "wasm.tar.bz2"
            download(WASM_URL, WASM_SIZE, WASM_SHA256, archive, "wasm", mirrors)
            emit(stage="extract")
            stage = tmp / "wasm"
            stage.mkdir()
            files = extract(archive, WASM_FILES, stage)
            main = files["sherpa-onnx-wasm-main-tts.js"]
            main.write_text(strip_wasm_loader(main.read_text("utf-8")), "utf-8")
            wasm_dir = root / "wasm"
            if wasm_dir.exists():
                shutil.rmtree(wasm_dir)
            stage.rename(wasm_dir)
            manifest["wasm"] = WASM_VERSION
            manifest_path.write_text(json.dumps(manifest), "utf-8")
    emit(stage="ready")


def serve(root: Path) -> None:
    import numpy as np
    import sherpa_onnx  # type: ignore[import-not-found]
    import wave

    m = root / "model"
    threads = max(1, min(4, (os.cpu_count() or 2) // 2))
    kokoro = sherpa_onnx.OfflineTtsKokoroModelConfig(
        model=str(m / "model.int8.onnx"), voices=str(m / "voices.bin"), tokens=str(m / "tokens.txt"),
        lexicon=",".join(str(m / f) for f in LEXICONS))
    cfg = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(kokoro=kokoro, num_threads=threads),
        rule_fsts=",".join(str(m / f) for f in ("date-zh.fst", "phone-zh.fst", "number-zh.fst")), max_num_sentences=1)
    tts = sherpa_onnx.OfflineTts(cfg)
    emit(ready=True, speakers=tts.num_speakers)
    for line in sys.stdin:
        req: dict[str, Any] = {}
        try:
            req = json.loads(line)
            text = str(req["text"])[:200]
            sid = int(req["sid"])
            if sid < 0 or sid >= tts.num_speakers:
                raise ValueError("没有这个音色")
            audio = tts.generate(text, sid=sid, speed=float(req.get("speed", 1.0)))
            pcm = (np.clip(np.asarray(audio.samples), -1, 1) * 32767).astype("<i2").tobytes()
            out = Path(str(req["out"]))
            part = out.with_suffix(".part")
            with wave.open(str(part), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(audio.sample_rate)
                w.writeframes(pcm)
            part.replace(out)
            emit(id=req.get("id"), ok=True)
        except Exception as e:  # noqa: BLE001 —— 一条失败不影响下一条
            emit(id=req.get("id"), ok=False, error=str(e)[:200])


def main(argv: list[str]) -> int:
    if not argv or argv[0] not in ("prepare", "serve", "check") or (argv[0] != "check" and len(argv) < 2):
        sys.stderr.write("用法：voice_tts.py prepare <目录> [--wasm] [--mirror 前缀 ...] | serve <目录> | check\n")
        return 2
    if argv[0] == "check":
        try:
            import sherpa_onnx  # type: ignore[import-not-found]  # noqa: F401
        except Exception as e:  # noqa: BLE001
            emit(native=False, error=str(e)[:200])
            return 0
        emit(native=True)
        return 0
    root = Path(argv[1])
    if argv[0] == "serve":
        serve(root)
        return 0
    mirrors = [argv[i + 1] for i, a in enumerate(argv) if a == "--mirror" and i + 1 < len(argv)]
    try:
        prepare(root, "--wasm" in argv, mirrors)
    except Exception as e:  # noqa: BLE001
        emit(stage="failed", error=str(e)[:300])
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
