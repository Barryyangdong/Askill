"""战法回测用的全市场日线面板。

每个交易日一份 `<数据根>/tactics/panel/<年>/<日期>.json.gz`，外加 `meta.json`。数据根沿用产品约定：
环境变量 VRA_DATA_ROOT，否则仓库下的 `.local/`（已被 git 忽略）。

- 行情来自通达信盘后包（`sources.astock_ported.tdx_daily_package`，不复权价，前收是交易所的除权参考价）。
- 涨跌停价、涨停 / 炸板 / 一字 / 跌停、连板数、大盘层读数都在这里由日线自算（口径见 limits.py 与 CONTRACT.md）。
- 首封时间、封单、开板次数、换手、流通市值、涨停原因只在本机有 `cn_shortline_board_ladder` 定稿快照的日子合并，
  其余日子为 null，原因写在当日文件的 `pool.reason` 与 meta。
- 面板是一条不断的链：只能从已有范围向两头接着补，中间下载失败就停，不留洞。

    python -m backtest.tactics.panel build --start 2026-09-01 --end 2026-12-02
    python -m backtest.tactics.panel update
    python -m backtest.tactics.panel status
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import statistics
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterator, Optional

from backtest.tactics.limits import (EPS, NameHistory, board_of, day_flags, is_stock, limit_band, limit_prices,
                                     name_is_st)

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA = 1
SOURCE_FIRST_DAY = "2022-01-04"       # 盘后包实测最早可取的交易日（astock_ported.tdx_daily_package 的说明）
RAW_COLS = ["code", "name", "mkt", "pc", "o", "h", "l", "c", "vol", "amt"]
COLS = RAW_COLS + ["board", "halt", "st", "nolimit", "up", "dn", "zt", "touch", "zb", "yz", "dt", "touch_dt",
                   "streak", "seen", "lb", "xr", "ld", "ld_approx",
                   "first_seal", "seal_fund", "broken_times", "turnover", "float_cap", "tags"]
POOL_COLS = ["first_seal", "seal_fund", "broken_times", "turnover", "float_cap", "tags"]
INDEX_KEY = "sh000001"
GAP_SHARE = 0.2                       # 前收对不上昨收的股票超过这个比例，判为中间缺了交易日
TAIL_DAYS = 4                         # 距今这么多个自然日内的 404 不记成「非交易日」，下次还会再试
KNOWN = 10 ** 6                       # seen 的取值：链内才上市的股票，连板数不受链起点影响
POOL_SNAPSHOT = "cn_shortline_board_ladder"
POOL_MISSING = "本机没有这一天的涨停池定稿快照（东财涨停池只留约一个月，更早的日子取不回来）"


class NoPackage(Exception):
    """源站没有这一天的盘后包（404）：非交易日、尚未发布或早于保留范围。"""


class PanelError(ValueError):
    """面板请求不成立（未来日期、非交易日、区间不对）。"""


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


def write_day(data: dict, root: Optional[Path] = None) -> None:
    path = day_path(data["date"], root)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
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
            if fetched[:10] < day:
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
               pool: Optional[dict[str, dict]] = None) -> dict:
    """由原始行（raw_day 的输出或已派生过的文件）和前一个面板日算出当日完整面板。

    prev 为 None = 链的起点：除权因子未知、连板数只能从这一天起数。只读 prev，不读任何更晚的数据。
    """
    names = names or NameHistory.load()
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
        halt = vol == 0 or o <= 0
        st = name_is_st(name)
        listed = names.listed(code)
        ld, ld_approx = _listing_day(code, name, day, listed, p, chain_start)
        try:
            band = limit_band(code, day, st, ld if ld <= 5 else None, listed or day) if pc > 0 else None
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
        rows.append([code, name, mkt, pc, o, h, low, c, vol, amt, board_of(code), halt, st, band is None, up, dn,
                     flags["zt"], flags["touch"], flags["zb"], flags["yz"], flags["dt"], flags["touch_dt"],
                     streak, seen, lb, xr, ld, ld_approx] + [extra.get(k) for k in POOL_COLS])

    out = {"schema": SCHEMA, "date": day, "source": raw.get("source", "tdx_daily_package"), "derived": True,
           "prev_date": None if chain_start or prev is None else prev["date"], "chain_index": chain_index,
           "gap_before": gap_before, "index": raw.get("index") or {},
           "pool": {"available": bool(pool), "source": f"{POOL_SNAPSHOT} 定稿快照" if pool else None,
                    "reason": None if pool else POOL_MISSING},
           "cols": COLS, "rows": rows}
    out["market"] = market_readings(out, None if chain_start else prev)
    return out


def market_readings(day: dict, prev: Optional[dict]) -> dict:
    """大盘层读数。口径沿用 scripts/build_market_history.py：涨停、炸板、连板不含 ST 与不设涨跌幅的新股；跌停含 ST。"""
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
          log: Callable[[str], None] = lambda _msg: None, sleep: Callable[[float], None] = time.sleep) -> dict:
    """回补 [start, end]。已有的日子不重下；失败的日子下次再跑会重试（断点续传）。

    面板必须是一条不断的链：请求的区间会自动接到已有范围上；任何一天下载失败就停在那一天，不跳过。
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
    have = list_days(root)
    if have:
        have_first, have_last = date.fromisoformat(have[0]), date.fromisoformat(have[-1])
        if last < have_first:
            last = have_first - timedelta(days=1)
        if first > have_last:
            first = have_last + timedelta(days=1)
    meta = read_meta(root)
    skip = set(have) | set(meta["no_package"])
    todo = [d for d in _weekdays(first, last) if d not in skip]
    # 向后接的按日期升序取、向前接的按降序取：中途失败时，已存下的部分仍与已有范围相连
    forward = [d for d in todo if not have or d > have[0]]
    backward = [d for d in reversed(todo) if have and d < have[0]]
    fetched: list[str] = []
    stopped: Optional[dict] = None
    for order in (forward, backward):
        for day in order:
            error: Optional[str] = None
            for attempt in range(retries):
                try:
                    write_day(raw_day(day, fetcher(day)), root)
                    fetched.append(day)
                    meta["failed"].pop(day, None)
                    error = None
                    log(f"{day} 已取")
                    break
                except NoPackage:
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
    rederive(root=root, meta=meta, since=min(fetched) if fetched else None)
    return {"fetched": fetched, "stopped": stopped, "status": status(root)}


