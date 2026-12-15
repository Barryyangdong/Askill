"""引擎在数组上算的那一部分：每天的行情是「交易日 × 股票」的数组（columnar.py），全市场一次算完。

- `History`：每只股票的累计复权因子和复权历史。因子逐日在数组上推进；某一只的历史用到时才拼出来。
- `Vector`：`Engine` 的基类，只管「一条个股条件在全市场上的结果」和排序读数。
  每条条件给出三种状态：确定满足 / 缺数据 / 确定不满足。带求和的指标（均线偏离、量比）在数组上求和的先后顺序
  和逐只算的不同，结果可能差在最后几位，所以比较时留一点余量，夹在中间的算「拿不准」，由 `Engine.screen` 逐只判定。
  没有在数组上实现的指标（题材位置这类）同样逐只判定。
"""
from __future__ import annotations

import random
from typing import TYPE_CHECKING, Any, Optional

import numpy as np

from backtest.tactics import extras
from backtest.tactics.columnar import NULL_INT, NotTyped, Store
from backtest.tactics.limits import EPS
from backtest.tactics.panel import KNOWN

if TYPE_CHECKING:
    from backtest.tactics.engine import Compiled, DayCtx

MARGIN = 1e-9
ROLL_MIN_DAYS = 120
PERM_HEAD = 64
BOOL_INDS = ("zt", "zb", "yz", "dt", "touch_dt", "st")
NUM_OPS = ("is", "in", "not_in", "between", ">=", "<=", ">", "<")
_PERM: dict[tuple[str, int], list[int]] = {}


def shuffled_head(day: str, n: int) -> list[int]:
    """`random.Random(day).shuffle(长度 n 的列表)` 之后排在最前面的 PERM_HEAD 个原下标。
    洗牌只按位置交换，结果只取决于（日期, 长度），和列表里放的是什么无关：算一次记住，各次回测共用。"""
    key = (day, n)
    hit = _PERM.get(key)
    if hit is None:
        order = list(range(n))
        random.Random(day).shuffle(order)
        if len(_PERM) > 200_000:
            _PERM.clear()
        hit = _PERM[key] = order[:PERM_HEAD]
    return hit


