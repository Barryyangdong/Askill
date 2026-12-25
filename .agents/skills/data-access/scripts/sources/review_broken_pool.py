"""按交易日整理炸板名单，并补入同花顺同日的近一年封板率。

总市值取东财炸板池原文自带的那一列，和名单一起定稿存档，往日回看、重取都是同一个数。
个别股票缺一列（同花顺名单不含北交所、两家名单差一两只）写在那一行的 lacks 里：再取一遍也不会有，不算整份没取全；
整列没取到（同花顺连不上、名单用的候补）才进 gaps，整份标「部分」、过后重取。"""
import math

from requests import RequestException

from common import UA
from sources import shortline as S
from sources._http import DataNotAvailable, http_json, last_raw_ref
from sources.mappers import ev, out

_SOURCE_ERRORS = (RequestException, RuntimeError, ValueError, KeyError, TypeError)


def _number(value):
    return float(value) if type(value) in (float, int) and math.isfinite(value) else None


def _ths_fields(day):
    compact = day.replace("-", "")
    payload = http_json("https://data.10jqka.com.cn/dataapi/limit_up/open_limit_pool", params={
        "page": 1, "limit": 200, "field": "199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004",
        "filter": "HS,GEM2STAR,ST", "order_field": "330324", "order_type": "0", "date": compact,
    }, headers={"User-Agent": UA}, timeout=8)
    data = payload.get("data")
    if not isinstance(data, dict) or str(data.get("date")).replace("-", "") != compact or not isinstance(data.get("info"), list):
        return {}
    return {str(item["code"]): item for item in data["info"]
            if item.get("code") and item.get("change_tag") == "LIMIT_FAILED"}


def broken_pool(day=None):
    day = S.review_day(day)
    if not S.is_settled(day):
        raise DataNotAvailable(f"{day} 尚无已收盘的炸板池")
    rows = S.pool("zb", day)
    pool_ref = S.LP.raw_ref_of("zb", day) or last_raw_ref()
    if not rows:
        if not S.zt_pool(day):
            raise DataNotAvailable(f"{day} 暂未取得可核验的收盘炸板池")
        return {"date": day, "rows": [], "gaps": [], "pool_ref": pool_ref}

    previous_day = S.prev_trade_date(day)
    previous_pool = S.zt_pool(previous_day) if previous_day else None
    previous = {row["code"] for row in previous_pool} if previous_pool is not None else None
    try:
        ths = _ths_fields(day)
        ths_ref = last_raw_ref()
    except _SOURCE_ERRORS:
        ths, ths_ref = {}, None
    items = []
    for row in rows:
        code = row["code"]
        item = ths.get(code, {})
        rate = _number(item.get("limit_up_suc_rate"))
        topic = item.get("reason_type")
        if rate is not None and not 0 <= rate <= 1:
            rate = None
        cap = row["total_cap"] if row["total_cap"] and row["total_cap"] > 0 else None
        lacks = {}
        if cap is None:
            lacks["total_cap"] = "炸板名单里没有这只的总市值"
        if rate is None:
            lacks["year_seal_rate"] = ("同花顺当日炸板名单没取到" if not ths else "同花顺炸板名单不含北交所" if row["board"] == "北交所"
                                       else "同花顺没给这只的封板率" if item else "同花顺当日炸板名单里没有这只")
        items.append({
            "code": code, "name": row["name"], "board": row["board"], "sector": row["sector"],
            "topic": topic.strip() if isinstance(topic, str) else "",
            "stage": None if previous is None else "chain" if code in previous else "first",
            "close": row["close"], "pct": row["ret"], "turnover": row["turnover"],
            "total_cap": cap, "year_seal_rate": rate,
            "breaks": row["broken_times"], "first_seal": row["first_seal"], "lacks": lacks,
        })
    gaps = []
    why = S.lacks("zb", day, "zbc", "hybk")
    if why:
        gaps.append(f"{why}。")
    if previous is None:
        gaps.append("前一交易日涨停池缺失，板位暂未划分。")
    if all(row["total_cap"] is None for row in items):
        gaps.append("这一天的炸板名单没有总市值这一列。")
    if not ths:
        gaps.append("近一年封板率：同花顺当日炸板名单没取到。")
    return {"date": day, "rows": items, "gaps": gaps,
            "pool_ref": pool_ref, "ths_ref": ths_ref}


def broken_pool_map(result, ctx):
    day = result["date"]
    evidence = [ev(ctx, "review_broken_pool_count", len(result["rows"]), "只", day,
                   as_of=day, raw_ref=result["pool_ref"])]
    for row in result["rows"]:
        for key, unit in (("close", "元"), ("pct", "%"), ("turnover", "%"),
                          ("total_cap", "元"), ("year_seal_rate", "小数")):
            if row[key] is None:
                continue
            source, ref = ("ths", "ths_ref") if key == "year_seal_rate" else ("eastmoney", "pool_ref")
            evidence.append(ev(ctx, f"review_broken_{key}", row[key], unit, day, as_of=day,
                               record_key=row["code"], source=source, raw_ref=result.get(ref)))
    return out(evidence, extra={k: result[k] for k in ("date", "rows", "gaps")},
               status="partial" if result["gaps"] else "ok")
