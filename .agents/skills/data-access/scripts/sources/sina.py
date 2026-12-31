"""新浪源:复权因子 / 财报三表 / 个股资金流(备源)/ ETF 期权链(合约清单 + T 型报价 + 希腊字母)。移植自 a-stock-data SKILL.md §1.4 / §6.4 / §9.1 / 备用源。零鉴权。"""
from __future__ import annotations

import json
import os
import re
import sys
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import UA, norm_ticker  # noqa: E402
from sources._http import DataNotAvailable, dump_json_bytes, http_get, http_json, last_raw_ref, record_raw  # noqa: E402

_HDR = {"User-Agent": "Mozilla/5.0", "Referer": "https://finance.sina.com.cn/"}
SINA_OPT_HDR = {"Referer": "https://stock.finance.sina.com.cn/", "User-Agent": UA}


def _sina_symbol(code: str) -> str:
    digits, market = norm_ticker(code, stock_only=False)
    return f"{market.lower()}{digits}"


# ---------- 1.4 复权因子 ----------
def sina_adjust_factor(code: str, kind: str = "qfq") -> list[dict]:
    """复权因子序列(最新在前):[{date, factor}];kind=qfq 前复权(因子为除数)| hfq 后复权(乘数)。"""
    if kind not in ("qfq", "hfq"):
        raise ValueError(f"kind 只能是 'qfq' 或 'hfq',收到 {kind!r}")
    symbol = _sina_symbol(code)
    text = http_get(f"https://finance.sina.com.cn/realstock/company/{symbol}/{kind}.js", headers=_HDR, timeout=10, ext="js").text
    return parse_adjust_factor_js(text, f"{symbol}/{kind}")


def parse_adjust_factor_js(text: str, label: str = "") -> list[dict]:
    """解析新浪复权因子 js 原文(落盘的 raw 也是它)。回测 / K 线工具读 raw 时用同一份解析,不另写一份。"""
    brace = text.find("{")
    if brace < 0:
        raise RuntimeError(f"新浪复权因子响应无 JSON({label}): {text[:120]}")
    data, _ = json.JSONDecoder().raw_decode(text[brace:])
    return [{"date": it["d"], "factor": float(it["f"])} for it in data.get("data", [])]


def apply_adjust(bars: list[dict], factors: list[dict], kind: str = "qfq", price_keys=("open", "high", "low", "close")) -> list[dict]:
    """把复权因子套到不复权 K 线(list[dict],含 date)。qfq: 价 ÷ factor;hfq: 价 × factor。因子为空 / 未覆盖 → 显式失败,绝不原样放行。"""
    if kind not in ("qfq", "hfq"):
        raise ValueError(f"kind 只能是 'qfq' 或 'hfq',收到 {kind!r}")
    if not factors:
        raise ValueError("复权因子列表为空,无法复权(新浪对不支持的标的返回空 data),不要用未复权价继续计算")
    if hasattr(bars, "to_dict"):
        bars = bars.to_dict("records")
    rows = []
    for b in bars:
        r = dict(b)
        dk = "date" if "date" in r else ("datetime" if "datetime" in r else None)
        if dk is None:
            raise ValueError(f"每根 K 线需含 date/datetime 键,实际键={sorted(r)}")
        r["date"] = str(r[dk])[:10]
        rows.append(r)
    fac = sorted(factors, key=lambda x: x["date"])
    out, i, cur = [], 0, None
    for bar in sorted(rows, key=lambda b: b["date"]):
        while i < len(fac) and fac[i]["date"] <= bar["date"]:
            cur = fac[i]["factor"]
            i += 1
        if cur is None:
            raise RuntimeError(f"K 线日期 {bar['date']} 早于因子序列最早日 {fac[0]['date']},无法复权")
        if cur == 0:
            raise RuntimeError(f"复权因子为 0({bar['date']}),无法换算")
        nb = dict(bar)
        for k in price_keys:
            if k in nb and nb[k] is not None:
                nb[k] = round(float(nb[k]) / cur if kind == "qfq" else float(nb[k]) * cur, 4)
        nb["adj_factor"] = cur
        out.append(nb)
    return out


