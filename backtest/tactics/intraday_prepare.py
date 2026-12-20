"""分时模式的增量行情准备。只保存行情与当时可见的公开分类。

历史逐笔通过分钟线模块取数，新增缓存与原生分钟池隔离。同花顺只取信号日
之前的涨停原因，行业用上个月最后一个交易日截面，不用现在的分类回填历史。
失败不写空表，同样的任务可以再次运行，续补未成功的日期或股票。
"""
from __future__ import annotations

import json
import math
import threading
import time
from bisect import bisect_left
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory

from backtest.tactics import columnar, limits
from backtest.tactics.intraday_feed import CHINA
from backtest.tactics.sources import minute, store, tdx

WORKERS = 4
PREPARE_SECONDS = 3300  # 为最后的模拟和报告留出时间
MAX_FAILURES = 3


class _DateUnavailable(ValueError):
    """涨停揭秘端点不再接收该历史日期。"""


def _cached(kind: str, day: str) -> dict:
    row = store.read_day("intraday/" + kind, day)
    return row["data"] if row and row.get("day") == day and isinstance(row.get("data"), dict) else {}


def _save(kind: str, day: str, data: dict, source: str) -> dict:
    if not data:
        return {}
    with store.locked("intraday-" + kind):
        current = _cached(kind, day)
        # 另一个进程刚写完的记录优先，保留既有的行情。
        merged = {**data, **current} if kind == "bars" else current or data
        if merged != current:
            store.write_json(store.day_file("intraday/" + kind, day), dict(day=day, data=merged, source=source))
        return merged


def _industry(day: str) -> dict[str, str]:
    """读取登记端点的原始行，以限定分类体系及其发布日期。"""
    store.use_scripts()
    from sources._http import capture
    from sources.review_industry_members import industry_members

    with TemporaryDirectory() as temp, capture(temp, "baostock", "cn_review_industry_members"):
        response = industry_members(day=day)
        if response["day"] != day:
            return {}
        rows = json.loads((Path(temp) / response["raw"]).read_bytes())
    result: dict[str, str] = {}
    for r in rows:
        market, _, code = str(r.get("code") or "").partition(".")
        label = str(r.get("industry") or "").strip()
        published = str(r.get("updateDate") or "")
        if (market in ("sh", "sz") and limits.is_stock(market, code) and r.get("industryClassification") == "证监会行业分类"
                and len(label) >= 3 and published and date.fromisoformat(published) <= date.fromisoformat(day)):
            result[code] = label[:3]
    return result


def _reasons(day: str) -> dict[str, str]:
    """端点的简表省略了日期、总数。对原始信封核日期，超过一页改用同一端点的完整分页。"""
    store.use_scripts()
    from sources._http import capture
    from sources.limit_pools import ths_rows
    from sources.ths import ths_limit_up_pool

    d8 = day.replace("-", "")
    with TemporaryDirectory() as temp, capture(temp, "ths", "ths_limit_up_pool") as cap:
        simple = ths_limit_up_pool(date=d8)
        if not cap.last_raw_ref:
            return {}
        envelope = json.loads((Path(temp) / cap.last_raw_ref).read_bytes())
    data = envelope.get("data") or {}
    if envelope.get("status_code") == -1 and "date" in str(envelope.get("status_msg", "")):
        raise _DateUnavailable(day)
    if not simple or envelope.get("status_code") != 0 or str(data.get("date")) != d8:
        return {}
    rows = data["info"]
    if len(simple) != int(data["page"]["total"]):
        rows = ths_rows("zt", d8)
    result: dict[str, str] = {}
    for row in rows:
        code = str(row.get("code") or "")
        ts = row.get("first_limit_up_time") or row.get("last_limit_up_time")
        if ts and datetime.fromtimestamp(int(ts), CHINA).date().isoformat() != day:
            return {}
        if ts and limits.board_of(code) in ("main", "gem", "star"):
            result[code] = str(row.get("reason_type") or "").strip()
    return result if any(result.values()) else {}


def _older_reasons(s: columnar.Store, day: str) -> dict[str, str]:
    """同花顺强势股包含 ST、非涨停等。只采信价格、日期和日线均可核对的沪深涨停。"""
    store.use_scripts()
    from sources.ths import ths_hot_reason
    i = s.day_at[day]
    result: dict[str, str] = {}
    for r in ths_hot_reason(date=day):
        if r.get("date") != day:
            return {}
        code = str(r.get("code") or "")
        j = s.code_at.get(code)
        if j is None or not s.present[i, j] or limits.board_of(code) not in ("main", "gem", "star"):
            continue
        if (s.getters["zt"](i, j) and not s.getters["st"](i, j)
                and abs(float(r.get("close") or 0) - s.getters["c"](i, j)) <= 0.005):
            result[code] = str(r.get("reason") or "").strip()
    return result if any(result.values()) else {}