def rederive(*, root: Optional[Path] = None, meta: Optional[dict] = None, since: Optional[str] = None) -> None:
    """从第一个需要重算的日子起按日期顺序重算派生列，并刷新 meta。

    需要重算：还没派生过、日期不早于 since、或这一天的涨停池快照从无到有（或反过来）。它之后的日子全部跟着重算。
    """
    meta = meta if meta is not None else read_meta(root)
    days = list_days(root)
    info: dict[str, dict] = meta.setdefault("day_info", {})
    for gone in [d for d in info if d not in set(days)]:
        del info[gone]
    pools = load_pool_snapshots(root)
    start: Optional[int] = None
    for i, day in enumerate(days):
        known = info.get(day)
        if known is None or (since is not None and day >= since) or bool(known.get("pool")) != (day in pools):
            start = i
            break
    if start is not None:
        names = NameHistory.load()
        prev: Optional[dict] = read_day(days[start - 1], root) if start > 0 else None
        for day in days[start:]:
            data = derive_day(read_day(day, root), prev, names, pools.get(day))
            write_day(data, root)
            info[day] = {"gap": bool(data["gap_before"]), "pool": bool(data["pool"]["available"]),
                         "lb_null": data["market"].get("max_lb") is None, "prev": data["prev_date"] is not None}
            prev = data
    refresh_meta(meta, root)


def refresh_meta(meta: dict, root: Optional[Path] = None) -> dict:
    days = list_days(root)
    info: dict[str, dict] = meta.get("day_info", {})
    gaps = [d for d in days if info.get(d, {}).get("gap")]
    pool_days = [d for d in days if info.get(d, {}).get("pool")]
    lb_bad = [d for d in days if info.get(d, {}).get("lb_null", True)]
    later = [d for d in days if not lb_bad or d > lb_bad[-1]]
    lb_from = later[0] if later else None
    prev_days = [d for d in days if info.get(d, {}).get("prev")]
    prev_from = prev_days[0] if prev_days else None
    meta.update({
        "schema": SCHEMA, "source": "通达信盘后包（不复权日线）", "first": days[0] if days else None,
        "last": days[-1] if days else None, "days": len(days), "gaps": gaps, "pool_days": pool_days,
        "built_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "no_package": sorted(d for d in meta.get("no_package", []) if d not in set(days)),
        "columns": {
            "daily": {"start": days[0] if days else None, "source": "通达信盘后包 + 自算涨跌停价",
                      "note": "ST 按当日包内简称判；上市交易日数在面板起点之前上市的股票为估算"},
            "prev": {"start": prev_from, "source": "自算", "note": "要用到前一交易日的读数（除权因子、昨日涨停溢价、晋级率、成交额变化）"},
            "lb": {"start": lb_from, "source": "自算", "note": "连板数从面板起点起数；起点之前延续过来的连板数不全，记为缺数据"},
            "pool": {"start": pool_days[0] if pool_days else None, "source": f"本机 {POOL_SNAPSHOT} 定稿快照（东财涨停池 + 同花顺涨停原因）",
                     "days": len(pool_days), "note": POOL_MISSING + "；只有当日涨停股有值"},
        },
    })
    write_meta(meta, root)
    return meta


def update(*, root: Optional[Path] = None, today: Optional[date] = None, **kwargs: Any) -> dict:
    """补到最近交易日。面板还是空的时不知道从哪天起，拒绝并提示先 build。"""
    have = list_days(root)
    if not have:
        raise PanelError("面板还是空的，先用 build --start --end 回补一段历史")
    today = today or datetime.now().date()
    start = date.fromisoformat(have[-1]) + timedelta(days=1)
    if start > today:
        rederive(root=root)
        return {"fetched": [], "stopped": None, "status": status(root)}
    return build(start.isoformat(), today.isoformat(), root=root, today=today, **kwargs)


def status(root: Optional[Path] = None) -> dict:
    meta = read_meta(root)
    days = list_days(root)
    return {
        "empty": not days, "first": days[0] if days else None, "last": days[-1] if days else None,
        "days": len(days), "no_package": meta.get("no_package", []), "failed": meta.get("failed", {}),
        "gaps": meta.get("gaps", []), "pool_days": meta.get("pool_days", []), "columns": meta.get("columns", {}),
        "built_at": meta.get("built_at"), "source_first_day": SOURCE_FIRST_DAY,
        "note": "no_package 是源站返回 404 的工作日（节假日，或源站缺包）；gaps 是前收对不上昨收、判为中间缺了交易日的日子",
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
        print(json.dumps({"ok": False, "refused": {"reason": str(exc)}}, ensure_ascii=False))
        return 2
    print(json.dumps({"ok": True, "result": out}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
