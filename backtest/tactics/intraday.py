"""盘中读数与盘中买点：在一只股票某个交易日的 1 分钟线上逐分钟判条件。口径见 CONTRACT.md 第 11 节。

时点 k：k = 0 是 09:25 集合竞价撮合完的那一刻（有竞价成交时），之后每根 1 分钟线一个时点（该分钟走完的那一刻）。
时点 k 的读数只用到这一刻及之前的成交；买点在时点 k 满足，按下一根分钟线的开盘价成交（下一分钟的第一笔），不用同一分钟的收盘价。
没有成交的分钟没有线：取「N 分钟前」时用不晚于那一刻的最后一根。
"""
from __future__ import annotations

import bisect
from typing import Any, Callable, Optional

EPS = 1e-6
LAST_FILL = 1456          # 14:57 起是收盘集合竞价，不在盘中成交
SPEED_MINUTES = 5


def minute_index(t: int) -> int:
    """HHMM → 当天第几分钟（09:25 = −5，09:30 = 0，11:30 = 120，13:00 = 120，15:00 = 240）。"""
    h, m = divmod(t, 100)
    x = h * 60 + m
    return x - 570 if x <= 690 else x - 660


class Minute:
    """一只股票一天的分钟线，带累计量、累计额、到当前为止的最高最低。"""

    def __init__(self, bars: dict, pc: float, up: Optional[float], *, prev_vol: Optional[float] = None,
                 avg5_vol: Optional[float] = None, float_shares: Optional[float] = None):
        auc = bars.get("auc")
        head = [(925, auc[0], auc[0], auc[0], auc[0], auc[1], auc[0] * auc[1])] if auc and auc[0] > 0 else []
        rows = head + list(zip(bars["t"], bars["o"], bars["h"], bars["l"], bars["c"], bars["v"], bars["a"]))
        self.has_auction = bool(head)
        self.t = [r[0] for r in rows]
        self.mi = [minute_index(t) for t in self.t]
        self.o = [r[1] for r in rows]
        self.h = [r[2] for r in rows]
        self.l = [r[3] for r in rows]
        self.c = [r[4] for r in rows]
        self.pc, self.up = pc, up
        self.prev_vol, self.avg5_vol, self.float_shares = prev_vol, avg5_vol, float_shares
        self.auc = auc
        self.cum_v: list[float] = []
        self.cum_a: list[float] = []
        self.max_h: list[float] = []
        self.min_l: list[float] = []
        self.opens: list[int] = []
        v = a = 0.0
        hi, lo, opens = 0.0, float("inf"), 0
        sealed = False
        for r in rows:
            v, a = v + r[5], a + r[6]
            hi, lo = max(hi, r[2]), min(lo, r[3])
            if up is not None:
                if sealed and r[3] < up - EPS:
                    opens += 1
                sealed = r[4] >= up - EPS
            self.cum_v.append(v)
            self.cum_a.append(a)
            self.max_h.append(hi)
            self.min_l.append(lo)
            self.opens.append(opens)

    def __len__(self) -> int:
        return len(self.t)

    def at_or_before(self, mi: int) -> Optional[int]:
        k = bisect.bisect_right(self.mi, mi) - 1
        return k if k >= 0 else None

    def pct_at(self, mi: int) -> Optional[float]:
        k = self.at_or_before(mi)
        return None if k is None or self.pc <= 0 else (self.c[k] / self.pc - 1) * 100

    def value(self, ind: str, k: int, param: Optional[int] = None) -> Any:
        pc, c = self.pc, self.c[k]
        if ind == "i_time":
            return self.t[k]
        if ind in ("auction_pct", "auction_vol_ratio", "auction_amt"):
            if not self.auc or self.auc[0] <= 0:
                return None
            if ind == "auction_pct":
                return (self.auc[0] / pc - 1) * 100 if pc > 0 else None
            if ind == "auction_amt":
                return self.auc[0] * self.auc[1] * 100 / 1e8
            return self.auc[1] * 100 / self.prev_vol * 100 if self.prev_vol else None
        if pc <= 0:
            return None
        if ind == "rt_pct":
            return (c / pc - 1) * 100
        if ind in ("window_pct", "speed"):
            back = self.at_or_before(self.mi[k] - int(param if ind == "window_pct" and param else SPEED_MINUTES))
            base = self.c[back] if back is not None else self.o[0]
            return (c / base - 1) * 100 if base > 0 else None
        if ind == "day_high_pct":
            return (self.max_h[k] / pc - 1) * 100
        if ind == "day_low_pct":
            return (self.min_l[k] / pc - 1) * 100
        if ind == "off_high":
            return (self.max_h[k] - c) / pc * 100
        if ind == "vs_vwap":
            vwap = self.vwap(k)
            return None if vwap is None else (c / vwap - 1) * 100
        if ind == "i_sealed":
            return None if self.up is None else c >= self.up - EPS
        if ind == "i_zb":
            return None if self.up is None else self.max_h[k] >= self.up - EPS and c < self.up - EPS
        if ind == "i_open_times":
            return None if self.up is None else self.opens[k]
        if ind == "i_vol_ratio":
            if not self.avg5_vol:
                return None
            elapsed = max(1, min(240, self.mi[k] + 1))
            return (self.cum_v[k] * 100 / elapsed) / (self.avg5_vol / 240)
        if ind == "i_turnover":
            return self.cum_v[k] * 100 / (self.float_shares * 1e4) * 100 if self.float_shares else None
        return None                                        # i_seal_fund 等没有历史数据的

    def vwap(self, k: int) -> Optional[float]:
        return self.cum_a[k] / self.cum_v[k] if self.cum_v[k] > 0 else None


