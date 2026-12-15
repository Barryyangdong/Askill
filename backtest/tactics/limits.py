"""涨跌停价与板块口径 —— 全部复用 backtest/engines/china_a.py，不另写一套。

- 涨跌幅比例：`china_a._price_limit`（主板 10%、ST 5%（2026-07-06 起 10%）、创业板 / 科创板 20%、北交所 30%）。
- 新股不设涨跌幅的天数：`china_a._band_for`。
- 取整：`china_a._cent`（不复权前收 ×(1±比例)，Decimal 四舍五入到分）。
- 税费：`china_a.fee_rates_on`（datasources/cn_equity_fees.json）。
"""
from __future__ import annotations

import json
from datetime import date
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal
from functools import lru_cache
from pathlib import Path
from typing import Optional

from backtest.engines.cn_fees import fee_rates_on

__all__ = ["BOARDS", "EPS", "NameHistory", "board_of", "day_flags", "fee_rates_on", "is_stock", "limit_band",
           "limit_prices", "name_is_st"]

REPO_ROOT = Path(__file__).resolve().parents[2]
NAME_HISTORY_PATH = REPO_ROOT / "knowledge" / "market" / "stock-name-history.json"
EPS = 1e-6

BOARDS = {"main": "主板", "gem": "创业板", "star": "科创板", "bse": "北交所"}


def board_of(code: str) -> Optional[str]:
    """六位代码 → main / gem / star / bse；不是 A 股股票返回 None。"""
    if len(code) != 6 or not code.isdigit():
        return None
    if code.startswith(("688", "689")):
        return "star"
    if code.startswith(("600", "601", "603", "605")):
        return "main"
    if code.startswith(("000", "001", "002", "003")):
        return "main"
    if code.startswith(("300", "301", "302")):
        return "gem"
    if code.startswith(("43", "83", "87", "88", "92")):
        return "bse"
    return None


def is_stock(market: str, code: str) -> bool:
    """盘后包里同一个六位代码在不同市场是不同证券（沪市 000001 是上证指数），要带市场判。"""
    board = board_of(code)
    if board is None:
        return False
    if market == "sh":
        return code.startswith(("60", "68"))
    if market == "sz":
        return code.startswith(("00", "30"))
    if market == "bj":
        return board == "bse"
    return False


def name_is_st(name: str) -> bool:
    """当日简称里带 ST（ST、*ST、SST、S*ST）。"""
    return "ST" in (name or "").upper()


def limit_band(code: str, day: str, is_st: bool, listing_day: Optional[int] = None,
               listed: Optional[str] = None) -> Optional[tuple[float, float]]:
    """(涨停比例, 跌停比例)；None = 当日不设涨跌幅（新股上市头几天）或制度不明。

    listing_day 是上市后第几个交易日（上市首日 = 1）；不知道就按普通涨跌幅。
    """
    # 仅在建库时计算涨跌停。读取已发布的面板不需要 pandas。
    from backtest.engines.china_a import _band_for, _price_limit

    d = date.fromisoformat(day)
    if listing_day is not None and listing_day <= 5 and listed:
        import pandas as pd
        bar = pd.Series({"date": pd.Timestamp(day), "is_st": 1.0 if is_st else 0.0,
                         "ipo_yyyymmdd": float(listed.replace("-", "")), "listing_day": float(listing_day)})
        band = _band_for(code, bar)
        if band is None or band == "unknown":
            return None
        return float(band[0]), float(band[1])
    ratio = _price_limit(code, d, is_st=is_st)
    return ratio, ratio


def limit_prices(prev_close: float, band: tuple[float, float], code: str = "") -> tuple[float, float]:
    """(涨停价, 跌停价)：不复权前收 ×(1±比例)，沪深四舍五入到分（china_a._cent）。

    北交所例外：涨停价向下取到分、跌停价向上取到分（价格不得越过 ±30%）。china_a 对北交所也用四舍五入，
    但 2026-11-27 / 12-02 的盘后包与东财涨停池对拍，四舍五入会比实际涨停价高 1 分
    （前收 18.92 → 实际 24.59，四舍五入是 24.60），封死的北交所涨停会被漏判，所以这里单独处理。
    """
    from backtest.engines.china_a import _cent

    pre = Decimal(str(prev_close))
    up, dn = pre * (Decimal(1) + Decimal(str(band[0]))), pre * (Decimal(1) - Decimal(str(band[1])))
    if board_of(code) == "bse":
        cent = Decimal("0.01")
        return float(up.quantize(cent, rounding=ROUND_FLOOR)), float(dn.quantize(cent, rounding=ROUND_CEILING))
    return _cent(up), _cent(dn)


def day_flags(o: float, h: float, low: float, c: float, up: Optional[float], dn: Optional[float]) -> dict:
    """由当日四价和涨跌停价判：收盘涨停、触及涨停、炸板、一字涨停、收盘跌停、触及跌停。"""
    if up is None or dn is None:
        return {"zt": False, "touch": False, "zb": False, "yz": False, "dt": False, "touch_dt": False}
    zt = c >= up - EPS
    touch = h >= up - EPS
    return {"zt": zt, "touch": touch, "zb": touch and not zt, "yz": zt and low >= up - EPS,
            "dt": c <= dn + EPS, "touch_dt": low <= dn + EPS}


class NameHistory:
    """knowledge/market/stock-name-history.json：上市日与历次简称。"""

    def __init__(self, codes: dict):
        self.codes = codes

    @classmethod
    @lru_cache(maxsize=1)
    def load(cls) -> "NameHistory":
        try:
            data = json.loads(NAME_HISTORY_PATH.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return cls({})
        return cls(data.get("codes") or {})

    def listed(self, code: str) -> Optional[str]:
        value = (self.codes.get(code) or {}).get("listed")
        return value if isinstance(value, str) and len(value) == 10 else None

    def is_st(self, code: str, day: str) -> Optional[bool]:
        """按历次简称判某天是不是 ST；有区间没日期的记录判不了，返回 None。"""
        names = (self.codes.get(code) or {}).get("names") or []
        hit = None
        for item in names:
            start, end = item.get("from"), item.get("to")
            if start is None and end is None:
                continue
            if (start is None or start <= day) and (end is None or day < end):
                hit = item.get("name")
        return None if hit is None else name_is_st(hit)
