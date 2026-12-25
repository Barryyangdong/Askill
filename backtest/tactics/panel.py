"""战法回测用的全市场日线面板。

每个交易日一份 `<数据根>/tactics/panel/<年>/<日期>.json.gz`，外加 `meta.json`。数据根沿用产品约定：
环境变量 VRA_DATA_ROOT，否则仓库下的 `.local/`（已被 git 忽略）。

- 行情来自通达信盘后包（`sources.astock_ported.tdx_daily_package`，不复权价，前收是交易所的除权参考价）。
- 代码一律是现在的代码：北交所换代码以前的日子，包里是老代码，派生时换过来（bse_codes.py）。
- 涨跌停价、涨停 / 炸板 / 一字 / 跌停、连板数、大盘层读数都在这里由日线自算（口径见 limits.py 与 CONTRACT.md）。
- 首封时间、封单、开板次数、换手、流通市值、涨停原因只在本机有 `cn_shortline_board_ladder` 定稿快照的日子合并，
  其余日子为 null，原因写在当日文件的 `pool.reason` 与 meta。
- 面板是一条不断的链：只能从已有范围向两头接着补，中间下载失败就停，不留洞。
- 写面板（build / update / rederive）要先拿到 `<面板目录>/.writer.lock` 这把跨进程文件锁；拿着锁的进程把进度写在
  `updating.json`。读的一方（回测）不拿锁，只读「已算好派生列的连续日期段」（ready_days）。

    python -m backtest.tactics.panel build --start 2026-09-01 --end 2026-12-02
    python -m backtest.tactics.panel update
    python -m backtest.tactics.panel status
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
from functools import lru_cache
import json
import os
import shutil
import statistics
import sys
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import IO, Any, Callable, Iterator, Optional

from backtest.engines.cn_first_days import no_limit_first_day
from backtest.tactics import readings
from backtest.tactics.bse_codes import current_code
from backtest.tactics.limits import (EPS, NameHistory, board_of, day_flags, is_stock, limit_band, limit_prices,
                                     name_is_st)
from backtest.tactics.sources import capital as capital_src
from backtest.tactics.sources import lhb as lhb_src
from backtest.tactics.sources import minute as minute_src
from backtest.tactics.sources import store as side_store
from backtest.tactics.sources import themes as themes_src

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA = 1
SOURCE_FIRST_DAY = "2022-01-04"       # 盘后包实测最早可取的交易日（astock_ported.tdx_daily_package 的说明）
RAW_COLS = ["code", "name", "mkt", "pc", "o", "h", "l", "c", "vol", "amt"]
COLS = RAW_COLS + ["board", "halt", "st", "nolimit", "up", "dn", "zt", "touch", "zb", "yz", "dt", "touch_dt",
                   "streak", "seen", "lb", "xr", "ld", "ld_approx",
                   "first_seal", "seal_fund", "broken_times", "turnover", "float_cap", "tags"]
POOL_COLS = ["first_seal", "seal_fund", "broken_times", "turnover", "float_cap", "tags"]
# 旁路数据并进来的列：流通 / 总股本（万股）、是否上龙虎榜、席位类型、游资席位的叫法、逐笔推的首封时间与开板次数、竞价量（手）、
# 这只股票自己最近 250 个面板日（停牌当天整行没有的不算，往前顺延）里的涨停天数 / 触板天数 / 实际天数
SIDE_COLS = ["fs", "ts", "lhb", "seat", "hot", "mfs", "mot", "auc", "zt250", "touch250", "n250"]
COLS = COLS + SIDE_COLS
DERIVE_VERSION = 9                    # 派生口径的版本：变了就整条链重算（9：往后加日子时，近 250 日次数也从面板第一天数起；8：进退市整理期、恢复上市的第一天不设涨跌幅；7：北交所换代码前后接成一条）
INDEX_KEY = "sh000001"
GAP_SHARE = 0.2                       # 前收对不上昨收的股票超过这个比例，判为中间缺了交易日
TAIL_DAYS = 4                         # 距今这么多个自然日内的 404 不记成「非交易日」，下次还会再试
KNOWN = 10 ** 6                       # seen 的取值：链内才上市的股票，连板数不受链起点影响
POOL_SNAPSHOT = "cn_shortline_board_ladder"
# 涨停池当天几点定稿(北京时间):和取数层 eastmoney._FINAL_AFTER、编排器 POOL_FINAL_HM 同值。
# 之前取的天梯快照是收盘后还在变的那份(2026-12-09 15:28 那份少了 15:00 回封的好当家),不合并进面板
POOL_FINAL_HM = "17:00"
POOL_MISSING = "本机没有这一天的涨停池定稿快照（东财涨停池只留约一个月，更早的日子取不回来）"


class NoPackage(Exception):
    """源站没有这一天的盘后包（404）：非交易日、尚未发布或早于保留范围。"""


class PanelError(ValueError):
    """面板请求不成立（未来日期、非交易日、区间不对）。"""


class PanelBusy(PanelError):
    """另一个进程正在写面板。"""


LOCK_NAME = ".writer.lock"
PROGRESS_NAME = "updating.json"
DERIVE_TMP = ".derive"
INFER_SECONDS = 180                   # 没有锁的旧版进程：有未派生的日子且这么多秒内有新文件，推断它还在写
ACTION_TEXT = {"build": "回补历史", "update": "补到最近交易日", "rederive": "重算派生数据"}


def local_root() -> Path:
    env = os.environ.get("VRA_DATA_ROOT")
    return Path(env).resolve() if env else REPO_ROOT / ".local"


def panel_dir(root: Optional[Path] = None) -> Path:
    return (root or local_root()) / "tactics" / "panel"


def day_path(day: str, root: Optional[Path] = None) -> Path:
    return panel_dir(root) / day[:4] / f"{day}.json.gz"


def list_days(root: Optional[Path] = None) -> list[str]:
    base = panel_dir(root)
    if not base.is_dir():
        return []
    return sorted(p.name[:10] for p in base.glob("[0-9][0-9][0-9][0-9]/*.json.gz"))


def read_day(day: str, root: Optional[Path] = None) -> dict:
    with gzip.open(day_path(day, root), "rt", encoding="utf-8") as fh:
        return json.load(fh)


def write_day(data: dict, root: Optional[Path] = None, *, base: Optional[Path] = None) -> None:
    """base 给了就写到 base/<年>/<日期>.json.gz（重算派生列时先写到临时目录）。"""
    path = day_path(data["date"], root) if base is None else base / data["date"][:4] / f"{data['date']}.json.gz"
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    # 先在内存编码，避免逐字段压缩；同内容重建生成同一份归档。
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    tmp.write_bytes(gzip.compress(payload, compresslevel=3, mtime=0))
    tmp.replace(path)


def read_meta(root: Optional[Path] = None) -> dict:
    path = panel_dir(root) / "meta.json"
    try:
        meta = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        meta = {}
    meta.setdefault("schema", SCHEMA)
    meta.setdefault("no_package", [])
    meta.setdefault("failed", {})
    return meta


def write_meta(meta: dict, root: Optional[Path] = None) -> None:
    base = panel_dir(root)
    base.mkdir(parents=True, exist_ok=True)
    tmp = base / "meta.json.tmp"
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(base / "meta.json")


# ── 写入锁与进度 ──

def _try_lock(fh: IO[str]) -> bool:
    try:
        if sys.platform == "win32":
            import msvcrt
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


def _unlock(fh: IO[str]) -> None:
    try:
        if sys.platform == "win32":
            import msvcrt
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
    except OSError:
        pass


def _read_progress(root: Optional[Path]) -> Optional[dict]:
    try:
        data = json.loads((panel_dir(root) / PROGRESS_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _updating_text(info: dict) -> str:
    what = ACTION_TEXT.get(str(info.get("action")), "更新面板")
    rng = info.get("range") or {}
    span = f" {rng['start']} 至 {rng['end']}" if rng.get("start") and rng.get("end") else ""
    since = str(info.get("since") or "")
    at = f"（{since[:16].replace('T', ' ')} 开始" if since else "（"
    phase = "正在重算派生数据" if info.get("phase") == "derive" else "正在下载行情"
    current = f"，到 {info['current']}" if info.get("current") else ""
    return f"另一个任务正在{what}{span}{at}{'，' if since else ''}{phase}{current}）"


class _Progress:
    def __init__(self, root: Optional[Path], info: dict):
        self.root, self.info = root, info
        self.flush()

    def set(self, **changes: Any) -> None:
        self.info.update(changes)
        self.flush()

    def flush(self) -> None:
        base = panel_dir(self.root)
        tmp = base / (PROGRESS_NAME + ".tmp")
        try:
            tmp.write_text(json.dumps(self.info, ensure_ascii=False), encoding="utf-8")
            tmp.replace(base / PROGRESS_NAME)
        except OSError:
            pass


@contextmanager
def writing(root: Optional[Path], action: str, start: Optional[str] = None, end: Optional[str] = None) -> Iterator[_Progress]:
    """拿面板的写入锁（跨进程、非阻塞）。拿不到就抛 PanelBusy，原因是给人看的话。"""
    base = panel_dir(root)
    base.mkdir(parents=True, exist_ok=True)
    fh = open(base / LOCK_NAME, "a+", encoding="utf-8")
    got = False
    for _attempt in range(5):                # status 探测时会短暂占一下锁，稍等再试
        got = _try_lock(fh)
        if got:
            break
        time.sleep(0.1)
    if not got:
        fh.close()
        raise PanelBusy(_updating_text(_read_progress(root) or {}) + "，等它结束再更新")
    try:
        yield _Progress(root, {"pid": os.getpid(), "since": datetime.now().astimezone().isoformat(timespec="seconds"),
                               "action": action, "range": {"start": start, "end": end} if start and end else None,
                               "phase": "fetch" if action != "rederive" else "derive", "current": None})
    finally:
        try:
            (base / PROGRESS_NAME).unlink()
        except OSError:
            pass
        _unlock(fh)
        fh.close()


def updating(root: Optional[Path] = None, pending: Optional[dict] = None) -> Optional[dict]:
    """有没有进程正在写面板。None = 没有。

    拿着写入锁的进程：按它写的进度回答。没拿锁的旧版进程（升级前起的回补）看不到锁，只能推断：
    有还没算派生列的日子，且最近 INFER_SECONDS 秒内有新的面板文件写入。
    """
    base = panel_dir(root)
    lock = base / LOCK_NAME
    if lock.exists():
        try:
            fh = open(lock, "a+", encoding="utf-8")
        except OSError:
            fh = None
        if fh is not None:
            try:
                held = not _try_lock(fh)
                if not held:
                    _unlock(fh)
            finally:
                fh.close()
            if held:
                info = _read_progress(root) or {}
                return {"active": True, "inferred": False, "pid": info.get("pid"), "since": info.get("since"),
                        "action": info.get("action"), "range": info.get("range"), "phase": info.get("phase"),
                        "current": info.get("current"), "text": _updating_text(info)}
    if pending:
        newest = 0.0
        for year in base.glob("[0-9][0-9][0-9][0-9]"):
            try:
                newest = max(newest, year.stat().st_mtime)
            except OSError:
                continue
        if newest and time.time() - newest < INFER_SECONDS:
            return {"active": True, "inferred": True, "pid": None, "since": None, "action": "build",
                    "range": {"start": pending["first"], "end": pending["last"]}, "phase": "fetch", "current": None,
                    "text": f"有进程正在回补行情（{pending['first']} 至 {pending['last']} 已下载、还没算好；"
                            "这个进程没有登记进度，是按最近几分钟有新文件写入推断的）"}
    return None


def ready_days(root: Optional[Path] = None, meta: Optional[dict] = None) -> list[str]:
    """已算好派生列的最长连续日期段（等长取靠后的一段）。回测只读这一段。

    算好 = 上一次完整重算时记进 meta.day_info 的日子；重算被打断时，打断点之后的日子不算。
    """
    meta = meta if meta is not None else read_meta(root)
    info = meta.get("day_info") or {}
    broken = str((meta.get("deriving") or {}).get("since") or NEVER_DAY)
    best: list[str] = []
    run: list[str] = []
    for day in list_days(root):
        if day in info and day < broken:
            run.append(day)
            continue
        if len(run) >= len(best):
            best = run
        run = []
    return run if len(run) >= len(best) else best


NEVER_DAY = "9999-12-31"


def chain_broken(prev: Optional[dict], day: dict) -> bool:
    """读面板时的自检：这一天是不是接在前一天后面算出来的。正在重算时可能读到新旧混在一起的文件。"""
    if not day.get("derived"):
        return True
    if prev is None or day.get("gap_before"):
        return False
    return day.get("prev_date") != prev["date"] or day.get("chain_index") != int(prev.get("chain_index", -2)) + 1


def iter_days(start: str, end: str, root: Optional[Path] = None) -> Iterator[dict]:
    for day in list_days(root):
        if start <= day <= end:
            yield read_day(day, root)


def rows_as_dicts(data: dict) -> dict[str, dict]:
    cols = data["cols"]
    return {row[0]: dict(zip(cols, row)) for row in data["rows"]}


# ── 取数 ──

def fetch_package(day: str) -> list[dict]:
    """某日盘后包的全部记录（联网）。404 抛 NoPackage，其余错误原样抛。"""
    scripts = REPO_ROOT / ".agents" / "skills" / "data-access" / "scripts"
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from sources.astock_ported import tdx_daily_package   # 取数层自带的解析与完整性校验

    try:
        frame = tdx_daily_package(day)
    except ValueError as exc:
        raise NoPackage(str(exc)) from exc
    return frame.to_dict("records")


def raw_day(day: str, records: list[dict]) -> dict:
    """盘后包记录 → 只含 A 股股票的原始行 + 上证指数。"""
    rows: list[list[Any]] = []
    index: dict[str, Any] = {}
    for rec in records:
        market, code = str(rec["market"]), str(rec["code"])
        if market == "sh" and code == "000001":
            index[INDEX_KEY] = {"pc": rec["prev_close"], "o": rec["open"], "h": rec["high"], "l": rec["low"],
                                "c": rec["close"], "amt": rec["amount"]}
            continue
        if not is_stock(market, code):
            continue
        rows.append([code, str(rec["name"]), market, float(rec["prev_close"]), float(rec["open"]), float(rec["high"]),
                     float(rec["low"]), float(rec["close"]), int(rec["volume"]), float(rec["amount"])])
    rows.sort(key=lambda r: r[0])
    if len(rows) < 3000:
        raise RuntimeError(f"{day} 盘后包里只认出 {len(rows)} 只 A 股股票，文件可能残缺")
    return {"schema": SCHEMA, "date": day, "source": "tdx_daily_package", "derived": False,
            "index": index, "cols": RAW_COLS, "rows": rows}


# ── 涨停池快照（只读本机已有的，不联网） ──

def load_pool_snapshots(root: Optional[Path] = None) -> dict[str, dict[str, dict]]:
    """日期 → 代码 → 池子字段。只收定稿（settled）的 `cn_shortline_board_ladder` 快照，同一天取最晚的一份。"""
    base = (root or local_root()) / "snapshots"
    best: dict[str, tuple[str, dict]] = {}
    if not base.is_dir():
        return {}
    for path in base.glob(f"{POOL_SNAPSHOT}-*.json"):
        try:
            snap = json.loads(path.read_text(encoding="utf-8"))
            extra = snap["payload"]["envelope"]["extra"]
            result = extra["result"]
            day = str(result["date"])
            if result.get("settled") is not True or not (result.get("ladder") or {}).get("available"):
                continue
            fetched = str(snap.get("fetched_at") or "")
            if not _after_pool_final(fetched, day):
                continue
            if day in best and best[day][0] >= fetched:
                continue
            stocks: dict[str, dict] = {}
            for level in result["ladder"].get("levels") or []:
                for item in level.get("stocks") or []:
                    stocks[str(item["code"])] = pool_fields(item)
            if stocks:
                best[day] = (fetched, stocks)
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return {day: value[1] for day, value in best.items()}


def pool_fixes(root: Optional[Path] = None) -> dict[str, str]:
    """日期 → 那天的涨停名单换过、天梯快照跟着重取好的时刻（编排器 pool_recheck.ts 记的）。换之前算的那天要重算。"""
    base = (root or local_root()) / "shortline" / "day-pools" / "redone"
    if not base.is_dir():
        return {}
    return {f"{p.name[:4]}-{p.name[4:6]}-{p.name[6:]}": p.read_text(encoding="utf-8").strip()
            for p in base.iterdir() if len(p.name) == 8 and p.name.isdigit()}


def _after_pool_final(fetched_at: str, day: str) -> bool:
    """快照是不是在那天涨停池定稿(POOL_FINAL_HM,北京时间)之后取的。时刻认不出就不认。"""
    try:
        at = datetime.fromisoformat(fetched_at.replace("Z", "+00:00"))
        cut = datetime.fromisoformat(f"{day}T{POOL_FINAL_HM}:00+08:00")
    except ValueError:
        return False
    if at.tzinfo is None:
        return False
    return at >= cut


def _num(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        return None
    return float(value)


def pool_fields(item: dict) -> dict:
    seal = str(item.get("first_seal") or "")
    amount = _num(item.get("seal_fund"))
    cap = _num(item.get("float_cap"))
    turnover = _num(item.get("turnover"))
    broken = _num(item.get("broken_times"))
    tags = [str(t) for t in (item.get("tags") or []) if str(t).strip()]
    if not tags and item.get("reason"):
        tags = [t.strip() for t in str(item["reason"]).split("+") if t.strip()]
    return {
        "first_seal": int(seal[:4]) if len(seal) >= 4 and seal[:4].isdigit() else None,   # HHMM，如 0930 → 930
        "seal_fund": None if amount is None else round(amount / 1e8, 4),                 # 亿元
        "broken_times": None if broken is None else int(broken),
        "turnover": None if turnover is None else round(turnover, 2),                     # %
        "float_cap": None if cap is None else round(cap / 1e8, 2),                        # 亿元
        "tags": tags or None,
    }


# ── 派生 ──

def _current_codes(raw: dict) -> dict:
    """盘后包里北交所换代码以前的日子是老代码：换成现在的代码再算，同一只股票从头到尾一条线（见 bse_codes.py）。"""
    rows = sorted(([current_code(r[0]), *r[1:]] for r in raw["rows"]), key=lambda r: r[0])
    if len({r[0] for r in rows}) != len(rows):
        raise PanelError(f"{raw['date']} 的行情里同一只股票有两行（北交所老代码、新代码各一行，或源站重复），分不清用哪一行，没有往下算")
    return {**raw, "rows": rows}


def _listing_day(code: str, name: str, day: str, listed: Optional[str], prev: Optional[dict],
                 chain_start: bool) -> tuple[int, bool]:
    """上市后第几个交易日（首日 = 1）与是否近似。"""
    if prev is not None:
        return min(int(prev["ld"]) + 1, KNOWN), bool(prev["ld_approx"])
    if listed == day or name.startswith("N"):
        return 1, False
    if listed is None:
        if chain_start:
            return (2, True) if name.startswith("C") else (KNOWN, True)
        return 1, True
    natural = (date.fromisoformat(day) - date.fromisoformat(listed)).days
    if natural <= 0:
        return 1, True
    if name.startswith("C") and natural <= 14:
        return 2, True
    return max(6, int(natural * 244 / 365) + 1), True


def derive_day(raw: dict, prev: Optional[dict], names: Optional[NameHistory] = None,
               pool: Optional[dict[str, dict]] = None, side: Optional[dict] = None,
               hist: Optional[readings.History] = None) -> dict:
    """由原始行（raw_day 的输出或已派生过的文件）和前一个面板日算出当日完整面板。

    prev 为 None = 链的起点：除权因子未知、连板数只能从这一天起数。只读 prev，不读任何更晚的数据。
    前一个面板日里没有这只股票（停牌，盘后包里整行没有）时，接着 hist.carry 里它最近一次有行情的那天算。
    side：这一天的旁路数据 {"capital": Capital, "lhb": {代码: {seats, hot}} 或 None, "seats": 席位按第几版对照表分的或 None,
    "minute": facts_of() 或 None, "member": 题材成分或 None}。
    hist：前面的面板日攒下的滚动状态（readings.History）；不给就当这是第一天。
    """
    side = side or {}
    hist = hist if hist is not None else readings.History()
    cap: Any = side.get("capital")
    lhb_day: Optional[dict] = side.get("lhb")
    minute_day: Optional[dict] = side.get("minute")
    m_facts: dict = (minute_day or {}).get("facts") or {}
    m_codes = set((minute_day or {}).get("codes") or [])
    m_auc: dict = (minute_day or {}).get("auc") or {}
    xdiv: dict[str, list] = {}
    names = names or NameHistory.load()
    raw = _current_codes(raw)
    day = raw["date"]
    idx = {c: i for i, c in enumerate(raw["cols"])}
    prev_rows = rows_as_dicts(prev) if prev is not None else {}
    gap_before = False
    if prev is not None:
        both = mismatch = 0
        for r in raw["rows"]:
            p = prev_rows.get(r[0])
            if p is None or r[idx["vol"]] == 0:
                continue
            both += 1
            mismatch += abs(r[idx["pc"]] - p["c"]) > 0.005
        gap_before = both > 0 and mismatch / both > GAP_SHARE
    if gap_before:
        prev_rows = {}
    chain_start = prev is None or gap_before
    chain_index = 0 if chain_start else int(prev["chain_index"]) + 1 if prev is not None else 0

    rows: list[list[Any]] = []
    for r in raw["rows"]:
        code, name, mkt = r[idx["code"]], r[idx["name"]], r[idx["mkt"]]
        pc, o, h, low, c = (float(r[idx[k]]) for k in ("pc", "o", "h", "l", "c"))
        vol, amt = int(r[idx["vol"]]), float(r[idx["amt"]])
        p = prev_rows.get(code)
        if p is None and not chain_start:
            # 停牌的股票盘后包里整行没有（不是成交量为 0）：复牌这天接着停牌前最后一个交易日算。
            # 新上市的在 carry 里没有，按新股处理。
            p = hist.carry.get(code)
        halt = vol == 0 or o <= 0
        st = name_is_st(name)
        listed = names.listed(code)
        ld, ld_approx = _listing_day(code, name, day, listed, p, chain_start)
        # 进退市整理期、恢复上市的第一天不设涨跌幅。上一个有行情的日子叫什么：hist 里记着，没给 hist 就看前一个面板日
        before = None if chain_start else hist.carry.get(code, p)
        first = not halt and no_limit_first_day(code, day, name, before["name"] if before else None)
        try:
            band = None if first or pc <= 0 else limit_band(code, day, st, ld if ld <= 5 else None, listed or day)
        except ValueError:
            band = None
        up, dn = limit_prices(pc, band, code) if band is not None else (None, None)
        flags = day_flags(o, h, low, c, up, dn) if not halt else day_flags(o, h, low, c, None, None)
        prev_streak = int(p["streak"]) if p is not None else 0
        streak = prev_streak + 1 if flags["zt"] else (prev_streak if halt else 0)
        seen = KNOWN if (p is None and not chain_start) else (0 if p is None else min(int(p["seen"]) + 1, KNOWN))
        lb: Optional[int] = 0 if not flags["zt"] else (streak if streak <= seen else None)
        if p is None:
            xr: Optional[float] = None if chain_start else 1.0
        elif pc > 0 and abs(pc - float(p["c"])) > 0.005:
            xr = round(float(p["c"]) / pc, 6)
        else:
            xr = 1.0
        extra = (pool or {}).get(code) or {}
        fs, ts = cap.shares(code, day) if cap else (None, None)
        if cap and xr is not None and abs(xr - 1.0) > 1e-9:
            div = cap.dividend(code, day)
            if div:
                xdiv[code] = div
        on_lhb = None if lhb_day is None else lhb_day.get(code)
        fact = m_facts.get(code) or {}
        has_min = code in m_codes
        zt250, touch250, n250 = hist.roll(code, flags["zt"], flags["touch"])
        auc = m_auc.get(code)
        rows.append([code, name, mkt, pc, o, h, low, c, vol, amt, board_of(code), halt, st, band is None, up, dn,
                     flags["zt"], flags["touch"], flags["zb"], flags["yz"], flags["dt"], flags["touch_dt"],
                     streak, seen, lb, xr, ld, ld_approx] + [extra.get(k) for k in POOL_COLS] +
                    [fs, ts, None if lhb_day is None else on_lhb is not None,
                     None if lhb_day is None else on_lhb["seats"] if on_lhb else [],     # 上榜但席位说不准的是 None
                     None if lhb_day is None else on_lhb["hot"] if on_lhb else [],
                     fact.get("first_seal") if has_min else None,
                     (fact.get("open_times", 0) if flags["touch"] else 0) if has_min else None,
                     auc[1] if auc else None, zt250, touch250, n250])

    out = {"schema": SCHEMA, "date": day, "source": raw.get("source", "tdx_daily_package"), "derived": True,
           "prev_date": None if chain_start or prev is None else prev["date"], "chain_index": chain_index,
           "gap_before": gap_before, "index": raw.get("index") or {},
           "pool": {"available": bool(pool), "source": f"{POOL_SNAPSHOT} 定稿快照" if pool else None,
                    "reason": None if pool else POOL_MISSING},
           "side": {"capital": bool(cap), "lhb": lhb_day is not None, "seats": side.get("seats"),
                    "minute": len(m_codes) if minute_day is not None else None},
           "xdiv": xdiv, "cols": COLS, "rows": rows}
    out["market"] = market_readings(out, None if chain_start else prev)
    readings.extend(out, None if chain_start else prev, hist, side.get("member"))
    return out


def load_side(day: str, root: Optional[Path] = None) -> dict:
    """这一天的旁路数据（只读本机文件）。"""
    cap = capital_src.Capital.load(root)
    return {"capital": cap if cap else None, "lhb": lhb_src.load(day, root),
            "seats": lhb_src.seats_version() if lhb_src.has_rows(day, root) else None,
            "minute": minute_src.facts_of(day, root), "member": themes_src.membership(day, root)}


@lru_cache(maxsize=768)
def _equity_signature(base: Path, revision: int, day: str) -> str:
    cap = capital_src.Capital.load(base)
    h = hashlib.sha256()
    for code in sorted(cap.codes):
        shares, dividend = cap.shares(code, day), cap.dividend(code, day)
        if shares != (None, None) or dividend is not None:
            h.update(repr((code, shares, dividend)).encode())
    return h.hexdigest()[:24]


def side_sig(day: str, root: Optional[Path] = None) -> list:
    """区分股本变动的实际生效日。只刷新抓取时间时不触发全历史重算。"""
    def stamp(path: Path) -> int:
        try:
            return path.stat().st_mtime_ns
        except FileNotFoundError:
            return 0
    member = themes_src.membership(day, root)
    cap_stamp = stamp(capital_src.path(root))
    ref = member["ref"] if member else None
    return [_equity_signature(root or local_root(), cap_stamp, day) if cap_stamp else False,
            stamp(side_store.day_file("lhb", day, root)), stamp(side_store.day_file("minute", day, root)),
            ref, stamp(side_store.side_dir(root) / "themes" / f"{ref}.json.gz") if ref else 0]


def outdated(day: str, known: Optional[dict], root: Optional[Path] = None, *, full: bool) -> bool:
    """这一天算好的结果（day_info 里的 known）和现在的旁路数据对不上，要重算。
    full（夜里整条重算）时口径换过的也算：派生口径版本，或龙虎榜席位对照表 —— 原文就在本机，按新表再分一遍即可。
    只存了旧分类、没有席位原文的日子重算也分不出来，不算在内，等重取之后文件变了再算。"""
    if known is None or known.get("side") != side_sig(day, root):
        return True
    return full and (known.get("v") != DERIVE_VERSION or
                     bool(known.get("lhb")) and known.get("seats") != lhb_src.seats_version() and lhb_src.has_rows(day, root))


def latest_run(days: list[str], has: Callable[[str], Any]) -> list[str]:
    """最近连续有这类数据的那一段日子，它的第一天就是「从哪天起能用」。
    末尾几天还没有的（当天的还没取到、取数失败）不算断：前面的历史照常能用，那几天自己的读数是空的，按缺数据算。
    中间有洞的取洞之后。"""
    run: list[str] = []
    for day in reversed(days):
        if has(day):
            run.append(day)
        elif run:
            break
    return run[::-1]


def seat_days(info: dict[str, dict], days: list[str]) -> list[str]:
    """哪些日子的龙虎榜席位（席位类型、游资名）能用：从最后一个「没按现在这版对照表分过」的龙虎榜日之后算起，新旧口径不混着算。
    不存进 meta、每次现算：换了对照表、面板还没重算完的那段时间，旧版分出来的也不能用。"""
    version = lhb_src.seats_version()
    listed = [d for d in days if info.get(d, {}).get("lhb")]
    old = [i for i, d in enumerate(listed) if info[d].get("seats") != version]
    return listed[old[-1] + 1:] if old else listed



def market_readings(day: dict, prev: Optional[dict]) -> dict:
    """大盘层读数。口径沿用 scripts/build_market_history.py：涨停、炸板、连板不含 ST；跌停含 ST。当天不设涨跌幅的都不计。"""
    rows = list(rows_as_dicts(day).values())
    live = [r for r in rows if not r["halt"] and not r["nolimit"] and r["pc"] > 0]
    missing: dict[str, str] = {}
    out: dict[str, Any] = {}
    zt = [r for r in live if r["zt"] and not r["st"]]
    zb = [r for r in live if r["zb"] and not r["st"]]
    out["zt_count"] = len(zt)
    out["dt_count"] = sum(1 for r in live if r["dt"])
    out["zb_rate"] = round(len(zb) / (len(zt) + len(zb)) * 100, 2) if zt or zb else None
    if out["zb_rate"] is None:
        missing["zb_rate"] = "当日没有涨停也没有炸板，炸板率没有分母"
    out["up_ratio"] = round(sum(1 for r in live if r["c"] > r["pc"]) / len(live) * 100, 2) if live else None
    lb_known = all(r["lb"] is not None for r in zt)
    for key in ("max_lb", "first_board_count", "multi_board_count"):
        out[key] = None
    if lb_known:
        out["max_lb"] = max((int(r["lb"]) for r in zt), default=0)
        out["first_board_count"] = sum(1 for r in zt if r["lb"] == 1)
        out["multi_board_count"] = sum(1 for r in zt if r["lb"] >= 2)
    else:
        for key in ("max_lb", "first_board_count", "multi_board_count"):
            missing[key] = "面板起点附近有连板从起点之前延续过来，连板数数不全"
    amount = sum(r["amt"] for r in rows if r["mkt"] in ("sh", "sz"))
    out["amount_total"] = round(amount / 1e8, 2)
    index = (day.get("index") or {}).get(INDEX_KEY)
    out["sh_index_pct"] = round((index["c"] / index["pc"] - 1) * 100, 3) if index and index.get("pc") else None
    if out["sh_index_pct"] is None:
        missing["sh_index_pct"] = "盘后包里没有上证指数"
    for key in ("zt_premium", "promote_rate", "promote_1to2", "amount_chg_pct"):
        out[key] = None
    if prev is None:
        for key in ("zt_premium", "promote_rate", "promote_1to2", "amount_chg_pct"):
            missing[key] = "没有前一个交易日的面板（面板起点或中间缺日）"
    else:
        today = {r["code"]: r for r in rows}
        prev_rows = rows_as_dicts(prev)
        prev_zt = [r for r in prev_rows.values() if r["zt"] and not r["st"] and not r["halt"] and not r["nolimit"]]
        traded = [today[r["code"]] for r in prev_zt if r["code"] in today and not today[r["code"]]["halt"]]
        if traded:
            out["zt_premium"] = round(statistics.median((r["c"] / r["pc"] - 1) * 100 for r in traded), 2)
            out["promote_rate"] = round(sum(1 for r in traded if r["zt"]) / len(traded) * 100, 2)
        else:
            missing["zt_premium"] = missing["promote_rate"] = "前一交易日没有涨停股"
        firsts = [r for r in prev_zt if r["lb"] == 1 and r["code"] in today and not today[r["code"]]["halt"]]
        if any(r["lb"] is None for r in prev_zt):
            missing["promote_1to2"] = "前一交易日的连板数数不全"
        elif firsts:
            out["promote_1to2"] = round(sum(1 for r in firsts if today[r["code"]]["zt"]) / len(firsts) * 100, 2)
        else:
            missing["promote_1to2"] = "前一交易日没有首板"
        prev_amount = (prev.get("market") or {}).get("amount_total")
        if prev_amount:
            out["amount_chg_pct"] = round((out["amount_total"] / prev_amount - 1) * 100, 2)
        else:
            missing["amount_chg_pct"] = "前一交易日没有成交额"
    out["stock_count"] = len(live)
    out["missing"] = missing
    return out


# ── 回补 ──

def _weekdays(start: date, end: date) -> list[str]:
    out, cursor = [], start
    while cursor <= end:
        if cursor.weekday() < 5:
            out.append(cursor.isoformat())
        cursor += timedelta(days=1)
    return out


def _parse(value: str, what: str) -> date:
    try:
        return date.fromisoformat(str(value))
    except ValueError as exc:
        raise PanelError(f"{what}必须是 YYYY-MM-DD") from exc


def build(start: str, end: str, *, root: Optional[Path] = None, pause: float = 1.5, retries: int = 3,
          fetcher: Callable[[str], list[dict]] = fetch_package, today: Optional[date] = None,
          log: Callable[[str], None] = lambda _msg: None, sleep: Callable[[float], None] = time.sleep,
          action: str = "build", incremental: bool = False) -> dict:
    """回补 [start, end]。已有的日子不重下；失败的日子下次再跑会重试（断点续传）。

    面板必须是一条不断的链：请求的区间会自动接到已有范围上；任何一天下载失败就停在那一天，不跳过。
    全程拿着写入锁；别的进程正在写时抛 PanelBusy。返回里的 stopped：None = 没有中途停下；
    {"date", "reason"} = 这一天重试后仍下载失败，停在这里（它之前的已经存好）。
    incremental：只算增量，派生口径版本变了的整条重算不在这里做（见 `_rederive`）。
    """
    today = today or datetime.now().date()
    first, last = _parse(start, "起始日"), _parse(end, "结束日")
    if first > last:
        raise PanelError("起始日晚于结束日")
    if last > today:
        raise PanelError(f"结束日 {end} 是未来日期，没有行情")
    if last.isoformat() < SOURCE_FIRST_DAY:
        raise PanelError(f"盘后包最早只到 {SOURCE_FIRST_DAY}")
    if first.isoformat() < SOURCE_FIRST_DAY:
        first = date.fromisoformat(SOURCE_FIRST_DAY)
    with writing(root, action, first.isoformat(), last.isoformat()) as progress:
        return _build(first, last, root=root, pause=pause, retries=retries, fetcher=fetcher, today=today, log=log,
                      sleep=sleep, progress=progress, incremental=incremental)


def _build(first: date, last: date, *, root: Optional[Path], pause: float, retries: int,
           fetcher: Callable[[str], list[dict]], today: date, log: Callable[[str], None],
           sleep: Callable[[float], None], progress: _Progress, incremental: bool = False) -> dict:
    have = list_days(root)
    if have:
        have_first, have_last = date.fromisoformat(have[0]), date.fromisoformat(have[-1])
        if last < have_first:
            last = have_first - timedelta(days=1)
        if first > have_last:
            first = have_last + timedelta(days=1)
    meta = read_meta(root)
    calendar = (side_store.read_json(side_store.side_dir(root) / "calendar.json") or {}).get("days", {})
    skip = set(have) | {d for d in meta["no_package"] if not calendar.get(d)}
    skip.update(d for d, opened in calendar.items() if opened is False)
    todo = [d for d in _weekdays(first, last) if d not in skip]
    # 向后接的按日期升序取、向前接的按降序取：中途失败时，已存下的部分仍与已有范围相连
    forward = [d for d in todo if not have or d > have[0]]
    backward = [d for d in reversed(todo) if have and d < have[0]]
    fetched: list[str] = []
    stopped: Optional[dict] = None
    for order in (forward, backward):
        for day in order:
            error: Optional[str] = None
            progress.set(current=day)
            for attempt in range(retries):
                try:
                    write_day(raw_day(day, fetcher(day)), root)
                    fetched.append(day)
                    meta["failed"].pop(day, None)
                    error = None
                    log(f"{day} 已取")
                    break
                except NoPackage:
                    if calendar.get(day):
                        error = "交易所日历为开市日，盘后包尚未发布或缺失"
                        if attempt + 1 < retries:
                            sleep(pause * (attempt + 2) * 2)
                        continue
                    error = None
                    if (today - date.fromisoformat(day)).days > TAIL_DAYS:
                        meta["no_package"] = sorted(set(meta["no_package"]) | {day})
                    log(f"{day} 没有盘后包")
                    break
                except Exception as exc:  # noqa: BLE001 - 网络与文件残缺都按可重试处理
                    error = f"{type(exc).__name__}: {exc}"[:300]
                    if attempt + 1 < retries:
                        sleep(pause * (attempt + 2) * 2)
            if error is not None:
                meta["failed"][day] = error
                stopped = {"date": day, "reason": error}
                log(f"{day} 取数失败，停在这里：{error}")
                break
            sleep(pause)
        if stopped is not None:
            break
    progress.set(phase="derive", current=None)
    _rederive(root=root, meta=meta, since=min(fetched) if fetched else None, progress=progress, incremental=incremental)
    return {"fetched": fetched, "stopped": stopped, "status": status(root, _self_writing=True)}


def rederive(*, root: Optional[Path] = None, meta: Optional[dict] = None, since: Optional[str] = None,
             incremental: bool = False) -> None:
    """从第一个需要重算的日子起按日期顺序重算派生列，并刷新 meta（拿写入锁）。

    需要重算：还没派生过、日期不早于 since、这一天的涨停池快照从无到有（或反过来）、旁路数据指纹变了、
    或派生口径版本（DERIVE_VERSION）、龙虎榜席位对照表和当时不一样（`outdated`）。它之后的日子全部跟着重算。
    incremental=True（面板更新、`backfill daily` 用）：只接着算新的日子和旁路数据变了的日子。派生口径版本变了（`rederive_due`
    不是 None）时一天都不算 —— 新日子接在旧口径的前一天上算出来就是新旧混算，回测会读到两种口径拼在一起的面板；
    这时新下载的日子留在「已下载、还没算好」里，等整条重算（21:00 夜间补齐的 `backfill rederive`，没跑成的话 02:00 的
    `backfill nightly` 兜底）一起算。所以任何时刻算好的日子都是同一个口径：要么全旧，要么全新。
    """
    with writing(root, "rederive") as progress:
        _rederive(root=root, meta=meta, since=since, progress=progress, incremental=incremental)


def rederive_due(root: Optional[Path] = None, meta: Optional[dict] = None) -> Optional[dict]:
    """派生口径版本变了、还没整条重算的：{"since": 第一个按旧口径算的日子, "reason": …}；没有是 None。"""
    meta = meta if meta is not None else read_meta(root)
    info = meta.get("day_info") or {}
    for day in list_days(root):
        known = info.get(day)
        if known is not None and known.get("v") != DERIVE_VERSION:
            return {"since": day, "version": DERIVE_VERSION,
                    "reason": f"派生口径改到了第 {DERIVE_VERSION} 版，{day} 起按旧口径算的日子要整条重算；新旧口径不混着算，"
                              "重算之前新下载的日子先不算，21:00 夜间补齐整条重算后一起补上"}
    return None


def _rederive(*, root: Optional[Path], meta: Optional[dict], since: Optional[str], progress: _Progress,
              incremental: bool = False) -> None:
    """重算结果先写到临时目录，全部算完再一起换上去：换之前别的进程读到的仍是上一版完整的派生数据。

    换的那一小会儿（逐个文件改名）在 meta 里留 `deriving` 标记；进程在这中间死掉，下次重算从标记的日子起重来。
    incremental 见 `rederive`。
    """
    meta = meta if meta is not None else read_meta(root)
    if incremental and rederive_due(root, meta) is not None:
        # 口径升级还没整条重算：一天都不算，免得新旧口径混在一起（见 `rederive`）；这次下载记下的失败、缺包照常存
        refresh_meta(meta, root)
        return
    interrupted = (meta.get("deriving") or {}).get("since")
    if interrupted:
        since = min(since, str(interrupted)) if since else str(interrupted)
    days = list_days(root)
    info: dict[str, dict] = meta.setdefault("day_info", {})
    for gone in [d for d in info if d not in set(days)]:
        del info[gone]
    pools, fixes = load_pool_snapshots(root), pool_fixes(root)
    start: Optional[int] = None
    for i, day in enumerate(days):
        known = info.get(day)
        if (known is None or (since is not None and day >= since) or bool(known.get("pool")) != (day in pools)
                or known.get("pool_fix") != fixes.get(day) or outdated(day, known, root, full=not incremental)):
            start = i
            break
    if start is not None:
        names = NameHistory.load()
        tmp = panel_dir(root) / DERIVE_TMP
        shutil.rmtree(tmp, ignore_errors=True)
        prev: Optional[dict] = None
        hist = readings.History()
        # 从面板第一天重放，不截一段：近 250 日次数数的是每只股票自己有行情的日子，停牌越久要往回看得越远，截多长都有凑不满的，
        # 往后加一天和整条重算就会算出两个数。重放一天约 9 毫秒
        for day in days[:start]:
            prev = read_day(day, root)
            hist.push(prev)
        fresh: dict[str, dict] = {}
        for day in days[start:]:
            sig = side_sig(day, root)
            data = derive_day(read_day(day, root), prev, names, pools.get(day), load_side(day, root), hist)
            write_day(data, root, base=tmp)
            hist.push(data)
            fresh[day] = {"sha256": hashlib.sha256((tmp / day[:4] / f"{day}.json.gz").read_bytes()).hexdigest(),
                          "rows": len(data["rows"]), "gap": bool(data["gap_before"]), "pool": bool(data["pool"]["available"]),
                          "lb_null": data["market"].get("max_lb") is None, "prev": data["prev_date"] is not None,
                          "v": DERIVE_VERSION, "side": sig, "cap": bool(data["side"]["capital"]),
                          "lhb": bool(data["side"]["lhb"]), "seats": data["side"]["seats"], "minute": data["side"]["minute"] is not None,
                          "theme": data.get("themes") is not None,
                          "theme_exact": bool(data.get("themes")) and not data["themes"]["approx"]}
            if day in fixes:
                fresh[day]["pool_fix"] = fixes[day]
            prev = data
            progress.info["current"] = day
            if len(fresh) % 20 == 0:
                progress.flush()
        meta["deriving"] = {"since": days[start]}
        write_meta(meta, root)
        for day in days[start:]:
            (tmp / day[:4] / f"{day}.json.gz").replace(day_path(day, root))
        info.update(fresh)
        meta.pop("deriving", None)
        shutil.rmtree(tmp, ignore_errors=True)
    refresh_meta(meta, root)


def refresh_meta(meta: dict, root: Optional[Path] = None) -> dict:
    days = list_days(root)
    info: dict[str, dict] = meta.get("day_info", {})
    gaps = [d for d in days if info.get(d, {}).get("gap")]
    pool_days = [d for d in days if info.get(d, {}).get("pool")]
    # 各组从哪天起能用，按算好的日子算，不按磁盘上有的文件算：派生口径升级后等整条重算的那几个小时，
    # 新下载的一天还没算，拿它算起点会把前面的连板数整段判成没有
    ready = ready_days(root, meta)
    lb_days = latest_run(ready, lambda d: not info[d].get("lb_null", True))
    pool_ready = [d for d in ready if info[d].get("pool")]

    def first_with(key: str) -> Optional[str]:
        return next((d for d in ready if info[d].get(key)), None)

    last_gap = gaps[-1] if gaps else None
    chain = [d for d in ready if last_gap is None or d >= last_gap]
    theme_days = [d for d in ready if info[d].get("theme")]
    meta.update({
        "schema": SCHEMA, "source": "通达信盘后包（不复权日线）", "first": days[0] if days else None,
        "last": days[-1] if days else None, "days": len(days), "gaps": gaps, "pool_days": pool_days,
        "built_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "no_package": sorted(d for d in meta.get("no_package", []) if d not in set(days)),
        "columns": {
            "daily": {"start": ready[0] if ready else None, "source": "通达信盘后包 + 自算涨跌停价",
                      "note": "ST 按当日包内简称判；上市交易日数在面板起点之前上市的股票为估算"},
            "prev": {"start": first_with("prev"), "source": "自算", "note": "要用到前一交易日的读数（除权因子、昨日涨停溢价、晋级率、成交额变化）"},
            "lb": {"start": lb_days[0] if lb_days else None, "source": "自算", "note": "连板数从面板起点起数；起点之前延续过来的连板数不全，记为缺数据"},
            "pool": {"start": pool_ready[0] if pool_ready else None, "source": f"本机 {POOL_SNAPSHOT} 定稿快照（东财涨停池 + 同花顺涨停原因）",
                     "days": len(pool_ready), "note": POOL_MISSING + "；只有当日涨停股有值"},
            "cap": {"start": first_with("cap"), "source": "通达信除权除息与股本变迁（历史流通 / 总股本）",
                    "note": "换手率、流通市值、总市值、量比里的换手口径；北交所没有股本记录"},
            "theme": {"start": theme_days[1] if len(theme_days) > 1 else None, "source": "腾讯板块成分（概念 + 申万二级行业）",
                      "exact_from": first_with("theme_exact"), "days": max(len(theme_days) - 1, 0),
                      "note": "使用选股当天或此前最近一次记录的成分。首份快照之前缺成分数据，入池天数和升降等读数从第二个交易日起可用。"},
            "roll": {"start": chain[119] if len(chain) >= 120 else None, "source": "自算",
                     "note": "近 1 年（这只股票自己的 250 个面板日）的涨停次数与封板成功率：不足 250 日时按已有天数算，至少 120 日"},
            "algo": {"start": chain[19] if len(chain) >= 20 else None, "source": "自算",
                     "note": "情绪周期、节奏、趋势状态、开仓打分这类要回看 10–20 个面板日的算法读数"},
        },
    })
    fingerprint = hashlib.sha256()
    for day in days:
        checksum = info.get(day, {}).get("sha256")
        if not checksum:
            checksum = hashlib.sha256(day_path(day, root).read_bytes()).hexdigest()
            if day in info:
                info[day]["sha256"] = checksum
        fingerprint.update(f"{day}/{checksum}".encode())
        for kind in ("minute", "lhb"):
            file = side_store.day_file(kind, day, root)
            if file.is_file():
                fingerprint.update(hashlib.sha256(file.read_bytes()).digest())
    for ref in sorted({str(i["side"][3]) for i in info.values() if len(i.get("side") or []) > 3 and i["side"][3]}):
        member_file = side_store.side_dir(root) / "themes" / f"{ref}.json.gz"
        if member_file.is_file():
            fingerprint.update(hashlib.sha256(member_file.read_bytes()).digest())
    meta["snapshot"] = fingerprint.hexdigest()
    write_meta(meta, root)
    return meta


def update(*, root: Optional[Path] = None, today: Optional[date] = None, incremental: bool = False, **kwargs: Any) -> dict:
    """补到最近交易日。面板还是空的时不知道从哪天起，拒绝并提示先 build。incremental 见 `rederive`。"""
    have = list_days(root)
    if not have:
        raise PanelError("面板还是空的，不知道从哪天补起；先回补一段历史行情（要给起止日期）")
    today = today or datetime.now().date()
    start = date.fromisoformat(have[-1]) + timedelta(days=1)
    if start > today:
        rederive(root=root, incremental=incremental)
        return {"fetched": [], "stopped": None, "status": status(root)}
    return build(start.isoformat(), today.isoformat(), root=root, today=today, action="update", incremental=incremental, **kwargs)


SIDE_COLUMNS = {
    "lhb": {"source": "东财数据中心龙虎榜", "note": "按日回补；没回补到的日子是缺数据"},
    "seat": {"source": "东财数据中心龙虎榜的营业部席位",
             "note": "按席位对照表分类，和复盘页龙虎榜同一张表；没按现在这版对照表分过的日子是缺数据"},
    "minute": {"source": "通达信历史逐笔合成 1 分钟线",
               "note": "只覆盖分钟池（当日或前两个交易日触及过涨停的沪深股票）；从最近的交易日往回补"},
}


def side_days(info: dict[str, dict], ready: list[str]) -> dict[str, list[str]]:
    """按天取的三组旁路数据（上龙虎榜、席位、分钟线）各有哪几天能用。不存进 meta、每次现算：
    数据范围写的起点和天数、预检的逐日核对、引擎用的起点都出自这一份，不会各说各的。"""
    return {"lhb": latest_run(ready, lambda d: info[d].get("lhb")), "minute": latest_run(ready, lambda d: info[d].get("minute")),
            "seat": seat_days(info, ready)}


def status(root: Optional[Path] = None, *, _self_writing: bool = False) -> dict:
    """first / last / days 说的是「已算好、回测能用」的那一段（与 columns 同一口径）；磁盘上有哪些文件看 files。"""
    meta = read_meta(root)
    files = list_days(root)
    ready = ready_days(root, meta)
    from .lab import missing_sessions
    ready_set = set(ready)
    waiting = [d for d in files if d not in ready_set]
    pending: Optional[dict] = None
    due = rederive_due(root, meta)
    info = meta.get("day_info") or {}
    side = side_days(info, ready)
    if waiting:
        pending = {"count": len(waiting), "first": waiting[0], "last": waiting[-1],
                   "reason": ("这些日子的行情已经下载；派生口径升级了，要等整条重算（21:00 夜间补齐）后和前面的日子按新口径一起算，"
                              "算好之前回测不用它们" if due else
                              "这些日子的行情已经下载，派生数据（涨跌停、连板、除权因子等）要等这一轮回补结束后一起算，算好之前回测不用它们")}
    return {
        "snapshot": meta.get("snapshot"), "sessions": ready, "missing_sessions": missing_sessions(ready, root),
        "coverage": {**{k: [d for d in ready if info[d].get(k)] for k in ("pool", "cap", "theme_exact")}, **side},
        "empty": not files, "first": ready[0] if ready else None, "last": ready[-1] if ready else None,
        "days": len(ready), "ready": bool(ready),
        "files": {"first": files[0] if files else None, "last": files[-1] if files else None, "days": len(files)},
        "pending": pending, "updating": None if _self_writing else updating(root, pending),
        "no_package": meta.get("no_package", []), "failed": meta.get("failed", {}),
        "gaps": [d for d in meta.get("gaps", []) if d in ready_set],
        "pool_days": [d for d in meta.get("pool_days", []) if d in ready_set],
        "columns": {**meta.get("columns", {}),
                    **{k: {"start": v[0] if v else None, "days": len(v), **SIDE_COLUMNS[k]} for k, v in side.items()}},
        "built_at": meta.get("built_at"), "source_first_day": SOURCE_FIRST_DAY,
        "rederive_due": due,
        "note": "first / last / days 是已算好、回测能用的连续日期段；files 是磁盘上已下载的范围；pending 是已下载还没算好的日子；"
                "no_package 是源站返回 404 的工作日（节假日，或源站缺包）；gaps 是前收对不上昨收、判为中间缺了交易日的日子",
    }


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="战法面板回补")
    sub = parser.add_subparsers(dest="action", required=True)
    b = sub.add_parser("build")
    b.add_argument("--start", required=True)
    b.add_argument("--end", required=True)
    b.add_argument("--pause", type=float, default=1.5, help="两次下载之间停几秒")
    u = sub.add_parser("update")
    u.add_argument("--pause", type=float, default=1.5)
    sub.add_parser("status")
    sub.add_parser("rederive")
    args = parser.parse_args(argv)
    try:
        if args.action == "build":
            out = build(args.start, args.end, pause=args.pause, log=lambda m: print(m, file=sys.stderr, flush=True))
        elif args.action == "update":
            out = update(pause=args.pause, log=lambda m: print(m, file=sys.stderr, flush=True))
        elif args.action == "rederive":
            rederive(since=SOURCE_FIRST_DAY)
            out = status()
        else:
            out = status()
    except PanelError as exc:
        print(json.dumps({"ok": False, "refused": {"reason": str(exc), "remedy": ""}}, ensure_ascii=False))
        return 2
    print(json.dumps({"ok": True, "result": out}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
