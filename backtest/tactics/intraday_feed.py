"""分时模式的当日行情适配器。与历史逐笔合成的分钟线共用时间标签和量额单位。

腾讯日内分时 09:30 是竞价，09:31 是第一根走完的分钟。对齐累计成交额和
1 分钟 K 线后才输出，首分钟记作 09:30，午后首分钟为 13:00。请求时冻结
可用时点，后续补分时即使跨过了下一分钟也不会把新成交带入同一轮模拟。
"""
from __future__ import annotations

import math
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Iterable, Mapping

from backtest.tactics import limits
from backtest.tactics.sources import calendar, store

CHINA = timezone(timedelta(hours=8))
# 腾讯批量行情上限 200。沪深股票中停牌、未撮合等允许少量缺报，整批失败不能放过。
BATCH = 200
MIN_COVERAGE = 0.95


class FeedUnavailable(RuntimeError):
    """不能用上一交易日或不完整的行情继续生成今日交易。"""


def _check_day(day: str, previous_day: str | None, now: datetime, root: Path | None) -> None:
    if day != now.date().isoformat():
        raise FeedUnavailable("盘中刷新仅支持北京时间当天，历史交易日请使用回测")
    if now.weekday() >= 5:
        raise FeedUnavailable("今天休市，没有当日行情")
    if previous_day and (previous_day >= day or (now.date() - date.fromisoformat(previous_day)).days > 30):
        raise FeedUnavailable("请先将历史行情补齐至上一个交易日")
    first = date.fromisoformat(previous_day) if previous_day else now.date()
    path = store.side_dir(root) / calendar.FILE
    days = (store.read_cached(path) or {}).get("days") or {}
    expected = [(first + timedelta(days=n)).isoformat() for n in range((now.date() - first).days + 1)]
    if any(d not in days for d in expected):
        try:
            months = (now.year - first.year) * 12 + now.month - first.month + 1
            calendar.refresh(first, months=months, root=root)
            days = (store.read_json(path) or {}).get("days") or {}
        except (OSError, RuntimeError) as exc:
            raise FeedUnavailable("交易日历更新失败，请稍后刷新") from exc
    if any(type(days.get(d)) is not bool for d in expected):
        raise FeedUnavailable("缺少官方交易日历，无法确认交易日")
    if not days[day]:
        raise FeedUnavailable("今天休市，没有当日行情")
    if previous_day and (not days[previous_day] or any(days[d] for d in expected[1:-1])):
        raise FeedUnavailable("请先将历史行情补齐至上一个交易日")
    if now.hour * 100 + now.minute < 925:
        raise FeedUnavailable("09:25 集合竞价尚未撮合")


def _minute_start(t: int) -> int:
    if t == 1500:
        return 1500  # 收盘集合竞价，按成交时点标记
    return t - 1 if t % 100 else t - 41


def _cutoff(at: datetime) -> int:
    t = at.hour * 100 + at.minute
    if t <= 930:
        return 925
    if 1130 <= t <= 1300:
        return 1129
    if t >= 1500:
        return 1500
    return _minute_start(min(1457, t))


def _symbol(code: str) -> str:
    for market in ("sh", "sz"):
        if limits.is_stock(market, code):
            return market + code
    raise ValueError("分时行情只支持沪深 A 股股票")


def _batch(codes: list[str]) -> dict:
    from sources.market_scan import quotes_batch
    try:
        return quotes_batch([_symbol(c) for c in codes])
    except Exception:  # 单批异常仅在重取后仍然失败时阻断，避免漏掉整个号段
        return {}


def _quote(code: str, q: dict, now: datetime, previous_close: float | None) -> dict:
    if not isinstance(q.get("name"), str) or len(q["quote_time"]) != 14 or not q["quote_time"].isdigit():
        raise ValueError("行情缺少名称或完整时刻")
    stamp = datetime.strptime(q["quote_time"], "%Y%m%d%H%M%S").replace(tzinfo=CHINA)
    t = stamp.hour * 100 + stamp.minute
    if stamp.date() != now.date() or stamp > now or t < 925:
        raise ValueError("非当日或超前报价")
    # 午休、盘后不要求报价继续跳动。盘中超过两个完整分钟未更新则排除。
    if stamp < now - timedelta(minutes=2) and _cutoff(stamp) < _cutoff(now):
        raise ValueError("行情滞后")
    op, hi, lo, px, pc, volume, amount = (float(q[k]) for k in
        ("open", "high", "low", "price", "last_close", "volume_lot", "amount_wan"))
    if not all(math.isfinite(x) and x > 0 for x in (op, hi, lo, px, pc, volume)) or \
            not math.isfinite(amount) or amount < 0 or not lo <= op <= hi or not lo <= px <= hi:
        raise ValueError("无成交或价格异常")
    up, dn = float(q["limit_up"]), float(q["limit_down"])
    if not math.isfinite(up) or not math.isfinite(dn) or not 0 < dn < pc < up or hi > up or lo < dn:
        raise ValueError("无涨跌停价或价格异常")
    name = q["name"]
    board = limits.board_of(code)
    vol = int(round(volume if board == "star" else 100 * volume))
    xr = round(previous_close / pc, 6) if previous_close and previous_close > 0 else None
    return dict(name=name, o=op, h=hi, l=lo, c=px, pc=pc, vol=vol, amt=amount * 10000,
                st=limits.name_is_st(name), halt=False, board=board, up=up, dn=dn, xr=xr,
                quote_time=q["quote_time"], auc=vol / 100 if t < 930 else None, mfs=None,
                **limits.day_flags(op, hi, lo, px, up, dn))


