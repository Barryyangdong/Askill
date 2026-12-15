"""市盈率（TTM）、市净率：腾讯批量行情（仓库现有的 `sources.tencent.tencent_quotes`，条件筛选页用的同一个源）。

落盘 `<side>/valuation/<年>/<行情日>.json.gz`：{"date", "fetched_at", "source", "items": {代码: [市盈率TTM, 市净率, 现价, 总股本万股]}}。
行情日取腾讯给的成交时间里的日期（收盘后取到的就是当天收盘）。腾讯把空值写成 0：市盈率、市净率的 0 记为缺数据；
市盈率为负是亏损，是真实的值。

只有取过快照的那些日子是腾讯的原值。其他日期只沿用当日以前的最近一份快照，假设每股收益和每股净资产不变：
    读数(T) = 快照读数 × (T 日收盘价 × T 日总股本) ÷ (快照现价 × 快照总股本)
总股本来自面板（股本变迁），送转、增发后每股摊薄也跟着换算；股本缺记录（北交所）时只按价格比回推。
无法反映快照以后的财报变化，首份快照前的历史均记作缺数据。
"""
from __future__ import annotations

import time
from bisect import bisect_right
from collections import Counter, OrderedDict
from pathlib import Path
from typing import Any, Callable, Mapping, Optional

from backtest.tactics.sources import store

KIND = "valuation"
SOURCE = "腾讯行情"
CHUNK = 60
MIN_SHARE = 0.5          # 一次取到的只数少于面板股票数的这个比例，不存（残缺）


def _num(value: Any, zero_missing: bool = True) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        return None
    if zero_missing and value == 0:
        return None
    return float(value)


def _tencent(queries: list[str]) -> dict[str, dict]:
    store.use_scripts()
    from sources.tencent import tencent_quotes
    return tencent_quotes(queries)


def fetch(codes: list[tuple[str, str]], *, root: Optional[Path] = None,
          quotes: Callable[[list[str]], dict[str, dict]] = _tencent, pause: float = 0.05) -> dict:
    """codes：[(代码, 市场 sh/sz/bj)]。取一轮全市场快照并落盘。→ {"date", "count", "failed"}；取不到足够的只数抛 RuntimeError。"""
    got: dict[str, dict] = {}
    failed = 0
    for i in range(0, len(codes), CHUNK):
        chunk = codes[i:i + CHUNK]
        queries = [f"{mkt}{code}" for code, mkt in chunk]
        rows: Optional[dict] = None
        for attempt in range(2):
            try:
                rows = quotes(queries)
                break
            except Exception:  # noqa: BLE001 - 网络问题重试一次
                if attempt == 0:
                    time.sleep(pause * 10)
        if rows is None:
            failed += len(chunk)
            continue
        for (code, _mkt), query in zip(chunk, queries):
            q = rows.get(query)
            if isinstance(q, dict):
                got[code] = q
        if pause:
            time.sleep(pause)
    if len(got) < max(1, int(len(codes) * MIN_SHARE)):
        raise RuntimeError(f"腾讯行情只取到 {len(got)} / {len(codes)} 只")
    days = Counter(str(q.get("quote_time") or "")[:8] for q in got.values())
    stamp = days.most_common(1)[0][0]
    if len(stamp) != 8 or not stamp.isdigit():
        raise RuntimeError("腾讯行情没有可认的成交日期")
    day = f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:]}"
    from backtest.tactics.sources import capital as capital_src
    cap = capital_src.Capital.load(root)
    items: dict[str, list] = {}
    for code, q in got.items():
        price = _num(q.get("price"))
        if price is None or str(q.get("quote_time") or "")[:8] != stamp:
            continue
        _fs, ts = cap.shares(code, day) if cap else (None, None)
        items[code] = [_num(q.get("pe_ttm")), _num(q.get("pb")), price, ts]
    store.write_json(store.day_file(KIND, day, root), {
        "date": day, "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%S"), "source": SOURCE, "items": items})
    return {"date": day, "count": len(items), "failed": failed}


class Valuation:
    """按快照回推某天的市盈率 / 市净率。"""

    def __init__(self, root: Optional[Path] = None, days: Optional[list[str]] = None):
        self.root = root
        self.days = sorted(days if days is not None else store.list_days(KIND, root))
        self.ref_day: Optional[str] = self.days[-1] if self.days else None
        self._cache: "OrderedDict[str, dict]" = OrderedDict()

    def __bool__(self) -> bool:
        return bool(self.days)

    def _items(self, day: str) -> dict:
        if day not in self._cache:
            data = store.read_day(KIND, day, self.root) or {}
            self._cache[day] = data.get("items") or {}
            while len(self._cache) > 4:
                self._cache.popitem(last=False)
        self._cache.move_to_end(day)
        return self._cache[day]

    def basis(self, day: str) -> Optional[str]:
        """只可取不晚于估值日的快照，追加未来行情不能影响先前取值。"""
        i = bisect_right(self.days, day)
        return self.days[i - 1] if i else None

    def value(self, ind: str, code: str, day: str, row: Mapping[str, Any]) -> Optional[float]:
        snap = self.basis(day)
        if snap is None:
            return None
        item = self._items(snap).get(code)
        if not item:
            return None
        base = item[0] if ind == "pe_ttm" else item[1]
        price, ts_snap = item[2], item[3]
        close = row.get("c")
        if base is None or not price or not close:
            return None
        if snap == day:
            return base * close / price
        ts = row.get("ts")
        if ts and ts_snap:
            return base * (close * ts) / (price * ts_snap)
        return base * close / price

    def missing_reason(self, ind: str, code: str, day: str) -> str:
        snap = self.basis(day)
        if snap is None:
            return f"{day} 及以前无可用估值快照"
        item = self._items(snap).get(code)
        what = "市盈率(TTM)" if ind == "pe_ttm" else "市净率"
        if not item:
            return f"{snap} 的腾讯行情里没有这只股票"
        return f"{snap} 的腾讯行情里这只股票没有{what}（源站写成空或 0）"


def ensure(codes: list[tuple[str, str]], need_day: str, *, root: Optional[Path] = None,
           fetcher: Callable[..., dict] = fetch) -> dict:
    """本机最近一份快照早于 need_day（面板最后一天）就取一轮新的。→ {"fetched": bool, "date": 用的快照日, "error"}。"""
    have = store.list_days(KIND, root)
    if have and have[-1] >= need_day:
        return {"fetched": False, "date": have[-1], "error": None}
    try:
        out = fetcher(codes, root=root)
        return {"fetched": True, "date": out["date"], "error": None}
    except Exception as exc:  # noqa: BLE001 - 取不到：用以前存下的（如果有）
        return {"fetched": False, "date": have[-1] if have else None, "error": f"{type(exc).__name__}: {exc}"[:160]}
