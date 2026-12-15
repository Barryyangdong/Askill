"""战法默认持有档的无本金净值路径。只消费引擎当日的成交与持仓快照。"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Callable, Optional

from backtest.tactics.engine import INTRADAY_REASONS, DayCtx, Leg, Sample, buy_cost


def _clock(stamp: Optional[int], at: Optional[str]) -> Optional[str]:
    if stamp is not None:
        return f"{stamp // 100:02d}:{stamp % 100:02d}"
    return {"open": "开盘", "close": "收盘"}.get(at or "")


@dataclass(slots=True)
class _Lot:
    sample: Sample
    cost: float
    trade: dict


class NavPath:
    """每批可用昨收净值的 1/H。买入前冻结预算，未成交部分及卖出款次日才可再用。"""

    def __init__(self, hold: int, buy_at: str, commission: float, reason_text: Callable[[Leg], Optional[str]]):
        self.hold = hold
        self.buy_at = buy_at
        self.commission = commission
        self.reason_text = reason_text
        self.cash = self.nav = self.peak = 1.0
        self.closed = self.wins = self.skipped = 0
        self.closed_pct = 0.0
        self.missing_order = False
        self.suspended_marks = 0        # 持仓停牌、沿用停牌前收盘估值的「持仓·日」数
        self.invested = 0.0             # 逐日持仓占净值比例的累计（算平均仓位）
        self.points: list[dict] = []
        self.trades: list[dict] = []
        self.lots: list[_Lot] = []
        self.reason: Optional[str] = None

    def _invalidate(self, reason: str) -> None:
        # 无法还原的仓位不能事后从分母剔除，也不能假设在缺口前恰好卖出。
        self.reason = reason
        self.points.clear()
        self.trades.clear()
        self.lots.clear()

    def advance(self, ctx: DayCtx, orders: tuple[Sample, ...], *, gap_before: bool) -> None:
        if self.reason:
            return
        if gap_before and self.points:
            self._invalidate(f"{ctx.date} 前缺少交易日，无法连续计算净值")
            return

        previous = self.nav
        budget = min(self.cash, previous / self.hold)
        amount = budget / len(orders) if orders else 0.0
        buys = 0
        for s in orders:
            if s.status != "filled":
                if s.status in ("no_buy_data", "no_minute") or s.last_fail == "no_buy_data":
                    self.missing_order = True
                continue
            if amount <= 0:
                self.skipped += 1
                continue
            if s.buy_px is None or not math.isfinite(s.buy_px) or s.buy_px <= 0:
                self._invalidate(f"{ctx.date} {s.code} 缺少有效买价")
                return
            trade: dict = {
                "event_date": s.event_date, "code": s.code, "name": s.name, "theme": s.theme,
                "buy_date": ctx.date, "buy_price": s.buy_px, "buy_time": _clock(s.buy_time, self.buy_at),
                "sell_date": None, "sell_price": None, "sell_time": None, "exit_reason": None,
                "weight_pct": amount / previous * 100, "allocated": amount, "marks": [],
            }
            self.trades.append(trade)
            self.lots.append(_Lot(s, buy_cost(s.buy_px, ctx.date, self.commission), trade))
            buys += 1
        # 全部成交直接扣预算，避免等分后浮点尾差变成新的一笔成交。
        if buys:
            self.cash -= budget if buys == len(orders) else amount * buys
            # 连续 H 次扣除 1/H（如三等分）仍可能留下累计舍入误差。
            if self.cash <= self.hold * math.ulp(previous):
                self.cash = 0.0

        remaining: list[_Lot] = []
        sales: list[float] = []
        holdings: list[float] = []
        for lot in self.lots:
            s, trade = lot.sample, lot.trade
            leg = s.legs[self.hold]
            if leg.status == "ex_right":
                self._invalidate(f"{ctx.date} {s.code} {leg.reason or '无法复权'}，无法连续估值")
                return
            if leg.status == "done":
                if leg.ret is None or not math.isfinite(leg.ret):
                    self._invalidate(f"{ctx.date} {s.code} 缺少有效卖出收益")
                    return
                ret = leg.ret  # 已按实际成交日、复权因子、滑点和两端费用结算。
                at = None if leg.reason in INTRADAY_REASONS and not leg.deferred else leg.sell_at
                trade.update(sell_date=ctx.date, sell_price=leg.sell_px,
                             sell_time=_clock(leg.sell_time, at), exit_reason=self.reason_text(leg))
                self.closed += 1
                self.closed_pct += ret
                self.wins += int(ret > 0)
                sales.append(trade["allocated"] * (1 + ret / 100))
            else:
                # 引擎只在非停牌日更新复权收盘价。停牌的股票沿用前值：盘后包不收停牌的股票，
                # 所以「这一天没有它的行」和「有行但成交量为 0」都是停牌。
                row = ctx.rows.get(s.code)
                suspended = not row or bool(row["halt"])
                if ((not suspended and s.last_date != ctx.date) or s.last_close is None
                        or not math.isfinite(s.last_close) or s.last_close <= 0):
                    self._invalidate(f"{ctx.date} {s.code} 缺少有效收盘价，无法估值")
                    return
                self.suspended_marks += int(suspended)
                ret = (s.last_close / lot.cost - 1) * 100
                remaining.append(lot)
                holdings.append(trade["allocated"] * (1 + ret / 100))

            # 数组从买入日连续到卖出日或区间末。只复制标量，后续样本跟踪不可改写净值。
            trade["return_pct"] = round(ret, 8)
            trade["marks"].append(trade["return_pct"])
            trade["contribution_pp"] = trade["allocated"] * ret

        self.lots = remaining
        self.cash += math.fsum(sales)
        self.nav = self.cash + math.fsum(holdings)
        if not math.isfinite(self.nav) or self.nav <= 0:
            self._invalidate(f"{ctx.date} 持仓价值异常，无法连续计算净值")
            return
        self.peak = max(self.peak, self.nav)
        self.invested += 1 - self.cash / self.nav
        self.points.append({"date": ctx.date, "nav": self.nav, "return_pct": (self.nav - 1) * 100,
                            "day_pct": (self.nav / previous - 1) * 100,
                            "drawdown_pct": (self.nav / self.peak - 1) * 100,
                            "cash_pct": self.cash / self.nav * 100,
                            "buys": buys, "sells": len(sales), "holdings": len(remaining)})

    def result(self, missing: bool) -> dict:
        reason = self.reason
        if not reason and not self.trades:
            reason = "区间内无模拟买入，部分行情或指标缺失" if missing or self.missing_order else "区间内无模拟买入"
        return {"available": reason is None, "reason": reason, "hold_days": self.hold,
                "partial": missing or self.missing_order,
                "points": self.points if not reason else [], "trades": self.trades, "skipped": self.skipped,
                "avg_position_pct": self.invested / len(self.points) * 100 if self.points and not reason else None,
                "suspended_marks": self.suspended_marks if not reason else 0,
                "return_pct": self.points[-1]["return_pct"] if not reason else None,
                "max_drawdown_pct": abs(min(p["drawdown_pct"] for p in self.points)) if not reason else None,
                "avg_return_pct": self.closed_pct / self.closed if self.closed and not reason else None,
                "win_rate": self.wins / self.closed * 100 if self.closed and not reason else None,
                "closed": self.closed if not reason else 0}