class _Batch:
    """一次准备任务复用通达信连接。连续连接失败后，其余交易日只查缓存。"""

    def __init__(self) -> None:
        self.pool = ThreadPoolExecutor(max_workers=WORKERS)
        self.thread = threading.local()
        self.deadline = time.monotonic() + PREPARE_SECONDS
        self.failures = 0
        self.warnings: list[str] = []

    def available(self) -> bool:
        if time.monotonic() >= self.deadline:
            if "准备时间已到，保留进度，可再次补齐" not in self.warnings:
                self.warnings.append("准备时间已到，保留进度，可再次补齐")
            return False
        return self.failures < MAX_FAILURES

    def ticks(self, day: str, code: str, slot: int) -> list | None:
        try:
            if getattr(self.thread, "client", None) is None:
                self.thread.client = tdx.connect(slot % WORKERS * 3 + self.failures)
            return minute.fetch_ticks(self.thread.client, code, day)
        except Exception:  # 连接异常时下次改连其它行情服务器，避免无限重试
            self.thread.client = None
            return None


@lru_cache(maxsize=1)
def _batch(s: columnar.Store) -> _Batch:
    return _Batch()


def _checked(s: columnar.Store, day: str, code: str, ticks: list) -> dict | None:
    """历史分笔不带日期，按日线开收、价格边界、成交量交叉核对。"""
    i, j = s.day_at[day], s.code_at[code]
    get = lambda key: s.getters[key](i, j)
    op, high, low, close, vol = (get(k) for k in ("o", "h", "l", "c", "vol"))
    ticks = [t for t in ticks if 925 <= t[0] <= 1500]
    if not ticks or ticks[0][0] != 925 or not vol:
        return None
    if abs(ticks[0][1] - op) > 0.005 or abs(ticks[-1][1] - close) > 0.005:
        return None
    last = 925
    for stamp, px, qty in ticks:
        if stamp < last or not low - 0.005 <= px <= high + 0.005 or not math.isfinite(qty) or qty < 0:
            return None
        last = stamp
    bars, _, _ = minute.build_code(ticks, get("up"), vol)
    return bars if bars and bars.get("auc") else None


def fill_minutes(s: columnar.Store, d: str, codes: list[str]) -> dict[str, dict]:
    """只补本次需要、日线正常且尚未缓存的沪深股票。失败项留空交给上层记录缺口。"""
    if not codes or d not in s.day_at:
        return {}
    i = s.day_at[d]
    requested = sorted({code for code in codes if code in s.code_at and limits.board_of(code) in ("main", "gem", "star")
                        and s.present[i, s.code_at[code]] and not s.getters["halt"](i, s.code_at[code])})
    existing = _cached("bars", d)
    result = {code: existing[code] for code in requested if code in existing}
    missing = [code for code in requested if code not in result]
    if not missing:
        return result
    batch = _batch(s)
    added: dict[str, dict] = {}
    for start in range(0, len(missing), WORKERS):
        if not batch.available():
            break
        pending = [(code, batch.pool.submit(batch.ticks, d, code, slot))
                   for slot, code in enumerate(missing[start:start + WORKERS])]
        for code, future in pending:
            ticks = future.result()
            if ticks is None:
                batch.failures += 1
            else:
                # 服务器成功返回空列表可能只是某只股票已无历史逐笔，
                # 不可因此停掉后续所有日期的下载。
                batch.failures = 0
                if not ticks:
                    continue
                bars = _checked(s, d, code, ticks)
                if bars:
                    added[code] = bars
        if batch.failures >= MAX_FAILURES:
            batch.warnings.append("历史逐笔连续取数失败，本次暂停联网补分时")
    if added:
        try:
            saved = _save("bars", d, added, "通达信历史逐笔合成 1 分钟线")
            result.update({code: saved[code] for code in added})
        except (OSError, store.Busy):
            batch.warnings.append("分时缓存写入失败，请稍后重新补齐")
    return result


def prepare_context(s: columnar.Store, days: list[str], warnings: list[str], latest_only: bool = False) -> None:
    """只请求当日决策前可见的行业和题材，优先补最近的交易日。"""
    if not days:
        return
    batch = _batch(s)
    batch.warnings = warnings
    reasons, industry = set(), set()
    window = 1 if latest_only else 45
    for d in [max(days)] if latest_only else days:
        i = bisect_left(s.days, d)
        reasons.update(s.days[max(0, i - window):i])
        if i < window and "前置交易日不足，部分题材无法补齐" not in warnings:
            warnings.append("前置交易日不足，部分题材无法补齐")
        month_start = date.fromisoformat(d).replace(day=1).isoformat()
        prev = bisect_left(s.days, month_start) - 1
        if prev >= 0:
            industry.add(s.days[prev])
        elif "缺上月交易日，无法补齐行业截面" not in warnings:
            warnings.append("缺上月交易日，无法补齐行业截面")

    for kind, requested, label, source in [
        ("industry", industry, "行业截面", "cn_review_industry_members"),
        ("reasons", reasons, "涨停原因", "ths_limit_up_pool"),
    ]:
        todo = sorted((d for d in requested if not _cached(kind, d)), reverse=True)
        failures = 0
        left = len(todo)
        for d in todo:
            if failures >= MAX_FAILURES or not batch.available():
                break
            try:
                actual = source
                try:
                    data = _industry(d) if kind == "industry" else _reasons(d)
                except _DateUnavailable:
                    data, actual = _older_reasons(s, d), "ths_hot_reason"
                if not data or (kind == "industry" and len(data) < 4500):
                    failures += 1
                    continue
                _save(kind, d, data, actual)
                failures = 0
                left -= 1
            except Exception:  # 取数失败或校验未通过，保留原有缓存
                failures += 1
        if left:
            warnings.append(f"仍缺 {left} 份{label}，可再次补齐")