class History:
    """每只股票到当天为止的复权历史。`get(code)` 给出 [(第几个喂入日, 复权收盘, 复权开盘或 None, 是否涨停, 复权成交量)]，
    最多 `limit` 条，遇到面板缺口（xr 为空）从那天重新起算。几个引擎可以共用一份（对照支路、同一账户里的多条战法）：
    把 `hist`、`cum` 指到同一个对象上，喂行情的那个引擎（owner）负责推进。"""

    def __init__(self, owner: Any):
        self.e = owner
        self.s: Store = None                              # type: ignore[assignment]  # 第一天喂进来时接上
        self.d0 = -1
        self.started: Optional[np.ndarray] = None
        self.cum_now: np.ndarray = None                   # type: ignore[assignment]
        self.run: np.ndarray = None                       # type: ignore[assignment]
        self.clear_at: np.ndarray = None                  # type: ignore[assignment]
        self.cum_rows: list[np.ndarray] = []
        self.ztcs: list[np.ndarray] = []
        self._adj: dict[tuple[str, int], np.ndarray] = {}
        self._cache: dict[str, Optional[list]] = {}
        self._at = -1

    @property
    def limit(self) -> int:
        return self.e.history_limit

    def attach(self, store: Store, d: int) -> None:
        self.s, self.d0 = store, d
        S = len(store.codes)
        self.started = np.zeros(S, dtype=np.bool_)
        self.cum_now = np.ones(S, dtype=np.float64)
        self.run = np.zeros(S, dtype=np.int32)
        self.clear_at = np.full(S, -1, dtype=np.int32)

    def advance(self, d: int, idx: int) -> None:
        """把累计复权因子推进到第 idx 个喂入日：新出现的股票从 1 起，xr 为空（缺口）重置成 1，其余连乘。"""
        s = self.s
        p = s.present[d]
        x = s.a["xr"][d]
        started = self.started
        assert started is not None
        new = p & ~started
        nul = p & np.isnan(x)
        self.cum_now[new] = 1.0
        started |= p
        self.cum_now[nul] = 1.0
        mul = p & ~nul
        np.multiply(self.cum_now, x, out=self.cum_now, where=mul)
        self.run = np.where(p, np.where(nul | new, 1, self.run + 1), 0).astype(np.int32)
        self.clear_at[nul] = idx
        self.cum_rows.append(self.cum_now.copy())
        today = (p & (s.a["zt"][d] != 0)).astype(np.int32)
        self.ztcs.append(today if not self.ztcs else self.ztcs[-1] + today)
        self._adj = {}

    def adj(self, what: str, i: int) -> np.ndarray:
        """第 i 个喂入日的复权收盘（c）/ 开盘（o，没有开盘价是 NaN）/ 成交量（v），整行。"""
        key = (what, i)
        hit = self._adj.get(key)
        if hit is None:
            s, d, cum = self.s, self.d0 + i, self.cum_rows[i]
            if what == "c":
                hit = s.a["c"][d] * cum
            elif what == "o":
                o = s.a["o"][d]
                hit = np.where(o > 0, o * cum, np.nan)
            else:
                vol = s.a["vol"][d].astype(np.float64)
                with np.errstate(divide="ignore", invalid="ignore"):
                    hit = np.where(cum > 0, vol / cum, vol)
            self._adj[key] = hit
        return hit

    def _of(self, code: str) -> Optional[list]:
        s = self.s
        if s is None or self.started is None or not self.cum_rows:
            return None
        j = s.code_at.get(code)
        if j is None or not self.started[j]:
            return None
        t = len(self.cum_rows) - 1
        lo = max(int(self.clear_at[j]), 0)
        d0 = self.d0
        seen = np.flatnonzero(s.present[d0 + lo:d0 + t + 1, j])
        if len(seen) > self.limit:
            seen = seen[-self.limit:]
        C, O, V, Z = s.a["c"], s.a["o"], s.a["vol"], s.a["zt"]
        out = []
        for k in seen.tolist():
            i = lo + k
            cum = self.cum_rows[i].item(j)
            o = O.item(d0 + i, j)
            vol = V.item(d0 + i, j)
            out.append((i, C.item(d0 + i, j) * cum, o * cum if o > 0 else None, Z.item(d0 + i, j) != 0,
                        vol / cum if cum > 0 else vol))
        return out

    def get(self, code: str, default: Any = None) -> Any:
        if not self.limit:
            return default
        at = len(self.cum_rows)
        if self._at != at:
            self._cache, self._at = {}, at
        if code in self._cache:
            out = self._cache[code]
        else:
            out = self._cache[code] = self._of(code)
        return default if out is None else out

    def __getitem__(self, code: str) -> list:
        out = self.get(code)
        if out is None:
            raise KeyError(code)
        return out

    def __contains__(self, code: object) -> bool:
        return isinstance(code, str) and self.get(code) is not None

    def __bool__(self) -> bool:
        return bool(self.cum_rows) and self.started is not None and bool(self.started.any())

    def cum_of(self, code: str, default: Any = None) -> Any:
        if self.s is None or self.started is None:
            return default
        j = self.s.code_at.get(code)
        if j is None or not self.started[j]:
            return default
        return self.cum_now.item(j)

    def clear(self) -> None:
        """回测跑完、只剩出报告时放掉逐日的因子。"""
        self.cum_rows, self.ztcs, self._adj, self._cache = [], [], {}, {}
        self.started = None


class CumView:
    """`Engine.cum`：代码 → 当天的累计复权因子（没有历史的是缺）。"""

    def __init__(self, hist: History):
        self.h = hist

    def get(self, code: str, default: Any = None) -> Any:
        return self.h.cum_of(code, default)

    def clear(self) -> None:
        return None