def _hhmm(s: str) -> int:
    return int(s[:2]) * 100 + int(s[3:5])


def _bars(day: str, code: str, quote: dict, cutoff: int, series: dict, candles: list[dict]) -> dict:
    """两份序列均须匹配日期。仅用分时的累计额差分，绝不以收盘价乘成交量补额。"""
    if series["date"] != day or not abs(float(series["prev_close"]) - quote["pc"]) <= 0.005:
        raise FeedUnavailable("分时日期或昨收不符")
    # 量换算成手；金额为元 / 100，对齐 minute.bars_from_ticks 的约定。
    divisor = 100 if limits.board_of(code) == "star" else 1
    points = {_hhmm(p["time"]): p for p in series["points"]}
    first = points.get(930)
    if not first or not first.get("volume_cum") or not first.get("amount_cum"):
        raise FeedUnavailable("缺少 09:25 竞价量额")
    op, cum_v, cum_a = (float(first[k]) for k in ("price", "volume_cum", "amount_cum"))
    if not all(math.isfinite(n) and n > 0 for n in (op, cum_v, cum_a)) or abs(op - quote["o"]) > 0.005 \
            or abs(cum_a - op * 100 * cum_v / divisor) > op * 100 + 5:
        raise FeedUnavailable("竞价价量不符")
    bars: dict = {k: [] for k in ("t", "o", "h", "l", "c", "v", "a")}
    bars["auc"] = [op, cum_v / divisor]
    bars["mfs"] = 925 if op >= quote["up"] else None
    by_time = {_hhmm(k["datetime"][11:]): k for k in candles if k["datetime"][:10] == day}
    for t in sorted(set(points) | set(by_time)):
        # 部分股票 14:58 还有 14:57:00 的尾笔，不能混入 15:00 的集合竞价。
        if not (930 < t <= 1130 or 1300 < t <= 1500):
            continue
        start = _minute_start(t)
        if start > cutoff:
            break
        p = points.get(t)
        if not p:
            raise FeedUnavailable("分钟成交额缺失")
        v, a = float(p["volume_cum"]), float(p["amount_cum"])
        dv, da = v - cum_v, a - cum_a
        cum_v, cum_a = v, a
        if not dv and not da:
            continue
        row = by_time.get(t)
        if not row:
            raise FeedUnavailable("分钟 K 线缺失")
        o, h, low, c, vol = (float(row[key]) for key in ("open", "high", "low", "close", "volume"))
        # 非科创板的两个源分别把累计量、分钟量取整到手。零股成交时一边可能
        # 正好为 0，保留累计差（为 0 时绝不能模拟成交），绝不向上补一手。
        if not all(math.isfinite(n) and n > 0 for n in (o, h, low, c, da, float(p["price"]))) \
                or not (math.isfinite(vol) and math.isfinite(dv) and min(vol, dv) >= 0) \
                or not quote["dn"] <= low <= min(o, c) <= max(o, c) <= h <= quote["up"] \
                or abs(c - float(p["price"])) > 0.005 or abs(dv - vol) > (1 if divisor == 1 else 0):
            raise FeedUnavailable("分钟量价不符")
        # 分时 K 线用抽样价，分钟内真实成交极值未必出现。按当日涨跌停边界
        # 核对量额的单位，允许累计量取整到手及累计额的逐笔取舍。
        shares = dv * 100 / divisor
        margin = quote["up"] * 100 + 5
        if not quote["dn"] * shares - margin <= da <= quote["up"] * shares + margin:
            raise FeedUnavailable("分钟成交额和量价不符")
        if bars["mfs"] is None and h >= quote["up"]:
            bars["mfs"] = start
        for k, n in zip(("t", "o", "h", "l", "c", "v", "a"), (start, o, h, low, c, dv / divisor, round(da / 100, 4))):
            bars[k].append(n)
    if cutoff > 925 and (not bars["t"] or not any(_minute_start(t) == cutoff for t in points if t != 1300)):
        raise FeedUnavailable("分钟线尚未更新至本轮时点")
    return bars


