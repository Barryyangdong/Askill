"""战法测试共用的合成面板（不联网）。本文件没有测试用例，只给 test_tactics_*.py 引用。"""
from __future__ import annotations

import os
import sys
from datetime import date, timedelta
from typing import Any, Optional

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)

from backtest.tactics.limits import NameHistory  # noqa: E402
from backtest.tactics.panel import INDEX_KEY, RAW_COLS, derive_day  # noqa: E402


def business_days(n: int, start: str = "2026-03-02") -> list[str]:
    out: list[str] = []
    cursor = date.fromisoformat(start)
    while len(out) < n:
        if cursor.weekday() < 5:
            out.append(cursor.isoformat())
        cursor += timedelta(days=1)
    return out


def up_of(pc: float, ratio: float = 0.1) -> float:
    return round(pc * (1 + ratio) + 1e-9, 2)


def dn_of(pc: float, ratio: float = 0.1) -> float:
    return round(pc * (1 - ratio) + 1e-9, 2)


def bar(spec: Any, pc: float) -> tuple[float, float, float, float, float, int]:
    """→ (前收, 开, 高, 低, 收, 成交量)。spec：None/"flat"、"zt"、"yz"、"zb"、"dt"、"ydt"、"halt"，
    或 (开, 高, 低, 收)，或 (开, 高, 低, 收, 前收)（除权日自己给前收）。"""
    if spec is None or spec == "flat":
        return pc, pc, pc, pc, pc, 1000
    if spec == "halt":
        return pc, 0.0, 0.0, 0.0, pc, 0
    up, dn = up_of(pc), dn_of(pc)
    if spec == "zt":
        return pc, pc, up, pc, up, 1000
    if spec == "yz":
        return pc, up, up, up, up, 1000
    if spec == "zb":
        return pc, pc, up, pc, round(pc * 1.05, 2), 1000
    if spec == "dt":
        return pc, pc, pc, dn, dn, 1000
    if spec == "ydt":
        return pc, dn, dn, dn, dn, 1000
    if len(spec) == 5:
        return spec[4], spec[0], spec[1], spec[2], spec[3], 1000
    return pc, spec[0], spec[1], spec[2], spec[3], 1000


def make_days(n: int, stocks: dict[str, dict[int, Any]], *, names: Optional[dict[str, str]] = None,
              amounts: Optional[dict[str, float]] = None, pools: Optional[dict[int, dict[str, dict]]] = None,
              start_price: float = 10.0, index: Optional[dict[int, tuple[float, float]]] = None,
              first_day: str = "2026-03-02") -> list[dict]:
    """按日期顺序造 n 个面板日。stocks：代码 → {第几天: bar 的 spec}，没写的日子平盘。"""
    dates = business_days(n, first_day)
    last = {code: start_price for code in stocks}
    idx_close = 3000.0
    out: list[dict] = []
    prev: Optional[dict] = None
    for i, day in enumerate(dates):
        rows = []
        for code in sorted(stocks):
            pc, o, h, low, c, vol = bar(stocks[code].get(i), last[code])
            last[code] = c
            market = "sh" if code.startswith(("60", "68")) else "bj" if code.startswith("92") else "sz"
            rows.append([code, (names or {}).get(code, f"股票{code[-3:]}"), market, pc, o, h, low, c, vol,
                         0.0 if vol == 0 else (amounts or {}).get(code, 1e8)])
        io, ic = (index or {}).get(i, (idx_close, idx_close))
        raw = {"date": day, "source": "synthetic", "cols": RAW_COLS, "rows": rows,
               "index": {INDEX_KEY: {"pc": idx_close, "o": io, "h": max(io, ic), "l": min(io, ic), "c": ic, "amt": 1e11}}}
        idx_close = ic
        prev = derive_day(raw, prev, NameHistory({}), (pools or {}).get(i))
        out.append(prev)
    return out


