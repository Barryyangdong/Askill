"""同花顺(10jqka / hexin)源:强势股题材归因 / 北向资金分钟流向 / 涨停揭秘 / 热榜。移植自 a-stock-data SKILL.md §3.1 / §3.2 / §8.2 / §10.2。零鉴权。"""
from __future__ import annotations

import json
import os
import re
import sys
from datetime import datetime
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import TZ_SH, UA  # noqa: E402
from sources._http import http_get, http_json, last_raw_ref  # noqa: E402

_WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/117.0.0.0 Safari/537.36"


def ths_hot_reason(date: Optional[str] = None) -> list[dict]:
    """当日强势股 + 题材归因(reason):[{code, name, reason, close, zhangfu, huanshou, chengjiaoe, market, ...}]"""
    date = date or datetime.now(TZ_SH).strftime("%Y-%m-%d")
    d = http_json(f"http://zx.10jqka.com.cn/event/api/getharden/date/{date}/orderby/date/orderway/desc/charset/GBK/", headers={"User-Agent": _WIN_UA}, timeout=10)
    if d.get("errocode", 0) != 0:
        raise RuntimeError(f"同花顺热点错误: {d.get('errormsg', '')}")
    return d.get("data") or []


def hsgt_realtime() -> dict:
    """沪深股通当日分钟累计净买入(亿元):{times:[...], hgt:[...], sgt:[...]}"""
    d = http_json("https://data.hexin.cn/market/hsgtApi/method/dayChart/", headers={"User-Agent": _WIN_UA, "Host": "data.hexin.cn", "Referer": "https://data.hexin.cn/"}, timeout=10)
    times = d.get("time", []) or []
    return {"times": times, "hgt": (d.get("hgt") or [])[:len(times)], "sgt": (d.get("sgt") or [])[:len(times)]}


def ths_limit_up_pool(date: Optional[str] = None) -> list[dict]:
    """涨停揭秘(涨停原因题材 + 封板成功率 + 板型)。date=YYYYMMDD"""
    date = date or datetime.now(TZ_SH).strftime("%Y%m%d")
    params = {"page": 1, "limit": 200, "field": "199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004", "filter": "HS,GEM2STAR",
              "order_field": "330324", "order_type": "0", "date": date}
    info = (http_json("https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool", params=params, headers={"User-Agent": UA}, timeout=10).get("data") or {}).get("info", []) or []
    out = []
    for it in info:
        ft = it.get("first_limit_up_time")
        out.append({"code": it.get("code"), "name": it.get("name"), "price": it.get("latest"), "pct": it.get("change_rate"), "reason": it.get("reason_type", ""),
                    "board_type": it.get("limit_up_type", ""), "seal_rate": it.get("limit_up_suc_rate"), "break_times": it.get("open_num") or 0, "seal_amount": it.get("order_amount"),
                    "high_days": it.get("high_days", ""), "first_time": datetime.fromtimestamp(int(ft), TZ_SH).strftime("%H:%M:%S") if ft else "", "is_again": it.get("is_again_limit")})
    return out


def ths_hot_list(period: str = "hour") -> list[dict]:
    """同花顺热榜:rank/code/name/heat/pct/rank_chg/concepts/tag。period: hour/day"""
    d = http_json("https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock", params={"stock_type": "a", "type": period, "list_type": "normal"}, headers={"User-Agent": UA}, timeout=10)
    out = []
    for it in (d.get("data") or {}).get("stock_list") or []:
        tag = it.get("tag") or {}
        out.append({"rank": it.get("order"), "code": it.get("code"), "name": it.get("name"), "heat": it.get("rate"), "pct": it.get("rise_and_fall"), "rank_chg": it.get("hot_rank_chg"),
                    "concepts": tag.get("concept_tag") or [], "tag": tag.get("popularity_tag", "")})
    return out


# ---------- 交易所涨跌家数(东财三所家数连不上时的备源) ----------
_REALHEAD = "https://d.10jqka.com.cn/v6/realhead/{code}/last.js"
_REALHEAD_HDR = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
                 "Referer": "https://q.10jqka.com.cn/"}
# 同花顺把整个交易所的涨跌家数挂在指数行情上:上证指数 = 沪市,深证成指 = 深市。北交所的指数这里取不到(12-17 实测回 502)
THS_BREADTH_CODES = {"SH": "zs_1A0001", "SZ": "zs_399001"}


def ths_market_counts(code: str) -> dict:
    """同花顺指数行情里的全交易所涨跌家数:{up, down, total, updated: 'YYYY-MM-DD HH:MM', _raw}。

    字段 38 = 上涨、39 = 下跌、37 = 总家数(含停牌)。12-16 收盘对照东财同一时刻:沪市 37=2359、38=631、39=1678,
    东财 涨 631 / 跌 1678 / 平 45,差的 5 只正是当天停牌的;深市 2941 / 801 / 2072 对东财 801 / 2072 / 67,差 1 只停牌。
    所以这里不单给平盘:上层按「总家数 − 上涨 − 下跌」算,并写明含停牌。
    """
    if code not in THS_BREADTH_CODES.values():
        raise ValueError(f"只认 {'、'.join(THS_BREADTH_CODES.values())}")
    r = http_get(_REALHEAD.format(code=code), headers=_REALHEAD_HDR, timeout=10, ext="js")
    r.raise_for_status()
    ref = last_raw_ref()
    m = re.search(r"\((\{.*\})\)\s*$", r.text, re.S)
    if not m:
        raise ValueError(f"同花顺指数行情不是预期的格式:{r.text[:80]}")
    items = (json.loads(m.group(1)) or {}).get("items") or {}

    def count(key: str) -> Optional[int]:
        v = str(items.get(key) or "")
        return int(v) if v.isdigit() else None

    up, down, total = count("38"), count("39"), count("37")
    updated = str(items.get("updateTime") or "")
    if up is None or down is None or not total or up + down > total:
        raise ValueError(f"同花顺 {code} 的涨跌家数不完整:涨 {up} 跌 {down} 总 {total}")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", updated):
        raise ValueError(f"同花顺 {code} 没给更新时间:{updated[:40]}")
    return {"up": up, "down": down, "total": total, "updated": updated, "_raw": ref}
