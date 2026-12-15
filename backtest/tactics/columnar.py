"""列式面板：把每天一份的 `<日期>.json.gz` 转成「交易日 × 股票」的数组，引擎内存映射着读。

战法引擎（engine.py）只读这一种形式：磁盘上的面板经 `ready()` / `stream()`，内存里的面板日（测试、小段数据）经 `as_light()`。

磁盘上（`<数据根>/tactics/panel-columnar/`）：

    CURRENT                 现在用哪一版（一行版本号；原子替换）
    <版本号>/meta.json       交易日、代码、列、字典、每天面板文件的指纹（大小 + 修改时间）
    <版本号>/side.json       每天行以外的东西，原样（大盘读数、指数、龙头名单、分红明细、题材表的表头……）
    <版本号>/present.npy     这天有没有这只股票
    <版本号>/col_<列>.npy    一列一个文件：float64 / int32 / int64，可空的用 NaN 或哨兵；布尔 int8；字符串和列表做字典编码
    <版本号>/themes.bin      题材表的行，一天一段
    minute.idx / minute.bin 分钟线：每天每只股票一段压缩的 JSON，只追加；用到哪只解哪只
    .lock                   生成时的跨进程锁

约定：
- 一版生成好以后不再改；换新版只换 CURRENT。读的一方先读 CURRENT 再开那一版的文件，不会读到新旧混在一起的数组。
- 取出来的值和面板 JSON 解析出的 Python 值逐个相等（类型也相同）：引擎里逐只判定的代码读到的和读原文件一样。
- 一列的值不是它该有的规整类型（或是不认识的新列）时，这一列按「任意 JSON 值」的字典编码存：照样逐只取得到，
  只是引擎不在数组上用它。价格、成交量、涨停标记这几列（`CORE`）引擎离不开，不规整就是面板坏了，报 `Unsupported`。
- 新鲜度按文件指纹判：回测用到的每个交易日，面板文件（和分钟线文件）的大小、修改时间要和生成时一样，
  不一样就当场重新生成；别的进程正在生成时等它（`ready`）。

    python -m backtest.tactics.columnar sync      # 生成 / 补到最新
    python -m backtest.tactics.columnar status
"""
from __future__ import annotations

import json
import marshal
import os
import shutil
import sys
import time
import zlib
from contextlib import contextmanager
from pathlib import Path
from typing import IO, Any, Callable, Iterable, Iterator, Mapping, Optional

import numpy as np

from backtest.tactics import panel
from backtest.tactics.sources import minute as minute_src
from backtest.tactics.sources import store as side_store
from backtest.tactics.sources import themes as themes_src

FLOAT = ("pc", "o", "h", "l", "c", "amt")
FLOAT_NULL = ("up", "dn", "xr", "fs", "ts", "seal_fund", "turnover", "float_cap", "auc")
INT64 = ("vol",)
INT = ("streak", "seen", "ld", "zt250", "touch250", "n250")
INT_NULL = ("lb", "first_seal", "broken_times", "mfs", "mot")
BOOL = ("halt", "st", "nolimit", "zt", "touch", "zb", "yz", "dt", "touch_dt", "ld_approx", "lhb")
DICT = ("name", "mkt", "board", "tags", "seat", "hot")
TEXT = ("name", "mkt", "board")
# 引擎在数组上直接用、不能退成逐只取的列：必须有，而且必须是规整的类型
CORE = ("pc", "o", "c", "vol", "amt", "halt", "zt", "xr", "tags", "board", "fs", "float_cap")
NULL_INT = -(2 ** 31)
INT32_MAX = 2 ** 31 - 1
FLOAT_EXACT = 2.0 ** 53                 # 绝对值不超过它的整数存成浮点不丢精度
NOT_SIDE = ("cols", "rows", "themes", "membership", "minute")    # 面板日里除了这些，其余的键原样带给引擎（大盘读数、指数、分红明细……）
VERSION = 4
MINUTE_VERSION = 1
KEEP_OLD_SECONDS = 600


WAIT_SECONDS = 240


class Unsupported(panel.PanelError):
    """这份面板没法转成列式：面板文件本身不对（缺关键列、关键列的值不规整、同一天有重复代码）。"""


class Changing(Exception):
    """读到的面板不稳：正在被重算（派生链不连贯、文件在读的时候变了），或者别的进程生成列式文件很久还没好。
    调用方稍后重来。"""


class NotTyped(KeyError):
    """这一列在这份面板里不是规整的数值列，没有数组可用。"""


class _Arrays(dict):
    def __missing__(self, key: str) -> Any:
        raise NotTyped(key)