def row_of(day: dict, code: str) -> dict:
    cols = day["cols"]
    for r in day["rows"]:
        if r[0] == code:
            return dict(zip(cols, r))
    raise KeyError(code)


def tactic(**over: Any) -> dict:
    base: dict[str, Any] = {
        "name": "测试战法", "scope": "stock", "pool_exclude": [],
        "timing": {"mode": "all", "items": []},
        "stock": {"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True}]},
        "rank": {"by": "amount", "dir": "desc", "top": 5, "skip_prev_selected": True},
        "fill": {"at": "open", "skip_limit_open": True, "defer_days": 0},
        "exits": [], "hold_days": [1, 2], "default_hold": 1, "expire_at": "close", "defer_on_limit_down": True,
    }
    base.update(over)
    return base


def lhb_parts(stocks: dict[str, Any]) -> dict[str, list[dict]]:
    """东财龙虎榜三张报表的替身，列名和取值习惯照真实报表。stocks：代码 → 一条披露，或几条披露的列表。
    一条披露：{"seats": [(营业部编号, 全称, 买入, 卖出), …], "reason": 上榜原因, "short": 汇总比席位多出来的买入额（对不上账）}。
    上交所的买方榜只给买入额、卖方榜只给卖出额；深交所、北交所两张榜给的是同一组数。"""
    out: dict[str, list[dict]] = {"total": [], "buy": [], "sell": []}
    trade = 1000
    for code, events in stocks.items():
        board = "SH" if code[0] in "61" else "BJ" if code[0] == "9" else "SZ"
        for event in events if isinstance(events, list) else [events]:
            trade += 1
            seats = event["seats"]
            buy, sell = sum(s[2] for s in seats), sum(s[3] for s in seats)
            out["total"].append({
                "SECUCODE": f"{code}.{board}", "SECURITY_CODE": code, "TRADE_ID": trade,
                "EXPLANATION": event.get("reason", "日涨幅偏离值达到7%的前5只证券"), "SECURITY_NAME_ABBR": f"股票{code[-3:]}",
                "CHANGE_RATE": 10.0, "ACCUM_AMOUNT": 1e8, "BILLBOARD_DEAL_AMT": buy + sell,
                "BILLBOARD_BUY_AMT": buy + event.get("short", 0), "BILLBOARD_SELL_AMT": sell, "BILLBOARD_NET_AMT": buy - sell})
            for side, at in (("buy", 2), ("sell", 3)):
                for seat in seats:
                    if not seat[at]:
                        continue
                    bought = None if board == "SH" and side == "sell" else seat[2]
                    sold = None if board == "SH" and side == "buy" else seat[3]
                    out[side].append({"SECUCODE": f"{code}.{board}", "TRADE_ID": str(trade), "OPERATEDEPT_CODE": seat[0],
                                      "OPERATEDEPT_NAME": seat[1], "BUY": bought, "SELL": sold, "NET": (bought or 0) - (sold or 0)})
    return out


def lhb_get(boards: dict[str, dict[str, Any]], asked: Optional[list[str]] = None) -> Any:
    """`lhb.backfill` 的联网替身：boards 是日期 → `lhb_parts` 的参数，没写的日子查到空榜；只回请求要的那几列。asked 记下取过哪些日子。"""
    kinds = {"RPT_DAILYBILLBOARD_DETAILSNEW": "total", "RPT_BILLBOARD_DAILYDETAILSBUY": "buy", "RPT_BILLBOARD_DAILYDETAILSSELL": "sell"}

    def get(_url: str, params: dict) -> dict:
        day, kind = params["filter"].split("'")[1], kinds[params["reportName"]]
        if asked is not None and kind == "total":
            asked.append(day)
        if day not in boards:
            return {"code": 9201, "success": False, "result": None}
        rows = [{col: row[col] for col in params["columns"].split(",")} for row in lhb_parts(boards[day])[kind]]
        return {"code": 0, "success": True, "result": {"pages": 1, "count": len(rows), "data": rows}}
    return get