def rank_at(me: Minute, k: int, peers: list[Minute]) -> Optional[int]:
    """时点 k 的实时涨幅在 peers（含自己）里排第几（1 = 最高）。比较集合不全不排名。"""
    # 11:30 和 13:00 的交易分钟序号均为 120。截取前缀必须比较真实时钟。
    if me.pc <= 0 or me not in peers:
        return None
    mine = (me.c[k] / me.pc - 1) * 100
    rank = 1
    for other in peers:
        j = bisect.bisect_right(other.t, me.t[k]) - 1
        if j < 0 or other.pc <= 0:
            return None
        pct = (other.c[j] / other.pc - 1) * 100
        if pct > mine + EPS:
            rank += 1
    return rank


def scan_buy(me: Minute, groups: list[list[Any]], evaluate: Callable[[Any, int], Optional[bool]], *,
             slippage: float, skip_limit: bool) -> dict:
    """逐时点判买点组：组间任一满足即触发，组内同一时点全部满足。
    → {"status": "filled" | "no_trigger" | "limit_open", "price", "time", "group", "bar"}。
    触发后下一根分钟线开盘在涨停价（或加滑点越过涨停价）时买不进，继续往后等下一次触发。"""
    blocked = unknown = False
    n = len(me)
    if n < 2:
        return {"status": "no_minute"}
    for k in range(n - 1):
        nxt = k + 1
        if me.t[nxt] > LAST_FILL:
            break
        hit: Optional[int] = None
        for gi, items in enumerate(groups):
            checks = [evaluate(cond, k) for cond in items]
            if all(v is True for v in checks):
                hit = gi
                break
            unknown |= False not in checks and None in checks
        if hit is None:
            continue
        px = me.o[nxt]
        if me.up is not None and skip_limit and (px >= me.up - EPS or px * (1 + slippage) > me.up + EPS):
            blocked = True
            continue
        buy = px * (1 + slippage)
        if me.up is not None:
            buy = min(buy, me.up)
        return {"status": "filled", "price": buy, "time": me.t[nxt], "signal_time": me.t[k], "group": hit, "bar": nxt,
                "peak": max(buy, max(me.h[nxt:]))}
    return {"status": "limit_open" if blocked else "no_minute" if unknown else "no_trigger"}


def scan_below_vwap(me: Minute, pct: float, after: int) -> Optional[tuple[float, int]]:
    """跌破分时均价：时点 k（不早于 after）的收盘价低于均价 × (1 − pct%)，按下一根分钟线开盘价卖。→ (价, HHMM)。"""
    for k in range(len(me) - 1):
        if me.t[k] < after or me.t[k + 1] > LAST_FILL:
            continue
        vwap = me.vwap(k)
        if vwap is not None and me.c[k] < vwap * (1 - pct / 100) - EPS:
            return me.o[k + 1], me.t[k + 1]
    return None