# ---------- 6.4 财报三表 ----------
def sina_financial_report(code: str, report_type: str = "lrb", num: int = 8) -> list[dict]:
    """report_type: fzb 资产负债表 / lrb 利润表 / llb 现金流量表;返回按报告期倒序 [{报告期, <科目>: 原始字符串, <科目>_同比: ...}]"""
    if report_type not in ("fzb", "lrb", "llb"):
        raise ValueError("report_type 只能是 fzb / lrb / llb")
    digits, market = norm_ticker(code, stock_only=True)
    params = {"paperCode": f"{market.lower()}{digits}", "source": report_type, "type": "0", "page": "1", "num": str(num)}
    j = http_json("https://quotes.sina.cn/cn/api/openapi.php/CompanyFinanceService.getFinanceReport2022", params=params, headers={"User-Agent": UA}, timeout=15) or {}
    report_list = ((j.get("result") or {}).get("data") or {}).get("report_list") or {}
    rows = []
    for period in sorted(report_list.keys(), reverse=True)[:num]:
        obj = report_list[period] or {}
        rec = {"报告期": f"{period[:4]}-{period[4:6]}-{period[6:8]}"}
        for it in obj.get("data", []) or []:
            title = it.get("item_title", "")
            if not title or it.get("item_value") is None:
                continue
            rec[title] = it.get("item_value")
            tb = it.get("item_tongbi")
            if tb not in (None, ""):
                rec[title + "_同比"] = tb
        rows.append(rec)
    return rows


# ---------- 备源:个股资金流(日度) ----------
def sina_fund_flow(code: str, days: int = 60) -> list[dict]:
    """新浪个股资金流(日度):[{date, close, net_amount, turnover}](东财 push2his 不通时的备源)"""
    digits, market = norm_ticker(code, stock_only=True)
    url = f"https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.ssl_qsfx_zjlrqs?page=1&num={days}&sort=opendate&asc=0&daima={market.lower()}{digits}"
    t = http_get(url, headers={"User-Agent": UA, "Referer": "https://finance.sina.com.cn/"}, timeout=15, ext="json").text
    if "[" not in t:
        raise RuntimeError(f"新浪资金流响应异常: {t[:120]}")
    arr = json.loads(t[t.index("["): t.rindex("]") + 1])
    return [{"date": x.get("opendate"), "close": x.get("trade"), "net_amount": x.get("netamount"), "turnover": x.get("turnover")} for x in arr]