class _Degrade(Exception):
    def __init__(self, col: str):
        super().__init__(col)
        self.col = col


def store_dir(root: Optional[Path] = None) -> Path:
    override = os.environ.get("VRA_TACTICS_COLUMNAR_DIR")
    if override and root is None:
        return Path(override)
    return panel.panel_dir(root).parent / "panel-columnar"


def fingerprint(path: Path) -> Optional[list[int]]:
    try:
        st = os.stat(path)
    except OSError:
        return None
    return [st.st_size, st.st_mtime_ns]


def _kind(col: str) -> str:
    for kind, names in (("f", FLOAT), ("fn", FLOAT_NULL), ("i8", INT64), ("i", INT), ("in", INT_NULL), ("b", BOOL), ("d", DICT)):
        if col in names:
            return kind
    return "j"                                    # 不认识的列：任意 JSON 值，字典编码


def _check_cols(cols: Any) -> list[str]:
    if not isinstance(cols, list) or not cols or cols[0] != "code" or len(set(cols)) != len(cols) \
            or any(type(c) is not str for c in cols):
        raise Unsupported("面板的列不是以 code 开头的一组不重复的列")
    missing = [c for c in CORE if c not in cols]
    if missing:
        raise Unsupported("面板缺列：" + "、".join(missing))
    return cols


class _Builder:
    """把一天一天的面板填进数组。数组由 alloc 分配（磁盘上是映射文件，内存里是普通数组）。"""

    def __init__(self, days: list[str], codes: list[str], cols: list[str], alloc: Callable[[str, Any, Any], np.ndarray],
                 generic: Iterable[str] = ()):
        self.days, self.codes, self.cols = days, codes, _check_cols(cols)
        self.at = {c: i for i, c in enumerate(codes)}
        self.present = alloc("present", np.bool_, False)
        self.arrays: dict[str, np.ndarray] = {}
        self.dicts: dict[str, dict[str, int]] = {}
        self.kinds = {col: "j" if col in generic else _kind(col) for col in cols[1:]}
        self.base = 0                                       # 数组的第 0 行对应第几天（分块写盘时往后挪）
        for col in cols[1:]:
            kind = self.kinds[col]
            if kind in ("f", "fn"):
                self.arrays[col] = alloc(f"col_{col}", np.float64, np.nan)
            elif kind == "i8":
                self.arrays[col] = alloc(f"col_{col}", np.int64, 0)
            elif kind == "i":
                self.arrays[col] = alloc(f"col_{col}", np.int32, 0)
            elif kind == "in":
                self.arrays[col] = alloc(f"col_{col}", np.int32, NULL_INT)
            elif kind == "b":
                self.arrays[col] = alloc(f"col_{col}", np.int8, 0)
            else:
                self.arrays[col] = alloc(f"col_{col}", np.int32, -1)
                self.dicts[col] = {}
        self.side: list[dict] = []

    def add(self, d: int, day: dict) -> None:
        date_s = self.days[d]
        if day.get("date") != date_s:
            raise Unsupported(f"{date_s} 的面板文件里写的日期不是这一天")
        if day.get("cols") != self.cols:
            raise Unsupported(f"{date_s} 的列和别的日子不一样")
        rows = day.get("rows")
        width = len(self.cols)
        if not isinstance(rows, list) or any(type(r) is not list or len(r) != width or type(r[0]) is not str for r in rows):
            raise Unsupported(f"{date_s} 有的行格式不对")
        js = np.fromiter((self.at[r[0]] for r in rows), dtype=np.int64, count=len(rows))
        if len(rows) > 1 and not (js[1:] > js[:-1]).all():
            rows = sorted(rows, key=lambda r: r[0])          # 面板一向按代码排序；没排的按代码排（引擎里各处的先后都以代码为准）
            js = np.sort(js)
            if not (js[1:] > js[:-1]).all():
                raise Unsupported(f"{date_s} 有重复的代码")
        d -= self.base
        self.present[d, js] = True
        for k, col in enumerate(self.cols):
            if k == 0:
                continue
            kind = self.kinds[col]
            values = [r[k] for r in rows]
            arr = self.arrays[col]
            try:
                self._fill(arr, d, js, kind, col, values, date_s)
            except Unsupported:
                if col in CORE:
                    raise
                raise _Degrade(col) from None
        themes = day.get("themes")
        item = {k: v for k, v in day.items() if k not in NOT_SIDE and not k.startswith("_")}
        item["themes_meta"] = None if not themes else {k: v for k, v in themes.items() if k != "rows"}
        self.side.append(item)

    def _fill(self, arr: np.ndarray, d: int, js: np.ndarray, kind: str, col: str, values: list, date_s: str) -> None:
        if kind == "f":
            # 整数当成等值的浮点存（面板写出来的都是浮点；手工拼的小段数据里会有整数）
            if any(type(v) not in (float, int) or v != v or abs(v) > FLOAT_EXACT for v in values):
                raise Unsupported(f"{date_s} {col} 不是纯数值列")
            arr[d, js] = values
        elif kind == "fn":
            if any(v is not None and (type(v) not in (float, int) or v != v or abs(v) > FLOAT_EXACT) for v in values):
                raise Unsupported(f"{date_s} {col} 里有不是数值的值")
            arr[d, js] = [np.nan if v is None else v for v in values]
        elif kind in ("i8", "i"):
            top = INT32_MAX if kind == "i" else 2 ** 62
            if any(type(v) is not int or not -top <= v <= top for v in values):
                raise Unsupported(f"{date_s} {col} 不是纯整数列")
            arr[d, js] = values
        elif kind == "in":
            if any(v is not None and (type(v) is not int or not -INT32_MAX <= v <= INT32_MAX) for v in values):
                raise Unsupported(f"{date_s} {col} 里有不是整数的值")
            arr[d, js] = [NULL_INT if v is None else v for v in values]
        elif kind == "b":
            if any(type(v) is not bool for v in values):
                raise Unsupported(f"{date_s} {col} 不是纯布尔列")
            arr[d, js] = values
        else:
            table = self.dicts[col]
            idx = []
            for v in values:
                if v is None:
                    idx.append(-1)
                    continue
                if kind == "j":
                    pass
                elif col in TEXT:
                    if type(v) is not str:
                        raise Unsupported(f"{date_s} {col} 里有不是文字的值")
                elif type(v) is not list or any(type(x) is not str for x in v):
                    raise Unsupported(f"{date_s} {col} 里有不是文字列表的值")
                try:
                    key = json.dumps(v, ensure_ascii=False, allow_nan=False)
                except (TypeError, ValueError) as exc:
                    raise Unsupported(f"{date_s} {col} 里有存不了的值") from exc
                at = table.get(key)
                if at is None:
                    at = table[key] = len(table)
                idx.append(at)
            arr[d, js] = idx

    def dict_values(self) -> dict[str, list[str]]:
        return {col: list(table) for col, table in self.dicts.items()}