def _fetch_bars(day: str, code: str, quote: dict, cutoff: int) -> dict:
    if cutoff == 925 and quote["auc"]:
        return {"auc": [quote["o"], quote["auc"]], "mfs": 925 if quote["o"] >= quote["up"] else None,
                "t": [], "o": [], "h": [], "l": [], "c": [], "v": [], "a": []}
    from sources.astock_ported import tencent_kline
    from sources.tx_boards import board_series
    symbol = _symbol(code)
    series = board_series([symbol], parts=["minute"])["boards"][0]["minute"]
    candles = tencent_kline(symbol, period="m1").to_dict("records") if cutoff > 925 else []
    return _bars(day, code, quote, cutoff, series, candles)


@dataclass
class LiveMarket:
    day: str
    cutoff: int
    quotes: dict[str, dict]
    universe: int
    as_of: str
    _cache: dict[str, dict] = field(default_factory=dict)
    _errors: dict[str, str] = field(default_factory=dict)
    _offline: bool = False

    def minutes(self, codes: Iterable[str]) -> dict[str, dict]:
        """仅加载指定股票。同轮缓存，缺数据的股票没有条目，原因见 status。"""
        wanted = sorted(set(codes))

        def load(code: str) -> tuple[str, dict | None, str]:
            q = self.quotes.get(code)
            if q is None:
                return code, None, "缺当日报价"
            try:
                return code, _fetch_bars(self.day, code, q, self.cutoff), ""
            except FeedUnavailable as exc:
                return code, None, str(exc)
            except Exception:
                return code, None, "竞价或分钟线取数失败"

        todo = [k for k in wanted if k not in self._cache and k not in self._errors]
        if todo:
            with ThreadPoolExecutor(max_workers=6) as pool:
                for i in range(0, len(todo), 12):
                    if self._offline:
                        self._errors.update({k: "分时源中断" for k in todo[i:]})
                        break
                    failures = 0
                    for code, bars, reason in pool.map(load, todo[i:i + 12]):
                        if bars:
                            self._cache[code] = bars
                            self.quotes[code].update(auc=bars["auc"][1], mfs=bars["mfs"])
                        else:
                            self._errors[code] = reason
                            failures += int(reason == "竞价或分钟线取数失败")
                    self._offline = failures == 12
        return {k: self._cache[k] for k in wanted if k in self._cache}

    def status(self) -> dict:
        missing = self.universe - len(self.quotes)
        warnings = [f"{missing} 只无有效当日报价（含未成交、停牌、过期或无限价）"] if missing else []
        warnings.extend(f"{why}（{count} 只）" for why, count in Counter(self._errors.values()).items())
        return dict(day=self.day, cutoff=self.cutoff, as_of=self.as_of, universe=self.universe,
                    quote_from=min(q["quote_time"] for q in self.quotes.values()),
                    quote_to=max(q["quote_time"] for q in self.quotes.values()),
                    source="腾讯批量行情、分时成交额、1 分钟 K 线", quotes=len(self.quotes),
                    minutes=len(self._cache), missing_minutes=len(self._errors), warnings=warnings)


def live_market(day: str, codes: Iterable[str], *, previous_day: str | None = None,
                previous_close: Mapping[str, float] | None = None, now: datetime | None = None,
                root: Path | None = None) -> LiveMarket:
    """仅扫描面板里的沪深 A 股。now 只用于测试注入时钟，不由客户端传入。"""
    at = now.astimezone(CHINA) if now else datetime.now(CHINA)
    _check_day(day, previous_day, at, root)
    universe = sorted({c for c in codes if limits.board_of(c) in ("main", "gem", "star")})
    if not universe:
        raise FeedUnavailable("历史面板无沪深股票，请先补齐行情")
    store.use_scripts()
    batches = [universe[i:i+BATCH] for i in range(0, len(universe), BATCH)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        raw: dict = {}
        for i in range(0, len(batches), 4):
            part = batches[i:i + 4]
            for group, records in zip(part, pool.map(_batch, part)):
                if not records:
                    records = _batch(group)
                if not records:
                    raise FeedUnavailable("全市场批量行情中断，请稍后刷新")
                raw.update(records)
    if not now:
        at = datetime.now(CHINA)
    if at.date().isoformat() != day:
        raise FeedUnavailable("报价跨日，请重新刷新")
    quotes: dict[str, dict] = {}
    for code in universe:
        try:
            quotes[code] = _quote(code, raw[_symbol(code)], at, (previous_close or {}).get(code))
        except (ValueError, KeyError, TypeError, OverflowError):
            continue
    if len(quotes) < MIN_COVERAGE * len(universe):
        raise FeedUnavailable(f"沪深当日有效报价仅 {len(quotes)}/{len(universe)} 只，暂停本轮模拟")
    # 取所有有效报价的共同截止分钟，避免逐批抓取跨分钟。
    earliest = min(q["quote_time"] for q in quotes.values())
    cutoff = _cutoff(datetime.strptime(earliest, "%Y%m%d%H%M%S"))
    return LiveMarket(day, cutoff, quotes, len(universe), at.isoformat(timespec="seconds"))