# ---------- 9.1 ETF 期权 ----------
def _opt_f(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return x


def _sina_hq_multi(params: list[str]) -> dict[str, Any]:
    """hq.sinajs.cn 批量取值:{参数名: 逗号分隔的值列表}(GBK);键 "_raw" = 本次响应的 raw_ref。"""
    if not params:
        return {}
    r = http_get(f"https://hq.sinajs.cn/list={','.join(params)}", headers=SINA_OPT_HDR, timeout=10, encoding="gbk", ext="txt")
    out: dict[str, Any] = {"_raw": getattr(r, "_vra_raw_ref", None)}
    for line in r.text.split(";"):
        m = re.search(r"hq_str_([^=]+)=\"([^\"]*)\"", line)
        if m:
            out[m.group(1)] = m.group(2).split(",") if m.group(2) else []
    return out


def sina_option_codes(underlying: str = "510050", call: bool = True) -> dict:
    """ETF 期权合约清单 {月份 YYMM: [合约代码]},首个 key 为近月。underlying: 510050/510300/588000/510500"""
    cate = {"510050": "50ETF", "510300": "300ETF", "588000": "科创50ETF", "510500": "500ETF"}.get(underlying, "50ETF")
    d = http_json(f"https://stock.finance.sina.com.cn/futures/api/openapi.php/StockOptionService.getStockName?exchange=null&cate={cate}", headers=SINA_OPT_HDR, timeout=10)
    months = (((d or {}).get("result") or {}).get("data") or {}).get("contractMonth") or []
    months = [m.replace("-", "")[2:] for m in months[1:]]
    flag = "OP_UP_" if call else "OP_DOWN_"
    lists = _sina_hq_multi([f"{flag}{underlying}{m}" for m in months])
    out = {}
    for m in months:
        codes = [c.replace("CON_OP_", "") for c in lists.get(f"{flag}{underlying}{m}", []) if c.startswith("CON_OP_")]
        if codes:
            out[m] = codes
    return out


def _parse_tquote(v: list) -> dict:
    if len(v) < 43:
        return {}
    return {"bid_vol": _opt_f(v[0]), "bid": _opt_f(v[1]), "last": _opt_f(v[2]), "ask": _opt_f(v[3]), "ask_vol": _opt_f(v[4]), "open_interest": _opt_f(v[5]), "pct": _opt_f(v[6]), "strike": _opt_f(v[7]),
            "prev_close": _opt_f(v[8]), "open": _opt_f(v[9]), "limit_up": _opt_f(v[10]), "limit_down": _opt_f(v[11]), "name": v[37], "amplitude": _opt_f(v[38]), "high": _opt_f(v[39]), "low": _opt_f(v[40]),
            "volume": _opt_f(v[41]), "amount": _opt_f(v[42])}


def _parse_greeks(raw: list) -> dict:
    if len(raw) < 16:
        return {}
    v = [raw[0]] + raw[4:]
    return {"name": v[0], "volume": _opt_f(v[1]), "delta": _opt_f(v[2]), "gamma": _opt_f(v[3]), "theta": _opt_f(v[4]), "vega": _opt_f(v[5]), "iv": _opt_f(v[6]), "high": _opt_f(v[7]), "low": _opt_f(v[8]),
            "trade_code": v[9], "strike": _opt_f(v[10]), "last": _opt_f(v[11]), "theory": _opt_f(v[12])}


def sina_option_chain(underlying: str = "510050", side: str = "call", month: Optional[str] = None, max_contracts: int = 40) -> dict:
    """某月(默认近月)全部合约的 T 型报价 + 希腊字母:{underlying, side, month, months, contracts:[{code, tquote, greeks}]}"""
    by_month = sina_option_codes(underlying, call=(side == "call"))
    if not by_month:
        raise DataNotAvailable(f"{underlying} 无期权合约清单(非 ETF 期权标的或源变更)")
    month = month or next(iter(by_month))
    if month not in by_month:
        raise ValueError(f"月份 {month} 无合约,可选 {list(by_month)}")
    codes = by_month[month][:max_contracts]
    tq = _sina_hq_multi([f"CON_OP_{c}" for c in codes])
    gk = _sina_hq_multi([f"CON_SO_{c}" for c in codes])
    contracts = [{"code": c, "tquote": _parse_tquote(tq.get(f"CON_OP_{c}", [])), "greeks": _parse_greeks(gk.get(f"CON_SO_{c}", [])), "_raw_tq": tq.get("_raw"), "_raw_gk": gk.get("_raw")} for c in codes]
    return {"underlying": underlying, "side": side, "month": month, "months": list(by_month), "contracts": contracts}


# ---------- 美股日 K(global-stock-data §2.1) ----------
def us_stock_kline_sina(ticker: str, num: int = 120) -> list[dict]:
    """新浪美股日 K(可回溯到 1984):[{date, open, high, low, close, volume}]"""
    from sources._http import assert_us_ticker
    t = http_get("https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var/US_MinKService.getDailyK", params={"symbol": assert_us_ticker(ticker), "num": num},
                 headers={"Referer": "https://finance.sina.com.cn/", "User-Agent": UA}, timeout=15, ext="js").text
    m = re.search(r"\((\[.+\])\)", t, re.S)
    if not m:
        return []
    return [{"date": it.get("d"), "open": float(it.get("o", 0)), "high": float(it.get("h", 0)), "low": float(it.get("l", 0)), "close": float(it.get("c", 0)), "volume": int(float(it.get("v", 0) or 0))}
            for it in json.loads(m.group(1))]



# ---------- 复盘备源:全市场成交额榜 / 板块资金流(东财列表接口 2026-09-22 起大面积取不到) ----------
_SINA_JSON = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/"
_SINA_HDR = {"User-Agent": UA, "Referer": "https://finance.sina.com.cn/"}


def _sina_list(path: str, params: dict) -> list:
    t = http_get(_SINA_JSON + path, params=params, headers=_SINA_HDR, timeout=15, ext="json").text
    if "[" not in t:
        raise RuntimeError(f"新浪{path}响应异常: {t[:120]}")
    arr = json.loads(t[t.index("["): t.rindex("]") + 1])
    if not isinstance(arr, list):
        raise RuntimeError(f"新浪{path}不是列表")
    return arr


def _f(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def sina_turnover_rank(top_n: int = 20) -> dict:
    """新浪「沪深京 A 股」(hs_a 节点,含北交所)按成交额降序前 N 只;东财成交额榜连不上时的候补(eastmoney._turnover_backup)。

    {total, returned, last_tick: 'HH:MM:SS', rows: [{rank, code, name, price, pct(%), amount(元), mcap(元), float_cap(元), turnover_rate(%), _raw}]}
    ⚠️ 新浪市值字段单位是**万元**,这里换成元,和东财成交额榜同口径;新浪不给行业。
    ⚠️ 新浪逐只行情只有时刻(ticktime)没有日期:last_tick 是这几只里最晚的那个,数据日由调用方按交易日历定。
    成交额全是 0(开盘前新浪已换成当天、还没成交)就不交,不给一张假的榜。
    ⚠️ 客观公开榜单,非推荐、非预测。
    """
    top_n = int(top_n)
    if not 1 <= top_n <= 100:
        raise ValueError("top_n 须在 1~100 之间")
    params = {"page": 1, "num": top_n, "sort": "amount", "asc": 0, "node": "hs_a", "symbol": "", "_s_r_a": "page"}
    try:
        arr = _sina_list("Market_Center.getHQNodeData", params)
    except (OSError, RuntimeError):  # 新浪偶尔断开复用的连接(12-17 实测):再取一次
        arr = _sina_list("Market_Center.getHQNodeData", params)
    ref = last_raw_ref()
    total = None
    try:
        total = int(str(http_get(_SINA_JSON + "Market_Center.getHQNodeStockCount", params={"node": "hs_a"}, headers=_SINA_HDR, timeout=10, ext="json").text).strip().strip('"'))
    except (ValueError, OSError, RuntimeError):
        total = None  # 只影响「共 N 只」那句说明
    rows = []
    ticks = []
    for i, x in enumerate(arr[:top_n]):
        if not isinstance(x, dict) or not re.fullmatch(r"\d{6}", str(x.get("code") or "")):
            continue
        mul = lambda v: None if _f(v) is None else _f(v) * 1e4  # noqa: E731  万元 → 元
        rows.append({"rank": i + 1, "code": str(x["code"]), "name": str(x.get("name") or ""), "price": _f(x.get("trade")), "pct": _f(x.get("changepercent")),
                     "amount": _f(x.get("amount")), "mcap": mul(x.get("mktcap")), "float_cap": mul(x.get("nmc")), "turnover_rate": _f(x.get("turnoverratio")), "_raw": ref})
        tick = str(x.get("ticktime") or "")
        if re.fullmatch(r"\d{2}:\d{2}:\d{2}", tick):
            ticks.append(tick)
    if rows and not any((r["amount"] or 0) > 0 for r in rows):
        raise DataNotAvailable("新浪成交额榜的成交额都是 0(可能还没开盘)")
    return {"total": total, "returned": len(rows), "last_tick": max(ticks) if ticks else "", "rows": rows}


_SINA_BK = {"industry": "0", "concept": "1"}


def sina_board_flow(board_type: str = "industry") -> dict:
    """新浪板块资金流(当日,不认日期):{board_type, rows: [{rank, code, name, change_pct(%), net, inflow, outflow(元), net_ratio(%), leader, leader_pct(%)}]}

    🔴 口径和东财「主力净额」不同:这里是新浪的「流入 − 流出」,板块也是新浪自己的分类(行业约 48 个)。
       两边的数不能互相比较,也不能接起来画趋势。
    """
    if board_type not in _SINA_BK:
        raise ValueError(f"board_type 须为 {list(_SINA_BK)}")
    arr = _sina_list("MoneyFlow.ssl_bkzj_bk", {"page": 1, "num": 500, "sort": "netamount", "asc": 0, "fenlei": _SINA_BK[board_type]})
    ref = last_raw_ref()
    pct = lambda v: None if _f(v) is None else round(_f(v) * 100, 4)  # noqa: E731  新浪给的是小数(0.0123 = 1.23%)
    rows = []
    for i, x in enumerate(arr):
        if not isinstance(x, dict) or not x.get("name"):
            continue
        rows.append({"rank": i + 1, "code": str(x.get("category") or ""), "name": str(x["name"]), "change_pct": pct(x.get("avg_changeratio")),
                     "net": _f(x.get("netamount")), "inflow": _f(x.get("inamount")), "outflow": _f(x.get("outamount")), "net_ratio": pct(x.get("ratioamount")),
                     "leader": str(x.get("ts_name") or ""), "leader_pct": pct(x.get("ts_changeratio")), "_raw": ref})
    return {"board_type": board_type, "rows": rows}



# ---------- 指数日线、北交所涨跌家数(东财 push2 / push2his 连不上时的备源) ----------
_KLINE = "https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData"


def _close2(v: Any) -> Optional[float]:
    """新浪三位小数的价格按十进制四舍五入到两位:'824.545' → 824.55(浮点 round 得 824.54)。不是数就回 None。"""
    try:
        d = Decimal(str(v).strip())
    except (InvalidOperation, ValueError):
        return None
    if not d.is_finite():
        return None
    return float(d.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def sina_index_daily(symbol: str, count: int) -> list[dict]:
    """新浪 A 股指数日线(不复权):[{date, close, _raw}],旧 → 新;symbol 带交易所前缀,如 bj899050、sh000001。

    北证50 腾讯只给最新一根,新浪有完整历史(12-17 实测 320 根)。收盘价新浪给三位小数,指数公布的是两位,
    按十进制四舍五入到两位('824.545' → 824.55;浮点 round 会舍成 824.54)。12-17 对近 120 个交易日:
    - 北证50:新浪的三位小数就是准数,四舍五入后逐日和东财一致(浮点取整时有 3 天少 0.01);
    - 上证、深证各指数:新浪的三位小数本身是从更多位取整来的('4027.265',公布的是 4027.26),第三位是 5 的那些天
      (上证 130 天里 16 天)怎么取都有一半差 0.01。这些指数先取腾讯,新浪只在腾讯取不到时才用。
    盘中最后一根是没收完的当天。
    """
    if not re.fullmatch(r"(?:sh|sz|bj)\d{6}", symbol):
        raise ValueError("symbol 须是 sh / sz / bj 加 6 位代码")
    count = int(count)
    if not 1 <= count <= 1000:
        raise ValueError("count 须在 1~1000 之间")
    t = http_get(_KLINE, params={"symbol": symbol, "scale": "240", "ma": "no", "datalen": str(count)}, headers=_HDR, timeout=15, ext="json").text
    ref = last_raw_ref()
    arr = json.loads(t) if t.strip() else None
    if arr is None:
        raise DataNotAvailable(f"新浪没有 {symbol} 的日线")
    if not isinstance(arr, list):
        raise ValueError(f"新浪日线返回的不是列表:{t[:80]}")
    rows = []
    for bar in arr:
        day = str((bar or {}).get("day") or "")[:10]
        close = _close2((bar or {}).get("close"))
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) and close and close > 0:
            rows.append({"date": day, "close": close, "_raw": ref})
    if not rows:
        raise DataNotAvailable(f"新浪 {symbol} 日线是空的")
    return rows


def sina_bse_breadth() -> dict:
    """北交所全部股票此刻的涨、跌、平家数:{up, down, flat, total, last_tick: 'HH:MM:SS', _raw}。

    新浪 hs_bjs 节点按代码顺序逐页翻完(每页最多 100 只,北交所 4 页上下)。平盘 = 涨跌幅为 0 的,含停牌
    (新浪的停牌股现价等于昨收、涨跌幅 0、成交量 0)。12-16 收盘实测 359 只:涨 97 / 跌 245 / 平 17,和东财同一时刻一致。
    翻完的只数和新浪报的总数对不上(翻页时正好有新股挂牌)就不交,不给半份。last_tick 是成交过的那些里最晚的一笔,
    调用方靠它认是哪一天的(停牌的不算:它的时刻可能停在以前某一天)。
    """
    t = http_get(_SINA_JSON + "Market_Center.getHQNodeStockCount", params={"node": "hs_bjs"}, headers=_SINA_HDR, timeout=10, ext="json").text
    total = int(t.strip().strip('"'))
    if not 50 <= total <= 3000:
        raise ValueError(f"新浪报的北交所只数不对:{total}")
    pct: dict[str, float] = {}
    last_tick = ""
    for page in range(1, total // 100 + 2):
        params = {"page": page, "num": 100, "sort": "symbol", "asc": 1, "node": "hs_bjs", "symbol": "", "_s_r_a": "page"}
        try:
            arr = _sina_list("Market_Center.getHQNodeData", params)
        except Exception:  # noqa: BLE001  连着翻几页,新浪偶尔断开复用的连接(12-17 实测):这一页再取一次
            arr = _sina_list("Market_Center.getHQNodeData", params)
        for row in arr:
            sym = str((row or {}).get("symbol") or "")
            p = _f((row or {}).get("changepercent"))
            if not re.fullmatch(r"bj\d{6}", sym) or p is None:
                raise ValueError(f"新浪北交所行情缺字段:{sym or row}")
            pct[sym] = p
            tick = str(row.get("ticktime") or "")
            if re.fullmatch(r"\d{2}:\d{2}:\d{2}", tick) and tick > last_tick and _f(row.get("volume")):
                last_tick = tick
    if len(pct) != total:
        raise RuntimeError(f"新浪北交所翻完 {len(pct)} 只,和它报的 {total} 只对不上")
    up = sum(1 for v in pct.values() if v > 0)
    down = sum(1 for v in pct.values() if v < 0)
    res = {"up": up, "down": down, "flat": total - up - down, "total": total, "last_tick": last_tick}
    res["_raw"] = record_raw(dump_json_bytes({"node": "hs_bjs", **res}), "json", url=_SINA_JSON + "Market_Center.getHQNodeData?node=hs_bjs", kind="extracted")
    return res

# ---------- 个股新闻(东财个股新闻取不到时的独立备源) ----------
_NEWS_ROW = re.compile(r"(\d{4}-\d{2}-\d{2})(?:&nbsp;|\s)+(\d{2}:\d{2})(?:&nbsp;|\s)*<a[^>]*href=['\"](https?://[^'\"\s]+)['\"][^>]*>(.*?)</a>", re.S)


def sina_stock_news(code: str, page_size: int = 20) -> list[dict]:
    """新浪个股资讯列表页:[{title, time(YYYY-MM-DD HH:MM 北京时间), url, source="新浪财经"}],最新在前。
    只取列表页上的标题、时间、原文链接,不读正文;页面没有列表时报错,不当成没有新闻。"""
    if type(page_size) is not int or not 1 <= page_size <= 60:
        raise ValueError("page_size 必须为 1..60 的整数")
    symbol = _sina_symbol(code)
    r = http_get(f"https://vip.stock.finance.sina.com.cn/corp/go.php/vCB_AllNewsStock/symbol/{symbol}.phtml", headers=_HDR, timeout=15, encoding="gbk", ext="html")
    r.raise_for_status()
    return parse_stock_news_html(r.text, page_size, getattr(r, "_vra_raw_ref", None))


def parse_stock_news_html(text: str, page_size: int = 20, raw_ref: Optional[str] = None) -> list[dict]:
    from html import unescape
    start = text.find('class="datelist"')
    if start < 0:
        raise RuntimeError("新浪个股资讯页没有新闻列表(页面结构变了或被拦截)")
    end = text.find("</ul>", start)
    rows = []
    for day, hm, url, title in _NEWS_ROW.findall(text[start: end if end > 0 else None]):
        title = unescape(re.sub(r"<[^>]+>", "", title)).strip()
        if title:
            rows.append({"title": title, "time": f"{day} {hm}", "url": url, "source": "新浪财经", "_raw": raw_ref})
        if len(rows) >= page_size:
            break
    return rows