# ── 生成（磁盘） ──

@contextmanager
def _building(base: Path) -> Iterator[bool]:
    """生成用的跨进程锁（非阻塞）。拿不到 = 别的进程正在生成。"""
    base.mkdir(parents=True, exist_ok=True)
    fh = open(base / ".lock", "a+", encoding="utf-8")
    got = panel._try_lock(fh)
    try:
        yield got
    finally:
        if got:
            panel._unlock(fh)
        fh.close()


def _current(base: Path) -> Optional[str]:
    try:
        name = (base / "CURRENT").read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return name if name and "/" not in name and "\\" not in name and not name.startswith(".") else None


def _sweep(base: Path, keep: str) -> None:
    """清掉不再用的旧版和没生成完的半成品。被换下之后留 KEEP_OLD_SECONDS 再删：可能还有回测进程正开着旧版的文件。"""
    now = time.time()
    try:
        entries = list(base.iterdir())
    except OSError:
        return
    for p in entries:
        if not p.is_dir() or p.name == keep:
            continue
        try:
            if now - p.stat().st_mtime > KEEP_OLD_SECONDS:
                shutil.rmtree(p, ignore_errors=True)
        except OSError:
            pass


BLOCK_DAYS = 16


class _Files:
    """一列一个 .npy，按天顺序分块追加：进程里只留 BLOCK_DAYS 天的数组。"""

    def __init__(self, folder: Path, days: int, codes: int):
        self.folder, self.days, self.codes = folder, days, codes
        self.items: list[tuple[IO[bytes], np.ndarray, Any]] = []

    def alloc(self, file: str, dtype: Any, fill: Any) -> np.ndarray:
        fh = open(self.folder / f"{file}.npy", "wb")
        np.lib.format.write_array_header_1_0(fh, {"descr": np.lib.format.dtype_to_descr(np.dtype(dtype)), "fortran_order": False,
                                                  "shape": (self.days, self.codes)})
        arr = np.full((min(BLOCK_DAYS, self.days), self.codes), fill, dtype=dtype)
        self.items.append((fh, arr, fill))
        return arr

    def flush(self, rows: int) -> None:
        for fh, arr, fill in self.items:
            fh.write(arr[:rows].tobytes())
            arr[:] = fill

    def close(self) -> None:
        for fh, _arr, _fill in self.items:
            fh.close()
        self.items = []


