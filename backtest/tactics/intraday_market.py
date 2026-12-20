"""分时模式的行情边界。历史只读取行情面板与旁路行情缓存，实时只在内存中附加一行。"""

from datetime import date
from bisect import bisect_left
from typing import Any

import numpy as np

from .sources import store
from .intraday_themes import classify
from .intraday_prepare import _cached as saved


def _market_arrays(s):
    """缺龙虎榜的交易日会让整列改用字典编码。只解码这一列，不改共享面板。"""
    if "lhb" in s.a:
        return s.a
    flags = np.full(s.present.shape, -1, dtype=np.int8)
    if "lhb" in s.all:
        # 字典下标 0 也可能代表 True。-1 保留为未知，不能当作未上榜。
        for index, value in enumerate(s.values["lhb"]):
            if type(value) is not bool:
                raise ValueError("龙虎榜记录格式异常，请检查历史行情")
            flags[s.all["lhb"] == index] = int(value)
    return {**s.a, "lhb": flags}


class Market:
    def __init__(self, s, prepare=False):
        self.store = s
        self.days = list(s.days)
        self.day_at = dict(s.day_at)
        self.codes = s.codes
        self.code_at = s.code_at
        self.present = s.present
        self.history = _market_arrays(s)
        self.a = self.history
        self.bse = s.value_at["board"].get('"bse"', -999)
        self.side = list(s.side)
        self.snapshots = store.list_days("intraday/industry")
        self.live = None
        self.preparing = prepare
        self.coverage_gaps: set[str] = set()
        self.theme_cache: dict[str, dict] = {}
        self.industry_cache: dict[str, np.ndarray] = {}
        self.warnings: list[str] = []
        self.current = None
        self.supplement: dict = {}
        self.minute_day: Any = None

    def attach(self, live):
        """把当日列接在最近 65 日后面，源面板始终保持只读。"""
        end = bisect_left(self.store.days, live.day)
        if end < 65:
            raise ValueError("盘中计算缺少历史交易日")
        past = slice(end - 65, end)
        self.live = live
        keys = ("c", "pc", "h", "l", "amt", "o", "zt", "zb", "touch", "lb", "lhb", "st", "halt", "board", "ld", "mfs")
        a = {
            k: np.vstack((self.history[k][past], np.zeros((1, len(self.codes)), dtype=self.history[k].dtype)))
            for k in keys
        }
        p = np.vstack((self.store.present[past], np.zeros((1, len(self.codes)), dtype=bool)))
        self.days = self.store.days[past] + [live.day]
        self.day_at = {d: i for i, d in enumerate(self.days)}
        self.side = self.store.side[past] + [{"xdiv": {}}]
        self.a = a
        self.present = p
        for k, b in live.quotes.items():
            if k not in self.code_at:
                continue
            j = self.code_at[k]
            p[-1, j] = True
            for col in ("o", "pc", "st", "halt"):
                a[col][-1, j] = b[col]
            a["board"][-1, j] = a["board"][-2, j]
            a["mfs"][-1, j] = b.get("mfs") or 0
        self.current = None

    def quote(self, d, k):
        if self.live and self.live.day == d:
            return self.live.quotes.get(k, {})
        i = self.store.day_at[d]
        j = self.code_at[k]
        if not self.store.present[i, j]:
            return {}
        return {
            c: self.store.getters[c](i, j)
            for c in ("name", "o", "c", "pc", "halt", "st", "board", "up", "dn", "zt", "xr")
        }

    def minutes(self, d, codes):
        if self.live and self.live.day == d:
            # 仅补充已触板标的的首次触板时刻，初筛名单不会因当日最高价改变。
            hit = {
                k
                for k, b in self.live.quotes.items()
                if b.get("touch") and k in self.code_at and b.get("board") != "bse" and not b["st"]
            }
            rows = self.live.minutes(codes | hit)
            if not hit <= set(rows):
                self.warnings.append("部分触板时间缺失，板块共振统计不完整")
            for k in hit:
                self.a["mfs"][-1, self.code_at[k]] = rows.get(k, {}).get("mfs") or 0
            return rows
        if self.current != d:
            self.current = d
            self.supplement = saved("bars", d)
            self.minute_day = self.store.minute(d) or {}
        rows = {}
        for k in codes:
            bar = self.minute_day.get(k)
            rows[k] = bar if bar and bar.get("auc") else self.supplement.get(k)
        if self.preparing:
            from .intraday_prepare import fill_minutes

            rows.update(fill_minutes(self.store, d, [k for k, v in rows.items() if not v]))
        return rows

    def industry(self, d):
        prior = max((x for x in self.snapshots if x < d), default="")
        if not prior or (date.fromisoformat(d) - date.fromisoformat(prior)).days > 50:
            self.warnings.append("部分日期缺少有效的事前行业截面，已停用相关排名")
            return "", np.full(len(self.codes), "")
        if prior not in self.industry_cache:
            rows = saved("industry", prior)
            if not rows:
                self.warnings.append("行业截面无法读取，已停用相关排名")
            self.industry_cache[prior] = np.array([rows.get(k, "") for k in self.codes])
        return prior, self.industry_cache[prior]

    def themes(self, d):
        if d not in self.theme_cache:
            rows = saved("reasons", d)
            if not rows:
                self.coverage_gaps.add(d)
            self.theme_cache[d] = classify(rows)
        return self.theme_cache[d]