class Vector:
    """Engine 的数组部分。下面这些属性由 Engine 提供。"""

    hist: History
    idx: int
    t: dict
    pool_exclude: list
    stock: list
    theme: list
    _vec_cache: dict
    _vec_day: int

    if TYPE_CHECKING:
        def _ctx(self, back: int) -> Optional["DayCtx"]: ...

    @staticmethod
    def _cmp(v: np.ndarray, op: str, target: Any) -> Optional[np.ndarray]:
        with np.errstate(invalid="ignore"):
            if op == "is":
                return v == target
            if op == "in":
                return np.isin(v, list(target))
            if op == "not_in":
                return ~np.isin(v, list(target))
            if op == "between":
                return (v >= target[0]) & (v <= target[1])
            if op == ">=":
                return v >= target
            if op == "<=":
                return v <= target
            if op == ">":
                return v > target
            if op == "<":
                return v < target
        return None

    @staticmethod
    def _numeric(target: Any, op: str) -> bool:
        def ok(x: Any) -> bool:
            return isinstance(x, (int, float)) and not isinstance(x, bool)
        if op in ("in", "not_in", "between"):
            return isinstance(target, (list, tuple)) and all(ok(x) for x in target) and (op != "between" or len(target) == 2)
        return ok(target)

    def _value_arr(self, c: Compiled) -> Any:
        """数值型个股指标在今天全部股票上的取值：(值, 缺数据, 是否带求和误差)；new_high_n 返回 ("bool", 布尔值, 缺数据)。
        不带误差的值和逐只算出来的逐位相同。返回 None = 没有向量化。"""
        key = ("value", id(c))
        if self._vec_day != self.idx:
            self._vec_cache, self._vec_day = {}, self.idx
        if key not in self._vec_cache:
            try:
                self._vec_cache[key] = self._value_raw(c)
            except NotTyped:
                self._vec_cache[key] = None
        return self._vec_cache[key]

    def _value_raw(self, c: Compiled) -> Any:
        if c.spec["layer"] != "stock" or c.ind in extras.IDS:
            return None
        s = self.hist.s
        S = len(s.codes)
        back = c.back
        ctx = self._ctx(back)
        if ctx is None or ctx.date < c.valid_from:
            return np.zeros(S), np.ones(S, dtype=np.bool_), False
        t = self.idx - back
        d = self.hist.d0 + t
        a = s.a
        null = ~s.present[d]
        ind = c.ind
        value: Optional[np.ndarray] = None
        loose = False
        with np.errstate(divide="ignore", invalid="ignore"):
            if ind == "lb":
                raw = a["lb"][d]
                null = null | (raw == NULL_INT)
                value = raw
            elif ind == "list_days":
                raw = a["ld"][d]
                null = null | (raw >= KNOWN)
                value = raw
            elif ind in ("first_seal", "broken_times"):
                main, alt = a[ind][d], a["mfs" if ind == "first_seal" else "mot"][d]
                value = np.where(main != NULL_INT, main, alt)
                null = null | (value == NULL_INT)
            elif ind == "seal_fund":
                value = a["seal_fund"][d]
                null = null | np.isnan(value)
            elif ind in ("turnover", "float_cap", "total_cap"):
                fs, ts = a["fs"][d], a["ts"][d]
                if ind == "turnover":
                    has = ~np.isnan(fs) & (fs != 0)
                    value = np.where(has, a["vol"][d] / (fs * 1e4) * 100, a["turnover"][d])
                elif ind == "float_cap":
                    has = ~np.isnan(fs) & (fs != 0)
                    value = np.where(has, fs * a["c"][d] / 1e4, a["float_cap"][d])
                else:
                    has = ~np.isnan(ts) & (ts != 0)
                    value = np.where(has, ts * a["c"][d] / 1e4, np.nan)
                null = null | np.isnan(value)
            elif ind == "amount":
                value = a["amt"][d] / 1e8
            elif ind in ("pct", "open_pct", "amp", "close_pos"):
                pc, cl, hi, lo = a["pc"][d], a["c"][d], a["h"][d], a["l"][d]
                null = null | (a["halt"][d] != 0) | ~(pc > 0)
                if ind == "pct":
                    value = (cl / pc - 1) * 100
                elif ind == "open_pct":
                    value = (a["o"][d] / pc - 1) * 100
                elif ind == "amp":
                    value = (hi - lo) / pc * 100
                else:
                    null = null | (hi - lo < EPS)
                    value = (cl - lo) / (hi - lo) * 100
            elif ind == "mkt_pct_rank":
                value, ranked = self._rank_array(ctx)
                null = null | ~ranked
            elif ind in ("zt_count_1y", "seal_rate_1y"):
                null = null | (a["n250"][d] < ROLL_MIN_DAYS)
                if ind == "zt_count_1y":
                    value = a["zt250"][d]
                else:
                    touch = a["touch250"][d]
                    value = np.where(touch != 0, a["zt250"][d] / np.where(touch != 0, touch, 1) * 100, 0.0)
            elif ind in ("zt_count_n", "ret_n", "new_high_n", "ma_dist_n", "vol_ratio", "close_vs_prev_open"):
                if not self.hist.limit:
                    return np.zeros(S), np.ones(S, dtype=np.bool_), False
                n = c.param
                run = self.hist.run
                L = self.hist.limit
                if ind == "close_vs_prev_open":
                    need = back + 2
                    if need > L or t < 1:
                        null = np.ones(S, dtype=np.bool_)
                        value = np.zeros(S)
                    else:
                        prev_open = self.hist.adj("o", t - 1)
                        null = null | (run < need) | np.isnan(prev_open)
                        value = (self.hist.adj("c", t) / prev_open - 1) * 100
                elif ind == "vol_ratio":
                    need = back + 6
                    if need > L or t < 5:
                        null = np.ones(S, dtype=np.bool_)
                        value = np.zeros(S)
                    else:
                        before = np.stack([self.hist.adj("v", t - k) for k in range(5, 0, -1)])
                        null = null | (run < need) | ~(before.min(axis=0) > 0)
                        value = self.hist.adj("v", t) / (before.sum(axis=0) / 5)
                        loose = True
                elif n is None or not isinstance(n, int) or isinstance(n, bool) or n < 1:
                    return None
                elif ind == "ret_n":
                    need = n + back + 1
                    if need > L or t < n:
                        null = np.ones(S, dtype=np.bool_)
                        value = np.zeros(S)
                    else:
                        base = self.hist.adj("c", t - n)
                        null = null | (run < need) | ~(base > 0)
                        value = (self.hist.adj("c", t) / base - 1) * 100
                else:
                    need = n + back
                    if need > L or t - n + 1 < 0:
                        null = np.ones(S, dtype=np.bool_)
                        value = np.zeros(S)
                    elif ind == "zt_count_n":
                        null = null | (run < need)
                        value = self.hist.ztcs[t] - (self.hist.ztcs[t - n] if t - n >= 0 else 0)
                    else:
                        window = np.stack([self.hist.adj("c", t - k) for k in range(n - 1, -1, -1)])
                        null = null | (run < need)
                        if ind == "new_high_n":
                            return "bool", window[-1] >= window.max(axis=0) - EPS, null
                        mean = window.sum(axis=0) / n
                        value = (window[-1] / mean - 1) * 100
                        loose = True
            else:
                return None
            if value is None:
                return None
        return value, null, loose

    def _vec(self, c: Compiled) -> Optional[tuple[np.ndarray, np.ndarray, np.ndarray]]:
        """一条个股条件在今天全部股票上的结果：(确定满足, 缺数据, 确定不满足)。三者都不是 = 拿不准，逐只判定。
        返回 None = 这个指标没有在数组上实现（或这份面板里它的列不是规整的数值列），逐只判定。"""
        key = ("tri", id(c))
        if self._vec_day != self.idx:
            self._vec_cache, self._vec_day = {}, self.idx
        if key not in self._vec_cache:
            try:
                self._vec_cache[key] = self._vec_raw(c)
            except NotTyped:
                self._vec_cache[key] = None
        return self._vec_cache[key]

    def _vec_raw(self, c: Compiled) -> Optional[tuple[np.ndarray, np.ndarray, np.ndarray]]:
        if c.spec["layer"] != "stock" or c.ind in extras.IDS or c.op not in NUM_OPS:
            return None
        s = self.hist.s
        S = len(s.codes)
        back = c.back
        ctx = self._ctx(back)
        if ctx is None or ctx.date < c.valid_from:
            none = np.zeros(S, dtype=np.bool_)
            return none, np.ones(S, dtype=np.bool_), none.copy()
        t = self.idx - back
        d = self.hist.d0 + t
        a = s.a
        present = s.present[d]
        ind, op, target = c.ind, c.op, c.value
        value: Optional[np.ndarray] = None
        null = ~present
        loose = False
        if ind in BOOL_INDS or ind == "lhb":
            if op != "is" or not isinstance(target, bool):
                return None
            hit = (a[ind][d] != 0) == target
            return hit & ~null, null, ~hit & ~null
        if ind == "board":
            table = s.value_at["board"]
            if op == "is":
                if not isinstance(target, str):
                    return None
                hit = a["board"][d] == table.get('"' + target + '"', -2)
            elif op in ("in", "not_in"):
                if not isinstance(target, (list, tuple)) or not all(isinstance(x, str) for x in target):
                    return None
                hit = np.isin(a["board"][d], [table.get('"' + x + '"', -2) for x in target])
                if op == "not_in":
                    hit = ~hit
            else:
                return None
            return hit & ~null, null, ~hit & ~null
        if ind == "mkt_top_lb":
            if op != "is" or not isinstance(target, bool):
                return None
            is_zt, lb, top = a["zt"][d] != 0, a["lb"][d], ctx.market.get("max_lb")
            if top is None:
                null = null | is_zt
                hit = np.full(S, not target, dtype=np.bool_)        # 没涨停的是 False
            else:
                null = null | (is_zt & (lb == NULL_INT))
                hit = (is_zt & (lb >= 2) & (lb == top)) == target
            return hit & ~null, null, ~hit & ~null
        got = self._value_arr(c)
        if got is None:
            return None
        if isinstance(got[0], str):                     # new_high_n：值本身就是布尔
            _tag, flag, null = got
            if op != "is" or not isinstance(target, bool):
                return None
            hit = flag == target
            return hit & ~null, null, ~hit & ~null
        if not self._numeric(target, op):
            return None
        value, null, loose = got
        with np.errstate(divide="ignore", invalid="ignore"):
            if not loose:
                hit = self._cmp(value, op, target)
                if hit is None:
                    return None
                return hit & ~null, null, ~hit & ~null
            # 数组上求和的先后顺序和逐只算的不同，结果可能差在最后几位：给比较留余量，夹在中间的算「拿不准」
            if op in ("is", "in", "not_in"):
                return None
            lo_t, hi_t = (target[0], target[1]) if op == "between" else (target, target)
            m = MARGIN * max(1.0, abs(float(lo_t)), abs(float(hi_t)))
            sure_t = self._cmp(value, op, (lo_t + m, hi_t - m) if op == "between" else
                               target + m if op in (">=", ">") else target - m)
            maybe_t = self._cmp(value, op, (lo_t - m, hi_t + m) if op == "between" else
                                target - m if op in (">=", ">") else target + m)
            if sure_t is None or maybe_t is None:
                return None
            return sure_t & ~null, null, ~maybe_t & ~null

    def _prefilter(self, ctx: DayCtx) -> Optional[tuple[np.ndarray, np.ndarray, Optional[tuple[np.ndarray, np.ndarray]]]]:
        """→ (候选, 对照组母体, 直接结果)；股票池条件里有不能在数组上算准的就返回 None（这一天全部逐只判定）。
        直接结果 = (满足, 缺数据)：择股条件全都在数组上算准了、又没有择题材条件时给出，不用再逐只判定。"""
        s, d = self.hist.s, self.hist.d0 + self.idx
        live = s.present[d] & (s.a["halt"][d] == 0)
        ex_t = np.zeros(len(s.codes), dtype=np.bool_)
        ex_n = ex_t.copy()
        for c in self.pool_exclude:
            got = self._vec(c)
            if got is None:
                return None
            hit, null, miss = got
            if not (hit | null | miss)[live].all():
                return None
            ex_t |= hit
            ex_n |= null
        ex_n &= ~ex_t
        pool = live & ~ex_t & ~ex_n
        cand = live & ~ex_t
        results = [self._vec(c) for c in self.stock]
        mode = self.t["stock"]["mode"]
        if mode == "all":
            for got in results:
                if got is not None:
                    cand &= ~got[2]
        elif results and all(got is not None for got in results):
            alive = np.zeros(len(s.codes), dtype=np.bool_)
            for got in results:
                assert got is not None
                alive |= ~got[2]
            cand &= alive
        direct = None
        if not self.theme and all(got is not None for got in results):
            sure = True
            hit_any = np.zeros(len(s.codes), dtype=np.bool_)
            null_any = hit_any.copy()
            miss_any = hit_any.copy()
            for got in results:
                assert got is not None
                if not (got[0] | got[1] | got[2])[cand].all():
                    sure = False
                    break
                hit_any |= got[0]
                null_any |= got[1]
                miss_any |= got[2]
            if sure:
                # 三值逻辑：all = 有不满足就不满足，否则有缺数据就是缺数据；any = 有满足就满足，否则有缺数据就是缺数据
                if not results:
                    stock_t, stock_n = np.ones(len(s.codes), dtype=np.bool_), np.zeros(len(s.codes), dtype=np.bool_)
                elif mode == "all":
                    stock_n = null_any & ~miss_any
                    stock_t = ~miss_any & ~null_any
                else:
                    stock_t = hit_any
                    stock_n = null_any & ~hit_any
                direct = (cand & stock_t & ~ex_n, cand & (stock_n | (stock_t & ex_n)))
        return cand, pool, direct

    def _rank_array(self, ctx: DayCtx) -> tuple[np.ndarray, np.ndarray]:
        """全市场涨幅名次（1 = 涨得最多）：(名次, 有名次的)。涨幅从大到小，同值按代码。"""
        key = "mkt_rank_arr"
        if key not in ctx.cache:
            s, d = self.hist.s, self.hist.d0 + ctx.idx
            pc = s.a["pc"][d]
            live = s.present[d] & (s.a["halt"][d] == 0) & (pc > 0)
            at = np.flatnonzero(live)
            with np.errstate(divide="ignore", invalid="ignore"):
                score = -(s.a["c"][d][at] / pc[at] - 1)
            order = at[np.argsort(score, kind="stable")]
            rank = np.zeros(len(s.codes), dtype=np.int32)
            rank[order] = np.arange(1, len(order) + 1, dtype=np.int32)
            ctx.cache[key] = (rank, live)
        return ctx.cache[key]