def _fill_days(builder: _Builder, files: _Files, days: list[str], prints: list[list[int]], root: Optional[Path], tmp: Path) -> list[list[int]]:
    theme_at: list[list[int]] = []
    size = 0
    with open(tmp / "themes.bin", "wb") as themes_out:
        for d, day in enumerate(days):
            path = panel.day_path(day, root)
            try:
                data = panel.read_day(day, root)
            except (OSError, ValueError, EOFError) as exc:
                raise Unsupported(f"{day} 的面板读不出来") from exc
            if fingerprint(path) != prints[d]:
                raise Changing(f"{day} 的面板正在被改写")
            builder.add(d, data)
            rows = (data.get("themes") or {}).get("rows")
            if rows:
                raw = marshal.dumps(rows)
                theme_at.append([size, len(raw)])
                themes_out.write(raw)
                size += len(raw)
            else:
                theme_at.append([0, 0])
            del data
            if d + 1 - builder.base == BLOCK_DAYS or d + 1 == len(days):
                files.flush(d + 1 - builder.base)
                builder.base = d + 1
    return theme_at


def build_panel(root: Optional[Path] = None) -> dict:
    """把已经算好派生列的连续日期段全部转成一版新的列式文件。调用方要先拿到生成锁。
    读两遍：第一遍收集代码和列，第二遍填数组，分块追加写盘（进程里只留十几天的数组）。"""
    started = time.time()
    base = store_dir(root)
    days = panel.ready_days(root)
    if not days:
        raise Unsupported("还没有算好的面板")
    prints: list[list[int]] = []
    seen: set[str] = set()
    cols: Optional[list[str]] = None
    for day in days:
        path = panel.day_path(day, root)
        fp = fingerprint(path)
        try:
            data = panel.read_day(day, root)
        except (OSError, ValueError, EOFError) as exc:
            raise Unsupported(f"{day} 的面板读不出来") from exc
        if fp is None or fingerprint(path) != fp:
            raise Changing(f"{day} 的面板正在被改写")
        if not data.get("derived"):
            raise Changing(f"{day} 的派生列还没算")
        if cols is None:
            cols = _check_cols(data.get("cols"))
        prints.append(fp)
        rows = data.get("rows")
        if not isinstance(rows, list) or any(type(r) is not list or not r or type(r[0]) is not str for r in rows):
            raise Unsupported(f"{day} 有的行格式不对")
        seen.update(r[0] for r in rows)
        del data, rows
    assert cols is not None
    codes = sorted(seen)
    name = f"{int(time.time() * 1000):x}-{os.getpid()}"
    tmp = base / f".{name}.tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    files = _Files(tmp, len(days), len(codes))
    generic: set[str] = set()
    try:
        while True:
            builder = _Builder(days, codes, cols, files.alloc, generic)
            try:
                theme_at = _fill_days(builder, files, days, prints, root, tmp)
                break
            except _Degrade as exc:             # 这一列不规整：整列改用字典编码，重填一遍
                generic.add(exc.col)
                files.close()
        files.close()
        meta = {"version": VERSION, "days": days, "codes": codes, "cols": cols, "prints": prints, "generic": sorted(generic),
                "dicts": builder.dict_values(), "theme_at": theme_at, "built_at": time.strftime("%Y-%m-%dT%H:%M:%S")}
        (tmp / "side.json").write_text(json.dumps(builder.side, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        (tmp / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        del builder
        final = base / name
        tmp.rename(final)
    except BaseException:
        files.close()
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    previous = _current(base)
    pointer = base / "CURRENT.tmp"
    pointer.write_text(name, encoding="utf-8")
    pointer.replace(base / "CURRENT")
    if previous and previous != name:
        try:
            os.utime(base / previous)               # 从被换下的这一刻起再留一会儿：正开着它的回测还要按需打开里面的文件
        except OSError:
            pass
    _sweep(base, name)
    total = sum(p.stat().st_size for p in final.iterdir())
    return {"version": name, "days": len(days), "codes": len(codes), "first": days[0], "last": days[-1], "bytes": total,
            "seconds": round(time.time() - started, 1)}


# ── 分钟线 ──

def _minute_index(base: Path) -> dict:
    try:
        idx = marshal.loads((base / "minute.idx").read_bytes())
    except (OSError, ValueError, EOFError, TypeError):
        return {"version": MINUTE_VERSION, "days": {}}
    if not isinstance(idx, dict) or idx.get("version") != MINUTE_VERSION or not isinstance(idx.get("days"), dict):
        return {"version": MINUTE_VERSION, "days": {}}
    return idx


def sync_minute(days: Iterable[str], root: Optional[Path] = None) -> dict:
    """把这些交易日的分钟线补进 minute.bin（只追加变了的日子）。调用方要先拿到生成锁。
    每天一条 [指纹, 起始偏移, {代码: (相对偏移, 长度)} 或 None]；None = 这天没有分钟线文件。
    先把数据追加进 minute.bin 并落盘，再原子替换 minute.idx：读的一方手里的索引永远指向已经写好的字节。"""
    started = time.time()
    base = store_dir(root)
    base.mkdir(parents=True, exist_ok=True)
    idx = _minute_index(base)
    table: dict = idx["days"]
    bin_path = base / "minute.bin"
    if not table and bin_path.exists():
        bin_path.unlink()
    changed = 0
    size = bin_path.stat().st_size if bin_path.exists() else 0
    fh = None
    try:
        for day in days:
            src = side_store.day_file("minute", day, root)
            fp = fingerprint(src)
            old = table.get(day)
            if old is not None and old[0] == fp:
                continue
            data = minute_src.load(day, root) if fp is not None else None
            if fp is not None and fingerprint(src) != fp:
                raise Changing(f"{day} 的分钟线正在被改写")
            changed += 1
            if data is None:
                table[day] = [fp, 0, None]
                continue
            if fh is None:
                fh = open(bin_path, "ab")
            at: dict[str, tuple[int, int]] = {}
            rel = 0
            for code, bars in (data.get("codes") or {}).items():
                raw = zlib.compress(json.dumps(bars, ensure_ascii=False, separators=(",", ":")).encode(), 3)
                at[code] = (rel, len(raw))
                fh.write(raw)
                rel += len(raw)
            table[day] = [fp, size, at]
            size += rel
        if fh is not None:
            fh.flush()
            os.fsync(fh.fileno())
    finally:
        if fh is not None:
            fh.close()
    if changed:
        tmp = base / "minute.idx.tmp"
        tmp.write_bytes(marshal.dumps(idx))
        tmp.replace(base / "minute.idx")
    return {"days": len(table), "changed": changed, "bytes": size, "seconds": round(time.time() - started, 1)}


class MinuteDay:
    """一天的分钟线：代码 → 分钟数据，用到哪只解哪只。用法和原来整份读出来的字典一样（get、判空）。"""

    __slots__ = ("_blob", "_base", "_at", "_cache")

    def __init__(self, blob: Any, base: int, at: dict):
        self._blob, self._base, self._at = blob, base, at
        self._cache: dict[str, Any] = {}

    def get(self, code: str, default: Any = None) -> Any:
        hit = self._cache.get(code)
        if hit is None:
            where = self._at.get(code)
            if where is None:
                return default
            start = self._base + where[0]
            hit = self._cache[code] = json.loads(zlib.decompress(self._blob[start:start + where[1]]))
        return hit

    def __contains__(self, code: object) -> bool:
        return code in self._at

    def __bool__(self) -> bool:
        return bool(self._at)

    def __len__(self) -> int:
        return len(self._at)


# ── 读 ──

class Store:
    """一份加载好的列式面板。只读；数组是内存映射（操作系统按需读、可回收），各次回测可以共用同一份。"""

    def __init__(self, *, days: list[str], codes: list[str], cols: list[str], present: np.ndarray, arrays: dict[str, np.ndarray],
                 values: dict[str, list], side: list[dict], themes: Callable[[int], Optional[list]],
                 generic: Iterable[str] = (), prints: Optional[list] = None, base: Optional[Path] = None,
                 version: str = "memory"):
        self.days = days
        self.day_at = {d: i for i, d in enumerate(days)}
        self.codes = codes
        self.code_at = {c: i for i, c in enumerate(codes)}
        self.codes_arr = np.array(codes) if codes else np.array([], dtype="<U6")
        self.cols = cols
        self.kinds = {c: "j" if c in generic else _kind(c) for c in cols[1:]}
        self.present = present
        self.all = arrays                                    # 全部列（含字典编码的），逐只取用
        self.a = _Arrays({c: arr for c, arr in arrays.items() if self.kinds[c] != "j"})     # 规整的列，引擎在数组上用
        self.values = values
        self.value_at: dict[str, dict[str, int]] = {c: {json.dumps(v, ensure_ascii=False): i for i, v in enumerate(items)}
                                                    for c, items in values.items()}
        self.side = side
        self.themes_rows = themes
        self.prints = prints
        self.base = base
        self.version = version
        self.getters: dict[str, Callable[[int, int], Any]] = {c: self._getter(c) for c in cols[1:]}
        self._minute: Optional[dict] = None
        self._minute_blob: Any = None

    @classmethod
    def open(cls, root: Optional[Path] = None) -> Optional["Store"]:
        """磁盘上现在用的那一版；没有、版本不对或正好被换掉是 None。"""
        base = store_dir(root)
        name = _current(base)
        if name is None:
            return None
        path = base / name
        try:
            meta = json.loads((path / "meta.json").read_text(encoding="utf-8"))
            if meta.get("version") != VERSION:
                return None
            side = json.loads((path / "side.json").read_text(encoding="utf-8"))

            def load(file: str) -> np.ndarray:
                # 映射后再包成普通 ndarray 视图：np.memmap 的下标开销大得多
                return np.asarray(np.load(path / f"{file}.npy", mmap_mode="r"))

            cols = meta["cols"]
            present = load("present")
            arrays = {c: load(f"col_{c}") for c in cols[1:]}
            theme_at = meta["theme_at"]
            blob: list[Any] = []

            def themes(d: int) -> Optional[list]:
                start, size = theme_at[d]
                if not size:
                    return None
                if not blob:
                    blob.append(memoryview(np.memmap(path / "themes.bin", dtype=np.uint8, mode="r")))
                return marshal.loads(blob[0][start:start + size])

            return cls(days=meta["days"], codes=meta["codes"], cols=cols, present=present, arrays=arrays,
                       values={c: [json.loads(v) for v in items] for c, items in meta["dicts"].items()},
                       side=side, themes=themes, generic=meta.get("generic") or (), prints=meta["prints"], base=base,
                       version=name)
        except (OSError, ValueError, KeyError, TypeError):
            return None

    @classmethod
    def from_days(cls, days: list[dict]) -> "Store":
        """直接用内存里的一串面板日建（测试和内存入口用）。不认识的形状抛 Unsupported。"""
        if not days:
            raise Unsupported("没有面板日")
        dates = [str(d.get("date")) for d in days]
        if any(b <= a for a, b in zip(dates, dates[1:])):
            raise Unsupported("面板日没有按日期升序")
        cols = _check_cols(days[0].get("cols"))
        for day in days:
            rows = day.get("rows")
            if not isinstance(rows, list) or any(type(r) is not list or not r or type(r[0]) is not str for r in rows):
                raise Unsupported("面板行的格式不对")
        codes = sorted({r[0] for day in days for r in day["rows"]})
        shape = (len(days), len(codes))
        generic: set[str] = set()
        while True:
            builder = _Builder(dates, codes, cols, lambda _file, dtype, fill: np.full(shape, fill, dtype=dtype), generic)
            try:
                for d, day in enumerate(days):
                    builder.add(d, day)
                break
            except _Degrade as exc:
                generic.add(exc.col)
        rows_of = [(day.get("themes") or {}).get("rows") or None for day in days]
        return cls(days=dates, codes=codes, cols=cols, present=builder.present, arrays=builder.arrays,
                   values={c: [json.loads(v) for v in items] for c, items in builder.dict_values().items()},
                   side=builder.side, themes=lambda d: rows_of[d], generic=generic)

    def _getter(self, col: str) -> Callable[[int, int], Any]:
        kind, item = self.kinds[col], self.all[col].item
        if kind in ("f", "i", "i8"):
            return item
        if kind == "fn":
            def fn(d: int, j: int) -> Any:
                v = item(d, j)
                return None if v != v else v
            return fn
        if kind == "in":
            def inull(d: int, j: int) -> Any:
                v = item(d, j)
                return None if v == NULL_INT else v
            return inull
        if kind == "b":
            return lambda d, j: item(d, j) != 0
        values = self.values[col]

        def decoded(d: int, j: int) -> Any:
            v = item(d, j)
            return None if v < 0 else values[v]
        return decoded

    def covers(self, days: list[str], root: Optional[Path] = None) -> bool:
        """这一段交易日是不是都在、连着、而且面板文件自生成以来没变过。"""
        if not days or self.prints is None:
            return False
        at = self.day_at.get(days[0])
        if at is None or self.days[at:at + len(days)] != days:
            return False
        return all(fingerprint(panel.day_path(d, root)) == self.prints[at + k] for k, d in enumerate(days))

    def _minute_table(self) -> dict:
        if self._minute is None:
            assert self.base is not None
            self._minute = _minute_index(self.base)["days"]
        return self._minute

    def minute_covers(self, days: list[str], root: Optional[Path] = None) -> bool:
        table = self._minute_table()
        for d in days:
            item = table.get(d)
            if item is None or item[0] != fingerprint(side_store.day_file("minute", d, root)):
                return False
        return True

    def reload_minute(self) -> None:
        self._minute, self._minute_blob = None, None

    def minute(self, day: str) -> Any:
        """这一天的分钟线：没有分钟线文件是 None，文件里一只都没有是空字典（和原来整份读出来一致）。"""
        item = self._minute_table().get(day)
        if item is None or item[2] is None:
            return None
        if not item[2]:
            return {}
        if self._minute_blob is None:
            assert self.base is not None
            self._minute_blob = memoryview(np.memmap(self.base / "minute.bin", dtype=np.uint8, mode="r"))
        return MinuteDay(self._minute_blob, item[1], item[2])

    def day_dict(self, d: int) -> dict:
        """还原成 panel.read_day 的样子（对账用，不在回测路径上）。"""
        js = np.flatnonzero(self.present[d]).tolist()
        rows = [[self.codes[j]] + [self.getters[c](d, j) for c in self.cols[1:]] for j in js]
        return {"date": self.days[d], "cols": list(self.cols), "rows": rows}


def ready(days: list[str], root: Optional[Path] = None, *, minute_days: Optional[list[str]] = None,
          wait: float = WAIT_SECONDS) -> Store:
    """覆盖这段交易日、内容和面板一致的列式面板；旧了就当场重新生成，别的进程正在生成就等它。
    minute_days 给了就连这些日子的分钟线一起备好。面板本身不对抛 Unsupported；面板正在变、等太久抛 Changing。"""
    base = store_dir(root)
    deadline = time.monotonic() + wait

    def good(store: Optional[Store]) -> bool:
        return store is not None and store.covers(days, root) and (not minute_days or store.minute_covers(minute_days, root))

    while True:
        store = Store.open(root)
        if store is not None and good(store):
            return store
        with _building(base) as got:
            if got:
                store = Store.open(root)                     # 等锁的工夫别的进程可能已经生成好了
                if store is None or not store.covers(days, root):
                    build_panel(root)
                    store = Store.open(root)
                if store is None or not store.covers(days, root):
                    raise Changing("面板在生成列式文件的这一会儿又变了")
                if minute_days and not store.minute_covers(minute_days, root):
                    sync_minute(store.days, root)
                    store.reload_minute()
                if not good(store):
                    raise Changing("分钟线在生成索引的这一会儿又变了")
                return store
        if time.monotonic() >= deadline:
            raise Changing("别的进程生成列式面板很久了还没好")
        time.sleep(0.25)


def sync(root: Optional[Path] = None, *, minute: bool = True) -> dict:
    """把列式面板补到和面板一致（面板更新之后调；回测时发现旧了也会自己补）。"""
    base = store_dir(root)
    days = panel.ready_days(root)
    if not days:
        return {"ok": False, "reason": "还没有算好的面板"}
    out: dict[str, Any] = {"ok": True}
    try:
        with _building(base) as got:
            if not got:
                return {"ok": False, "reason": "别的进程正在生成"}
            store = Store.open(root)
            if store is None or store.days != days or not store.covers(days, root):
                out["panel"] = build_panel(root)
            if minute:
                out["minute"] = sync_minute(days, root)
    except (Unsupported, Changing) as exc:
        return {"ok": False, "reason": str(exc)}
    return out


def sweep(root: Optional[Path] = None) -> dict:
    """清掉换下来的旧版列式文件和没生成完的半成品（夜里 02:00 那一趟收尾时调）。生成时也会顺手清，这里管的是之后一直没再生成的那几天。"""
    base = store_dir(root)
    keep = _current(base)
    if keep is None:
        return {"ok": True, "removed": 0}
    before = sum(1 for p in base.iterdir() if p.is_dir()) if base.is_dir() else 0
    _sweep(base, keep)
    after = sum(1 for p in base.iterdir() if p.is_dir()) if base.is_dir() else 0
    return {"ok": True, "removed": before - after}


def _light(side: Mapping[str, Any], store: Store, at: int) -> dict:
    day = {k: v for k, v in side.items() if k != "themes_meta"}
    day["_store"], day["_d"] = store, at
    return day


def stream(days: list[str], root: Optional[Path] = None, *, minute: bool = False,
           minute_from: Optional[str] = None) -> Iterator[dict]:
    """按日期顺序给出引擎要的每日数据：行在数组里（`_store`、`_d`），这里只带行以外的东西，
    外加题材成分和（要的话，从 minute_from 起）分钟线。派生链不连贯抛 Changing。"""
    if not days:
        return
    wanted = [d for d in days if minute_from is None or d >= minute_from] if minute else None
    store = ready(days, root, minute_days=wanted)
    prev: Optional[dict] = None
    for d in days:
        at = store.day_at[d]
        side = store.side[at]
        if panel.chain_broken(prev, side):
            raise Changing(d)
        prev = side
        day = _light(side, store, at)
        table = side["themes_meta"]
        if table:
            day["themes"] = table
            # 题材表是用晚于当天的成分回投的日子，引擎不用它的成分（判成无效），不必去读
            if not (table.get("approx") or (table.get("ref") or "") > d):
                day["membership"] = themes_src.membership(str(table["ref"]), root)
        if minute and (minute_from is None or d >= minute_from):
            day["minute"] = store.minute(d)
        yield day


def as_light(days: Iterable[dict]) -> Iterator[dict]:
    """内存里的一串完整面板日（带 cols、rows）→ 引擎要的每日数据。已经是 `stream()` 给出的形式就原样放行。"""
    it = iter(days)
    first = next(it, None)
    if first is None:
        return
    if "_store" in first:
        yield first
        yield from it
        return
    items = [first, *it]
    store = Store.from_days(items)
    for at, source in enumerate(items):
        day = _light(store.side[at], store, at)
        table = source.get("themes")
        if table:
            day["themes"] = {k: v for k, v in table.items() if k != "rows"}
        for key in ("membership", "minute"):
            if key in source:
                day[key] = source[key]
        yield day


def status(root: Optional[Path] = None) -> dict:
    base = store_dir(root)
    store = Store.open(root)
    days = panel.ready_days(root)
    if store is None:
        return {"built": False, "panel_days": len(days), "path": str(base)}
    return {"built": True, "version": store.version, "days": len(store.days), "first": store.days[0], "last": store.days[-1],
            "codes": len(store.codes), "panel_days": len(days),
            "fresh": bool(days) and store.days == days and store.covers(days, root),
            "minute_fresh": bool(days) and store.minute_covers(days, root), "path": str(base)}


class Row(Mapping[str, Any]):
    """一天里一只股票的只读行：按列名取值，取到的是和原面板相同的 Python 值。"""

    __slots__ = ("_s", "_d", "_j")

    def __init__(self, store: Store, d: int, j: int):
        self._s, self._d, self._j = store, d, j

    def __getitem__(self, key: str) -> Any:
        if key == "code":
            return self._s.codes[self._j]
        return self._s.getters[key](self._d, self._j)

    def get(self, key: str, default: Any = None) -> Any:
        if key == "code":
            return self._s.codes[self._j]
        fn = self._s.getters.get(key)
        return default if fn is None else fn(self._d, self._j)

    def __iter__(self) -> Iterator[str]:
        return iter(self._s.cols)

    def __len__(self) -> int:
        return len(self._s.cols)


class Rows(Mapping[str, Row]):
    """一天的全部行：代码 → Row，用到哪只才建哪只。"""

    __slots__ = ("_s", "d", "_p", "_cache")

    def __init__(self, store: Store, d: int):
        self._s, self.d = store, d
        self._p = store.present[d]
        self._cache: dict[str, Row] = {}

    def __getitem__(self, code: str) -> Row:
        row = self._cache.get(code)
        if row is None:
            j = self._s.code_at.get(code)
            if j is None or not self._p[j]:
                raise KeyError(code)
            row = self._cache[code] = Row(self._s, self.d, j)
        return row

    def get(self, code: str, default: Any = None) -> Any:  # type: ignore[override]
        row = self._cache.get(code)
        if row is not None:
            return row
        j = self._s.code_at.get(code)
        if j is None or not self._p[j]:
            return default
        row = self._cache[code] = Row(self._s, self.d, j)
        return row

    def __contains__(self, code: object) -> bool:
        j = self._s.code_at.get(code) if isinstance(code, str) else None
        return j is not None and bool(self._p[j])

    def _codes(self) -> list[str]:
        return self._s.codes_arr[self._p].tolist()

    def __iter__(self) -> Iterator[str]:
        return iter(self._codes())

    def __len__(self) -> int:
        return int(self._p.sum())

    def keys(self):  # type: ignore[override]
        return self._codes()

    def items(self):  # type: ignore[override]
        return [(code, self[code]) for code in self._codes()]

    def values(self):  # type: ignore[override]
        return [self[code] for code in self._codes()]


if __name__ == "__main__":
    command = sys.argv[1:2]
    if command == ["sync"]:
        print(json.dumps(sync(), ensure_ascii=False))
    elif command == ["status"]:
        print(json.dumps(status(), ensure_ascii=False))
    else:
        print("用法：python -m backtest.tactics.columnar sync | status")
