"""某个交易日全部 A 股的收盘涨跌幅和停牌:打板指标、严重异动都读这一份。

主用通达信盘后包(约 2.7MB,下载一次要几秒)。历史日子的收盘不会再变,用得到的那点(昨收、收盘)
存成 `<数据根>/shortline/day-closes/<年>/<日期>.json`,各进程共读,同一天只下一次。
包还没发布时,最近一个已收盘的交易日改用腾讯报价;更早的日子不拿现在的报价顶。
"""
import json
import os
from typing import Optional

from requests import RequestException

from common import atomic_write
from sources import astock_ported, eastmoney, shortline as S
from sources._http import aside
from sources.shortline_watch import is_a_share

_VERSION = 1


def _file(day: str) -> str:
    return os.path.join(os.path.dirname(eastmoney.day_pool_dir()), "day-closes", day[:4], f"{day}.json")


def _saved(day: str) -> Optional[dict[str, list]]:
    try:
        with open(_file(day), encoding="utf-8") as f:
            doc = json.load(f)
        return doc["closes"] if doc["version"] == _VERSION and doc["date"] == day and doc["closes"] else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _package(day: str) -> dict[str, list]:
    """代码 → [昨收, 收盘];收盘是 None = 这一天停牌(包里有这一行、没有成交)。
    包里指数、基金和股票会撞同一个六位代码(上证指数和平安银行都是 000001),只收股票那一行。"""
    with aside():        # 原文 2.7MB,不跟着每次取数落盘
        frame = astock_ported.tdx_daily_package(day)
    if set(frame["date"]) != {day}:
        raise RuntimeError(f"{day} 的通达信盘后包日期对不上")
    closes: dict[str, list] = {}
    for row in frame.itertuples(index=False):
        if not is_a_share(row.market, row.code) or not row.prev_close > 0:
            continue
        if not row.amount > 0:
            closes[str(row.code)] = [float(row.prev_close), None]
        elif row.close > 0:
            closes[str(row.code)] = [float(row.prev_close), float(row.close)]
    if closes:
        try:
            atomic_write(_file(day), json.dumps({"version": _VERSION, "date": day, "closes": closes}, separators=(",", ":")).encode("utf-8"))
        except OSError:
            pass         # 存不下:下次再下一遍
    return closes


def _live(day: str, codes: list[str]) -> tuple[dict[str, float], set[str]]:
    returns: dict[str, float] = {}
    halted: set[str] = set()
    if not S.live_quotes_are_close_of(day)[0]:
        return returns, halted
    for i in range(0, len(codes), 50):
        try:
            quotes = S.tencent_quotes(codes[i:i + 50])
        except Exception:  # noqa: BLE001  单批没取到不拖累其余
            continue
        for key, quote in quotes.items():
            if str(quote.get("quote_time") or "")[:8] != day.replace("-", ""):
                continue
            pct = quote.get("change_pct")
            if quote.get("is_stale"):       # 当天没有成交、价格还是昨收:停牌,腾讯给的 0% 不是涨跌幅
                halted.add(str(key)[-6:])
            elif pct is not None:
                returns[str(key)[-6:]] = float(pct)
    return returns, halted


def closing_returns(day: str, codes: set[str]) -> tuple[dict[str, float], set[str]]:
    """`codes` 在 `day` 的收盘涨跌幅(%),和其中当天停牌的。两边都没有的 = 没取到。"""
    if not codes:
        return {}, set()
    closes = _saved(day)
    if closes is None:
        try:
            closes = _package(day)
        except (RequestException, RuntimeError, ValueError):
            try:
                return _live(day, sorted(codes))
            except (RequestException, RuntimeError, ValueError):
                return {}, set()
    found = {code: closes[code] for code in codes if code in closes}
    return ({code: (close / prev - 1) * 100 for code, (prev, close) in found.items() if close is not None},
            {code for code, (_prev, close) in found.items() if close is None})
