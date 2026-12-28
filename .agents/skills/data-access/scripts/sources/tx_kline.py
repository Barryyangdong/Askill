"""腾讯日 K:今天那根还没出的,用同一家的实时报价补上。

收盘后个别票当天那根出得晚:2026-12-28 粤宏远Ａ 16:29 还停在 12-25、天融信 16:38 到 17:08 一根都没有,同一时刻别的票都有;
12-18 国光电器 15:09 到 16:12 也是这样。偏偏多是当天最受关注的票,缺着就会把上一个交易日当成最新(周报的龙头谱系这样存错过)。
报价和日 K 是同一套数:2026-12-28 收盘后拿 18 只比过(沪深主板、创业板、科创板、北交所、ETF、指数),开高低收和成交量一字不差。

只在「该有今天、却没有」时多问一次报价:日线、区间到今天、工作日 09:31 以后。问完有四种,写进信封的 extra.today_bar:
- filled  今天成交过:补上这一根
- halted  今天没有成交(停牌、休市):照原样给,这不算缺
- late    补不了:今天除权,前面那些前复权的价还没跟着换;或者要的是后复权
- unknown 报价也没问到
后两种这份就不齐(partial),不留快照,下次再问。

sources/astock_ported.py 是照上游生成的、不能手改,所以包在外面。
"""
import os
import sys
from datetime import datetime, timedelta, timezone

import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources import astock_ported, tencent  # noqa: E402
from sources._http import DataNotAvailable, NotYetPublished  # noqa: E402

_BJ = timezone(timedelta(hours=8))
_OPEN_HM = "09:31"
_NO_ROWS = "在所给区间内 0 根"
_QUOTE_URL = "https://qt.gtimg.cn/q"


def _now() -> datetime:
    return datetime.now(_BJ)


def _today_quote(symbol: str, today: str) -> dict | None:
    """今天这只的报价;没有成交过给空字典,没问到给 None。"""
    try:
        q = tencent.tencent_quotes([symbol]).get(symbol)
    except Exception:  # noqa: BLE001  报价没问到就是不知道,日 K 照给
        return None
    if not q or not q.get("quote_time"):
        return None
    if q["quote_time"][:8] != today.replace("-", "") or not q.get("volume_lot"):
        return {}
    need = ("open", "high", "low", "price", "volume_lot", "last_close")
    return q if all(isinstance(q.get(k), (int, float)) and q[k] > 0 for k in need) else None


def tencent_kline(code, period="day", adjust=None, start=None, end=None, count=320):
    """同 astock_ported.tencent_kline;日线缺今天那根时按上面说的补。"""
    now = _now()
    today = now.strftime("%Y-%m-%d")
    due = (period == "day" and now.weekday() < 5 and now.strftime("%H:%M") >= _OPEN_HM
           and (not end or astock_ported._v39_date(end) >= today) and (not start or astock_ported._v39_date(start) <= today))
    frame = None
    try:
        frame = astock_ported.tencent_kline(code, period=period, adjust=adjust, start=start, end=end, count=count)
    except RuntimeError as exc:
        if not due or _NO_ROWS not in str(exc):
            raise
        gone = exc
    if not due or (frame is not None and str(frame["date"].iloc[-1])[:10] >= today):
        return frame

    symbol = str(frame["code"].iloc[-1]) if frame is not None else tencent.tencent_prefix(str(code))
    kind = "qfq" if adjust is None else adjust
    q = _today_quote(symbol, today)
    if q is None:
        if frame is None:
            raise gone
        return _mark(frame, "unknown", today, "今天这根日 K 还没出,报价也没问到,走势先到上一个交易日")
    if not q:
        if frame is None:
            raise DataNotAvailable(f"腾讯 K 线 {symbol} 从 {start} 到今天没有成交(停牌、休市或还没上市)")
        return _mark(frame, "halted", today, "今天没有成交(停牌或休市)")
    # 今天除权:昨收是除权后的参考价,和上一根对不上,说明前面那些前复权的价还没跟着换,补上去会多出一段假涨跌
    moved = kind == "qfq" and frame is not None and abs(float(frame["close"].iloc[-1]) - q["last_close"]) > 0.0051
    if kind == "hfq" or moved:
        why = "今天这根日 K 还没出,走势先到上一个交易日"
        if frame is None:
            raise NotYetPublished(f"腾讯 K 线 {symbol} {why}")
        return _mark(frame, "late", today, why)
    bar = {"code": symbol, "adjust": kind or "none", "date": today, "open": q["open"], "high": q["high"], "low": q["low"],
           "close": q["price"], "volume": q["volume_lot"], "source": "tencent", "source_url": _QUOTE_URL,
           "fetched_at": datetime.now(timezone.utc).isoformat()}
    t = q["quote_time"]
    out = pd.DataFrame([bar]) if frame is None else pd.concat([frame, pd.DataFrame([bar], columns=list(frame.columns))], ignore_index=True)
    return _mark(out, "filled", today, f"今天这根日 K 还没出,按腾讯 {t[8:10]}:{t[10:12]} 的报价补的")


def _mark(frame, state: str, today: str, note: str):
    frame.attrs["today_bar"] = {"state": state, "date": today, "note": note}
    return frame
