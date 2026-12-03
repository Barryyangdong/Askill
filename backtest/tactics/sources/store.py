"""旁路数据的落盘位置、读写与跨进程锁。"""
from __future__ import annotations

import gzip
import json
import os
import sys
import time
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterator, Optional

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPTS = REPO_ROOT / ".agents" / "skills" / "data-access" / "scripts"


class Busy(RuntimeError):
    """同一类回补已经有一个进程在跑。"""


def local_root() -> Path:
    env = os.environ.get("VRA_DATA_ROOT")
    return Path(env).resolve() if env else REPO_ROOT / ".local"


def side_dir(root: Optional[Path] = None) -> Path:
    return (root or local_root()) / "tactics" / "side"


def day_file(kind: str, day: str, root: Optional[Path] = None) -> Path:
    return side_dir(root) / kind / day[:4] / f"{day}.json.gz"


def list_days(kind: str, root: Optional[Path] = None) -> list[str]:
    base = side_dir(root) / kind
    if not base.is_dir():
        return []
    return sorted(p.name[:10] for p in base.glob("[0-9][0-9][0-9][0-9]/*.json.gz"))


def read_json(path: Path) -> Any:
    try:
        if path.suffix == ".gz":
            with gzip.open(path, "rt", encoding="utf-8") as fh:
                return json.load(fh)
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, EOFError):
        return None


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    if path.suffix == ".gz":
        with gzip.open(tmp, "wt", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
    else:
        tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def read_day(kind: str, day: str, root: Optional[Path] = None) -> Optional[dict]:
    data = read_json(day_file(kind, day, root))
    return data if isinstance(data, dict) else None


@lru_cache(maxsize=8)
def _cached(path: str, mtime: float) -> Any:
    return read_json(Path(path))


def read_cached(path: Path) -> Any:
    """按文件修改时间缓存的读取（股本表、题材成分这类一份管很多天的大文件）。"""
    try:
        return _cached(str(path), path.stat().st_mtime)
    except OSError:
        return None


@contextmanager
def locked(kind: str, root: Optional[Path] = None) -> Iterator[None]:
    """每一类回补一把跨进程锁（非阻塞）。拿不到抛 Busy。"""
    base = side_dir(root)
    base.mkdir(parents=True, exist_ok=True)
    fh = open(base / f".{kind}.lock", "a+", encoding="utf-8")
    try:
        try:
            if sys.platform == "win32":
                import msvcrt
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise Busy(f"另一个进程正在回补「{kind}」，等它结束再跑") from exc
        yield
    finally:
        fh.close()


def progress(kind: str, root: Optional[Path] = None, **info: Any) -> None:
    info["at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    try:
        write_json(side_dir(root) / f"{kind}.progress.json", info)
    except OSError:
        pass


def use_scripts() -> None:
    """让仓库取数层（sources.*）可以被只读地 import。"""
    if str(SCRIPTS) not in sys.path:
        sys.path.insert(0, str(SCRIPTS))
