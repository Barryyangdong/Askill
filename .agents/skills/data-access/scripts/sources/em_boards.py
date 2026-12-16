"""东财板块与个股的盘中读数:盯盘「腾讯 → 东财 → 新浪」候补里的东财那一级。零鉴权。

每个函数都有两条路(routes),按给的顺序试,前一条失败才走下一条;每条路的失败原因都写进返回的 route_errors,上层据此记健康、进冷却:
- push2:东财行情主机(push2 / push2delay / push2his)。字段最全。本项目开发机这几个主机一直 502 或连不上(疑似按出口地域拦),
  所以这一路只用夹具测过(tests/fixtures/em_boards/),字段口径照东财公开接口和开源实现 akshare 的用法。
- relay:东财数据页自己用的转发接口 data.eastmoney.com/dataapi/bkzj/getbkzj(东财「板块资金」页的图表就取它),
  原样转发 push2 的 clist,但**一次只给一个字段**(key=字段号,外加代码 f12 / 市场 f13 / 名称 f14)、**一次最多 600 行**、
  数值不做小数换算(涨跌幅 f3 是百分数 × 100,价格 f2 是元 × 100)。开发机上能取到,这一路是真实请求验证过的。

口径(源站原样,只做上面说的小数换算):
- 主力净额 f62(元)= 超大单净额 f66 + 大单净额 f72,大小单按东财自己的阈值划(和腾讯「逐笔单笔 ≥ 20 万元或 ≥ 6 万股」不是一个算法,
  同一只票两家的主力净额会不一样,不能拼接、不能互相比较)。
- 板块是东财自己的分类(概念 / 行业一二三级,BK 开头)。盯盘的题材名单只用腾讯那一套,东财板块只按名称映射过去补成分、当对照。
- 市场:只给东财的市场号 f13(1 = 沪,0 = 深或北),不在这里按代码猜沪深北;上层用题材名单里带前缀的代码去对。

个股分时(trends2)2026-12-16 开发机连得上 push2his,和腾讯分时逐分钟比过(沪主板、深主板、创业板、科创板、北交所):价、昨收一致;
均价用东财自己给的 f58(和腾讯按累计成交额 ÷ 累计股数算的逐分钟差不过 0.001 元);成交量东财一律按手给(腾讯的科创板按股)。

只取数;取不到就抛错或标缺,不写成 0。源站回得好好的、只是没有这只 / 这一天的序列,抛 DataNotAvailable,和被拦、超时分开。
"""
from __future__ import annotations

import os
import re
import sys
from datetime import datetime
from typing import Any, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import EM_PUSH2_HOSTS, EM_PUSH2HIS_HOSTS, TZ_SH, UA  # noqa: E402
from sources._http import DataNotAvailable, em  # noqa: E402
from sources.mappers import ev, extracted, out  # noqa: E402

# 转发排在前面:网站版服务器上 push2 / push2delay 的 clist 连接几乎全被断开(2026-12-15 线上逐个试过:板块榜、成分、逐只主力净额走 push2 全断,
# 走转发都取到),转发一次就能带上全部字段,口径和 push2 一样。push2 留作候补
ROUTES = ("relay", "push2")
ROUTE_LABEL = {"push2": "东财 push2", "relay": "东财数据页转发"}
_REF = {"User-Agent": UA, "Referer": "https://data.eastmoney.com/bkzj/hy.html"}
_RELAY = "https://data.eastmoney.com/dataapi/bkzj/getbkzj"
RELAY_CAP = 600
_CLIST = "/api/qt/clist/get"
_ULIST = "/api/qt/ulist.np/get"
_TRENDS = "/api/qt/stock/trends2/get"
_KLINE = "/api/qt/stock/kline/get"
_FFLOW = "/api/qt/stock/fflow/kline/get"
_DETAILS = "/api/qt/stock/details/get"
# 沪深京 A 股(沪主板、科创、深主板、创业板、北交所)
A_FS = "m:1+t:2,m:1+t:23,m:0+t:6,m:0+t:80,m:0+t:81+s:2048"
BOARD_KINDS = {"concept": "m:90+t:3", "industry1": "m:90+s:2", "industry2": "m:90+s:4", "industry3": "m:90+s:8"}
_BK = re.compile(r"BK\d{4}")
_STOCK = re.compile(r"(?:sh|sz|bj)\d{6}")
MEMBER_CODES_MAX = 40
SERIES_CODES_MAX = 12
SERIES_PARTS = ("minute", "fund", "kline")
QUOTE_CODES_MAX = 100
AUCTION_CODES_MAX = 60
_PAGE_MAX = 80
# 按成分股家数拼组时留的余量:家数用的是上涨 + 下跌 + 平盘,停牌的不在里面
_PACK = 520


def _f(v: Any) -> Optional[float]:
    if v is None or v == "-" or isinstance(v, bool):
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x == x and x not in (float("inf"), float("-inf")) else None


def _routes(routes: Any) -> tuple:
    if routes is None:
        return ROUTES
    if not isinstance(routes, list) or not routes or any(r not in ROUTES for r in routes):
        raise ValueError(f"routes 须为 {list(ROUTES)} 的非空子集")
    return tuple(dict.fromkeys(routes))


def _why(e: Exception) -> str:
    return f"{type(e).__name__}: {str(e)[:120]}"


def _hosts_json(hosts: tuple, path: str, params: dict, timeout: int = 10) -> dict:
    """按主机顺序试;HTTP 不是 200、不是 JSON、rc 不为 0 都算这台没取到。全失败抛出,原因写清楚每台主机。"""
    errs = []
    for h in hosts:
        try:
            r = em(f"https://{h}{path}", params=params, headers={"User-Agent": UA, "Referer": "https://quote.eastmoney.com/"}, timeout=timeout, ext="json")
            if r.status_code != 200:
                errs.append(f"{h} HTTP {r.status_code}")
                continue
            j = r.json()
            if not isinstance(j, dict) or j.get("rc") not in (0, None):
                errs.append(f"{h} rc={j.get('rc') if isinstance(j, dict) else '?'}")
                continue
            return j
        except Exception as e:  # noqa: BLE001 —— 换主机,全败再抛
            errs.append(f"{h} {_why(e)}")
    raise RuntimeError(";".join(errs) or "没有可用的东财主机")


def _clist(fs: str, fields: str, fid: str = "f62") -> tuple[list[dict], int]:
    """push2 clist 翻页到 total。页大小以第一页实际回的条数为准(东财实际一页 100 条,不认请求的 pz)。"""
    base = {"pz": "100", "po": "1", "np": "1", "fltt": "2", "invt": "2", "fid": fid, "fs": fs, "fields": fields}
    rows: list[dict] = []
    total = 0
    size = 0
    for pn in range(1, _PAGE_MAX + 1):
        d = _hosts_json(EM_PUSH2_HOSTS, _CLIST, {**base, "pn": str(pn)}).get("data") or {}
        got = [x for x in (d.get("diff") or []) if isinstance(x, dict)]
        total = int(_f(d.get("total")) or 0) or total
        rows += got
        size = size or len(got)
        if not got or len(got) < size or (total and len(rows) >= total):
            break
    if not rows:
        raise RuntimeError(f"东财 push2 {fs} 是空的")
    return rows, total


def _relay(key: str, code: str) -> tuple[list[dict], int]:
    """data.eastmoney.com 的板块资金转发。key 可以是逗号分隔的多列:按第一列降序,回 key 里列出的每一列(外加 f12 / f13 / f14)。
    它不认 fltt:价格、涨跌幅是乘了 100 的整数(实测 2026-12-15:f2=2459 即 24.59 元,f3=563 即 5.63%),金额、市值、家数原样。"""
    r = em(_RELAY, params={"key": key, "code": code}, headers=_REF, timeout=12, ext="json")
    if r.status_code != 200:
        raise RuntimeError(f"data.eastmoney.com HTTP {r.status_code}")
    j = r.json()
    if not isinstance(j, dict) or j.get("rc") != 0 or not isinstance(j.get("data"), dict):
        raise RuntimeError(f"东财数据页转发返回 rc={j.get('rc') if isinstance(j, dict) else '?'}")
    d = j["data"]
    rows = [x for x in (d.get("diff") or []) if isinstance(x, dict)]
    return rows, int(_f(d.get("total")) or 0) or len(rows)


def _stamp(ts: Any) -> str:
    """东财的 f124(秒级时间戳)→ 北京时间 YYYYMMDDHHMMSS;不像时间戳就空串。"""
    t = _f(ts)
    if t is None or not 1e9 < t < 4102444800:
        return ""
    return datetime.fromtimestamp(t, TZ_SH).strftime("%Y%m%d%H%M%S")


def _latest(rows: list[dict]) -> str:
    stamps = sorted(s for s in (_stamp(x.get("f124")) for x in rows) if s)
    return stamps[-1] if stamps else ""


def _pct(v: Any) -> Optional[float]:
    """转发那一路的涨跌幅是乘了 100 的整数"""
    x = _f(v)
    return None if x is None else round(x / 100, 2)


def _est(x: dict) -> Optional[int]:
    parts = [_f(x.get(k)) for k in ("f104", "f105", "f106")]
    return None if all(p is None for p in parts) else int(sum(p or 0 for p in parts))


def _try(routes: tuple, impls: dict) -> tuple[Any, str, dict]:
    errors: dict[str, str] = {}
    for route in routes:
        try:
            return impls[route](), route, errors
        except Exception as e:  # noqa: BLE001 —— 记下这一路为什么不行,换下一路
            errors[route] = _why(e)
    raise RuntimeError(";".join(f"{ROUTE_LABEL[k]}:{v}" for k, v in errors.items()) or "没有可走的路")


# ---------------------------------------------------------------- 板块榜


def board_list(board_type: str = "all", routes: Any = None, with_counts: bool = False) -> dict:
    """东财板块榜。board_type: concept / industry1 / industry2 / industry3 / all。

    返回 {boards: [{code(BK…), name, kind, pct(%), main_net_yuan, amount_yuan|None, up|None, down|None, members_est|None}], source_time(YYYYMMDDHHMMSS,取不到空串),
    route(relay|push2), route_errors: {route: 原因}}。两路字段一样;转发那一路每类一次请求就带上全部列。
    with_counts:members_est = 上涨 + 下跌 + 平盘家数之和(停牌的不在里面,所以是估计)。
    """
    kinds = tuple(BOARD_KINDS) if board_type == "all" else (board_type,)
    if any(k not in BOARD_KINDS for k in kinds):
        raise ValueError(f"board_type 须为 {list(BOARD_KINDS)} 或 all")

    def push2() -> tuple[list[dict], str]:
        boards, raw = [], []
        for k in kinds:
            rows, _ = _clist(BOARD_KINDS[k], "f3,f6,f12,f14,f62,f104,f105,f106,f124")
            raw += rows
            boards += [{"code": str(x["f12"]), "name": str(x.get("f14") or ""), "kind": k, "pct": _f(x.get("f3")), "main_net_yuan": _f(x.get("f62")),
                        "amount_yuan": _f(x.get("f6")), "up": _f(x.get("f104")), "down": _f(x.get("f105")),
                        "members_est": _est(x) if with_counts else None} for x in rows if _BK.fullmatch(str(x.get("f12") or ""))]
        return boards, _latest(raw)

    def relay() -> tuple[list[dict], str]:
        boards, raw = [], []
        for k in kinds:
            rows, _ = _relay("f62,f3,f6,f104,f105,f106,f124", BOARD_KINDS[k])
            raw += rows
            boards += [{"code": str(x["f12"]), "name": str(x.get("f14") or ""), "kind": k, "pct": _pct(x.get("f3")),
                        "main_net_yuan": _f(x.get("f62")), "amount_yuan": _f(x.get("f6")), "up": _f(x.get("f104")), "down": _f(x.get("f105")),
                        "members_est": _est(x) if with_counts else None} for x in rows if _BK.fullmatch(str(x.get("f12") or ""))]
        return boards, _latest(raw)

    (boards, stamp), route, errors = _try(_routes(routes), {"push2": push2, "relay": relay})
    if not boards:
        raise ValueError("东财板块榜是空的")
    return {"board_type": board_type, "boards": boards, "source_time": stamp, "route": route, "route_errors": errors}


def board_list_map(result: dict, ctx: dict) -> dict:
    ref = extracted(ctx, result)
    stamp = result.get("source_time") or ""
    period = f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}" if stamp else (ctx.get("as_of") or "")
    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
    kinds: dict[str, int] = {}
    for b in result["boards"]:
        kinds[b["kind"]] = kinds.get(b["kind"], 0) + 1
    evs = [ev(mctx, "board_count", n, "个", period, record_key=k, raw_ref=ref,
              note=f"东财板块榜({ROUTE_LABEL[result['route']]});主力净额单位元,= 超大单 + 大单(东财阈值)") for k, n in kinds.items()]
    missing = [{"field": "route", "record_key": k, "reason": v} for k, v in (result.get("route_errors") or {}).items()]
    if not stamp:
        missing.append({"field": "source_time", "reason": "板块行情时间没取到,不知道这份榜是哪天的"})
    return out(evs, extra={"result": result}, missing=missing, status="partial" if missing else None)


# ---------------------------------------------------------------- 板块成分


def _member(x: dict, scaled: bool) -> Optional[dict]:
    code = str(x.get("f12") or "")
    if not re.fullmatch(r"\d{6}", code):
        return None
    mkt = _f(x.get("f13"))
    price, pct = _f(x.get("f2")), _f(x.get("f3"))
    if scaled:   # 转发那一路数值没做小数换算
        price = None if price is None else round(price / 100, 2)
        pct = None if pct is None else round(pct / 100, 2)
    return {"code": code, "mkt": None if mkt is None else int(mkt), "name": str(x.get("f14") or ""), "price": price, "pct": pct,
            "main_net_yuan": _f(x.get("f62")), "float_cap_yuan": _f(x.get("f21")), "total_cap_yuan": _f(x.get("f20"))}


def _relay_all(key: str, fs: str) -> tuple[list[dict], int, bool]:
    """转发一次最多 600 行:超了就按沪 / 深北拆开再取。返回 (行, 源站说的总数, 是否取全)。"""
    rows, total = _relay(key, fs)
    if total <= RELAY_CAP:
        return rows, total, len(rows) >= total
    got: dict[str, dict] = {}
    for part in ("m:1", "m:0"):
        sub, _ = _relay(key, f"{fs}+{part}")
        for x in sub:
            got[f"{x.get('f13')}.{x.get('f12')}"] = x
    return list(got.values()), total, len(got) >= total


def board_members(codes: Any, routes: Any = None) -> dict:
    """一批东财板块的成分股。codes: 1..40 个 BK 开头的板块代码。

    返回 {boards: [{code, total, members: [{code(6 位), mkt(东财市场号 1 沪 / 0 深或北), name, price, pct(%), main_net_yuan, float_cap_yuan, total_cap_yuan}], error?}],
    route, route_errors}。两路字段一样。某个板块取不到只记在它自己的 error 里。
    """
    if not isinstance(codes, list) or not 1 <= len(codes) <= MEMBER_CODES_MAX or any(not isinstance(c, str) or not _BK.fullmatch(c) for c in codes):
        raise ValueError(f"codes 须为 1..{MEMBER_CODES_MAX} 个 BK 开头的东财板块代码")

    def one(route: str, code: str) -> dict:
        if route == "push2":
            rows, total = _clist(f"b:{code}", "f2,f3,f12,f13,f14,f20,f21,f62")
            return {"code": code, "total": total or len(rows), "members": [m for m in (_member(x, False) for x in rows) if m]}
        rows, total, _full = _relay_all("f62,f2,f3,f20,f21", f"b:{code}")
        return {"code": code, "total": total, "members": [m for m in (_member(x, True) for x in rows) if m]}

    def run(route: str) -> list[dict]:
        boards = []
        for code in dict.fromkeys(codes):
            try:
                boards.append(one(route, code))
            except Exception as e:  # noqa: BLE001  一个板块失败不拖垮整批
                boards.append({"code": code, "total": 0, "members": [], "error": _why(e)})
        if all(b.get("error") for b in boards):
            raise RuntimeError(f"{len(boards)} 个板块的成分股都没取到:{boards[0]['error']}")
        return boards

    boards, route, errors = _try(_routes(routes), {r: (lambda r=r: run(r)) for r in ROUTES})
    return {"boards": boards, "route": route, "route_errors": errors}


def board_members_map(result: dict, ctx: dict) -> dict:
    ref = extracted(ctx, result)
    period = ctx.get("as_of") or ""
    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
    evs, missing = [], []
    for b in result["boards"]:
        if b.get("error"):
            missing.append({"field": "member_count", "record_key": b["code"], "reason": b["error"]})
            continue
        evs.append(ev(mctx, "member_count", len(b["members"]), "只", period, record_key=b["code"], raw_ref=ref, note=f"东财板块成分({ROUTE_LABEL[result['route']]})"))
        if len(b["members"]) < b["total"]:
            missing.append({"field": "member_count", "record_key": b["code"], "reason": f"源站说有 {b['total']} 只,只取到 {len(b['members'])} 只"})
    missing += [{"field": "route", "record_key": k, "reason": v} for k, v in (result.get("route_errors") or {}).items()]
    return out(evs, extra={"result": result}, missing=missing, status="partial" if missing else None)


# ---------------------------------------------------------------- 全市场逐只主力净额


def _pack(sizes: list[tuple[str, int]], cap: int = _PACK) -> list[list[str]]:
    """按家数把行业拼成几组,每组合计不超过 cap(单个行业超过 cap 的自成一组,取的时候再按市场拆)。"""
    groups: list[list[str]] = []
    cur: list[str] = []
    n = 0
    for code, size in sorted(sizes, key=lambda x: -x[1]):
        if cur and n + size > cap:
            groups.append(cur)
            cur, n = [], 0
        cur.append(code)
        n += size
    if cur:
        groups.append(cur)
    return groups


def stock_flow(routes: Any = None) -> dict:
    """沪深京 A 股逐只的今日主力净额。

    返回 {rows: [{code, mkt(东财市场号), name, main_net_yuan, super_net_yuan|None, big_net_yuan|None}], source_time, expected(源站说的只数,不知道时 None),
    route, route_errors}。
    - push2:clist 一次翻完全市场,带超大单 f66、大单 f72。
    - relay:转发一次最多 600 行,所以按东财一级行业(31 个,覆盖全部 A 股)拼成每组不超过约 520 只的几组来取,单个超 600 的按沪 / 深北拆;
      先用上涨 / 下跌 / 平盘家数估每个行业多大(1 次请求),整轮十来次请求;同样带超大单 f66、大单 f72。
    """
    def push2() -> tuple[list[dict], str, Optional[int]]:
        rows, total = _clist(A_FS, "f12,f13,f14,f62,f66,f72,f124")
        return ([{"code": str(x["f12"]), "mkt": int(_f(x.get("f13")) or 0), "name": str(x.get("f14") or ""), "main_net_yuan": _f(x.get("f62")),
                  "super_net_yuan": _f(x.get("f66")), "big_net_yuan": _f(x.get("f72"))} for x in rows if re.fullmatch(r"\d{6}", str(x.get("f12") or ""))],
                _latest(rows), total or None)

    def relay() -> tuple[list[dict], str, Optional[int]]:
        fs = BOARD_KINDS["industry1"]
        size: dict[str, int] = {}
        for x in _relay("f104,f105,f106", fs)[0]:
            c = str(x.get("f12") or "")
            if _BK.fullmatch(c):
                size[c] = _est(x) or 0
        if not size:
            raise RuntimeError("东财一级行业名单是空的")
        got: dict[str, dict] = {}
        total = 0
        for group in _pack(list(size.items())):
            rows, n, _full = _relay_all("f62,f66,f72,f124", ",".join(f"b:{c}" for c in group))
            total += n
            for x in rows:
                got[f"{x.get('f13')}.{x.get('f12')}"] = x
        rows_out = [{"code": str(x["f12"]), "mkt": int(_f(x.get("f13")) or 0), "name": str(x.get("f14") or ""), "main_net_yuan": _f(x.get("f62")),
                     "super_net_yuan": _f(x.get("f66")), "big_net_yuan": _f(x.get("f72"))} for x in got.values() if re.fullmatch(r"\d{6}", str(x.get("f12") or ""))]
        return rows_out, _latest(list(got.values())), total or None

    (rows, stamp, expected), route, errors = _try(_routes(routes), {"push2": push2, "relay": relay})
    if not rows:
        raise ValueError("东财逐只主力净额是空的")
    return {"rows": rows, "source_time": stamp, "expected": expected, "route": route, "route_errors": errors}


def stock_flow_map(result: dict, ctx: dict) -> dict:
    ref = extracted(ctx, result)
    stamp = result.get("source_time") or ""
    period = f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}" if stamp else (ctx.get("as_of") or "")
    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
    n = sum(1 for r in result["rows"] if r["main_net_yuan"] is not None)
    evs = [ev(mctx, "stock_count", n, "只", period, raw_ref=ref, note=f"东财逐只主力净额({ROUTE_LABEL[result['route']]});元;主力 = 超大单 + 大单(东财阈值)")]
    missing = [{"field": "route", "record_key": k, "reason": v} for k, v in (result.get("route_errors") or {}).items()]
    if not stamp:
        missing.append({"field": "source_time", "reason": "行情时间没取到,不知道这份净额是哪天的"})
    exp = result.get("expected")
    if exp and len(result["rows"]) < exp * 0.98:
        missing.append({"field": "stock_count", "reason": f"源站说有 {exp} 只,只取到 {len(result['rows'])} 只"})
    return out(evs, extra={"result": result}, missing=missing, status="partial" if missing else None)


# ---------------------------------------------------------------- 分时 / 日线 / 分钟资金流(只有 push2)


def _secid(code: str) -> str:
    if _BK.fullmatch(code):
        return f"90.{code}"
    return f"{'1' if code[:2] == 'sh' else '0'}.{code[2:]}"   # sz、bj 在东财都是市场号 0


def _minute(code: str) -> dict:
    j = _hosts_json(EM_PUSH2HIS_HOSTS, _TRENDS, {"secid": _secid(code), "fields1": "f1,f2,f3,f4,f5,f6,f7,f8", "fields2": "f51,f52,f53,f54,f55,f56,f57,f58",
                                                 "iscr": "0", "ndays": "1"})
    d = j.get("data") or {}
    points, vol, amt = [], 0.0, 0.0
    date = ""
    for line in d.get("trends") or []:
        p = str(line).split(",")
        if len(p) < 7 or not re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", p[0]):
            continue
        price, v, a = _f(p[2]), _f(p[5]), _f(p[6])
        if price is None:
            continue
        date = p[0][:10]
        vol += v or 0
        amt += a or 0
        point = {"time": p[0][11:], "price": price, "volume_cum": vol}
        if not _BK.fullmatch(code):
            point["amount_cum"] = amt
            # f58:东财自己算的当日均价(累计成交额 ÷ 累计股数)。不用上面逐分钟按手取整的成交量累加了再除 —— 成交少的票(北交所)会差到 0.2%
            avg = _f(p[7]) if len(p) > 7 else None
            if avg is not None and avg > 0:
                point["avg"] = avg
        points.append(point)
    if not points:
        raise DataNotAvailable("分时是空的")
    return {"date": date, "prev_close": _f(d.get("preClose")), "points": points}


def _kline(code: str, count: int) -> dict:
    j = _hosts_json(EM_PUSH2HIS_HOSTS, _KLINE, {"secid": _secid(code), "klt": "101", "fqt": "0" if _BK.fullmatch(code) else "1", "lmt": str(count), "end": "20500101",
                                                "fields1": "f1,f2,f3", "fields2": "f51,f52,f53,f54,f55,f56,f57"})
    bars = []
    for line in (j.get("data") or {}).get("klines") or []:
        p = str(line).split(",")
        if len(p) >= 6 and re.fullmatch(r"\d{4}-\d{2}-\d{2}", p[0]):
            o, c, h, lo = (_f(p[i]) for i in (1, 2, 3, 4))
            if None not in (o, c, h, lo):
                bars.append({"date": p[0], "open": o, "close": c, "high": h, "low": lo, "volume": _f(p[5])})
    if not bars:
        raise DataNotAvailable("日线是空的")
    return {"bars": bars[-count:]}


def _fund(code: str) -> dict:
    j = _hosts_json(EM_PUSH2_HOSTS, _FFLOW, {"secid": _secid(code), "lmt": "0", "klt": "1", "fields1": "f1,f2,f3,f7", "fields2": "f51,f52,f53,f54,f55,f56,f57"})
    points = []
    date = ""
    for line in (j.get("data") or {}).get("klines") or []:
        p = str(line).split(",")
        if len(p) >= 6 and re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", p[0]) and _f(p[1]) is not None:
            date = p[0][:10]
            # f52 主力净流入、f55 大单净流入、f56 超大单净流入,当日累计,元
            points.append({"time": p[0][11:], "main_net_yuan": _f(p[1]), "super_net_yuan": _f(p[5]), "big_net_yuan": _f(p[4])})
    if not points:
        raise DataNotAvailable("分钟资金流是空的")
    return {"date": date, "points": points}


def board_series(codes: Any, parts: Any = None, count: int = 120) -> dict:
    """东财板块指数(BK 开头)或个股(sh600519 这种)的当日分时、日线、逐分钟主力净流入。只有 push2 这一路(转发接口没有序列)。

    返回形状和 tx_board_series 一样:{boards: [{code, minute?: {date, prev_close, points:[{time, price, volume_cum, amount_cum?, avg?}]},
    fund?: {date, points:[{time, main_net_yuan, super_net_yuan, big_net_yuan}]}, kline?: {bars}, errors}], parts}。
    分时的成交量(手)、成交额东财给的是逐分钟的,这里累加成当日累计,和腾讯同一个形状;个股另带东财自己算的均价 avg。
    errors 里以 `DataNotAvailable:` 开头的是没有这只 / 这一天的这样;要的全没有数据时整个抛 DataNotAvailable,有别的错抛 ValueError。
    """
    if not isinstance(codes, list) or not 1 <= len(codes) <= SERIES_CODES_MAX or any(not isinstance(c, str) or not (_BK.fullmatch(c) or _STOCK.fullmatch(c)) for c in codes):
        raise ValueError(f"codes 须为 1..{SERIES_CODES_MAX} 个东财板块代码(BK 开头)或带市场前缀的个股代码")
    want = list(SERIES_PARTS) if parts is None else parts
    if not isinstance(want, list) or not want or any(p not in SERIES_PARTS for p in want):
        raise ValueError(f"parts 须为 {list(SERIES_PARTS)} 的子集")
    count = int(count)
    if not 2 <= count <= 640:
        raise ValueError("count 须在 2..640")
    loaders = {"minute": _minute, "fund": _fund, "kline": lambda c: _kline(c, count)}
    boards = []
    for code in dict.fromkeys(codes):
        b: dict = {"code": code, "errors": {}}
        for p in dict.fromkeys(want):
            try:
                b[p] = loaders[p](code)
            except Exception as e:  # noqa: BLE001
                b["errors"][p] = _why(e)
        boards.append(b)
    if all(len(b["errors"]) == len(set(want)) for b in boards):
        errs = [x for b in boards for x in b["errors"].values()]
        real = [x for x in errs if not x.startswith("DataNotAvailable:")]
        if not real:
            raise DataNotAvailable(errs[0].split(": ", 1)[-1])
        raise ValueError(f"东财序列一样都没取到:{real[0]}")
    return {"boards": boards, "parts": list(dict.fromkeys(want))}


def board_series_map(result: dict, ctx: dict) -> dict:
    ref = extracted(ctx, result)
    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
    evs, missing = [], []
    for b in result["boards"]:
        for p, why in b["errors"].items():
            missing.append({"field": f"{p}_points", "record_key": b["code"], "reason": why})
        if "minute" in b:
            evs.append(ev(mctx, "minute_points", len(b["minute"]["points"]), "根", b["minute"]["date"], record_key=b["code"], raw_ref=ref, note="东财分时;板块点位是东财编的指数"))
        if "fund" in b:
            evs.append(ev(mctx, "fund_points", len(b["fund"]["points"]), "根", b["fund"]["date"], record_key=b["code"], raw_ref=ref, note="逐分钟主力净流入,当日累计,元;主力 = 超大单 + 大单(东财阈值)"))
        if "kline" in b:
            evs.append(ev(mctx, "kline_bars", len(b["kline"]["bars"]), "根", b["kline"]["bars"][-1]["date"], record_key=b["code"], raw_ref=ref))
    return out(evs, extra={"result": result}, missing=missing, status="partial" if missing else None)


# ---------------------------------------------------------------- 批量报价(全市场扫描的候补)


def quotes_batch(codes: Any) -> dict:
    """一批 A 股此刻的报价(push2 ulist.np)。codes: 1..100 个带市场前缀的个股代码。

    返回 {rows: {代码: {name, price, last_close, open, high, low, pct, amount_yuan, volume_lot, limit_up, limit_down, float_cap_yuan, quote_time}}}。
    没回的代码不在 rows 里(上层按缺价处理)。
    """
    if not isinstance(codes, list) or not 1 <= len(codes) <= QUOTE_CODES_MAX or any(not isinstance(c, str) or not _STOCK.fullmatch(c) for c in codes):
        raise ValueError(f"codes 须为 1..{QUOTE_CODES_MAX} 个带市场前缀的个股代码")
    want = list(dict.fromkeys(codes))
    by_secid = {_secid(c): c for c in want}
    j = _hosts_json(EM_PUSH2_HOSTS, _ULIST, {"fltt": "2", "invt": "2", "secids": ",".join(by_secid), "fields": "f2,f3,f5,f6,f12,f13,f14,f15,f16,f17,f18,f21,f51,f52,f124"})
    rows: dict[str, dict] = {}
    for x in (j.get("data") or {}).get("diff") or []:
        if not isinstance(x, dict):
            continue
        sym = by_secid.get(f"{int(_f(x.get('f13')) or 0)}.{x.get('f12')}")
        if not sym:
            continue
        rows[sym] = {"name": str(x.get("f14") or ""), "price": _f(x.get("f2")), "last_close": _f(x.get("f18")), "open": _f(x.get("f17")), "high": _f(x.get("f15")),
                     "low": _f(x.get("f16")), "pct": _f(x.get("f3")), "amount_yuan": _f(x.get("f6")), "volume_lot": _f(x.get("f5")), "limit_up": _f(x.get("f51")),
                     "limit_down": _f(x.get("f52")), "float_cap_yuan": _f(x.get("f21")), "quote_time": _stamp(x.get("f124"))}
    if not rows:
        raise ValueError("东财批量报价是空的")
    return {"rows": rows, "asked": len(want)}


_QUOTE_FIELDS = (("price", "price", "元"), ("last_close", "last_close", "元"), ("open", "open", "元"), ("high", "high", "元"), ("low", "low", "元"),
                 ("pct", "change_pct", "%"), ("limit_up", "limit_up_price", "元"), ("limit_down", "limit_down_price", "元"), ("volume_lot", "turnover_volume", "手"))


def quotes_batch_map(result: dict, ctx: dict) -> dict:
    """和腾讯全市场扫描同名的字段;成交额换成万元、流通市值换成亿元,和腾讯那份的单位对齐(上层按同一套单位读)。"""
    ref = extracted(ctx, result)
    evs, missing = [], []
    for sym, q in result["rows"].items():
        stamp = q.get("quote_time") or ""
        if not stamp:
            missing.append({"field": "quote_time", "record_key": sym, "reason": "报价实际日期未知,不能用抓取日代替"})
            continue
        day = f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}"
        rctx = {**ctx, "market": "CN"}
        note = f"{q['name']};东财 push2 报价"
        for key, field, unit in _QUOTE_FIELDS:
            if q.get(key) is not None:
                evs.append(ev(rctx, field, q[key], unit, day, record_key=sym, raw_ref=ref, note=note))
        if q.get("amount_yuan") is not None:
            evs.append(ev(rctx, "turnover_amount", q["amount_yuan"] / 1e4, "万元", day, record_key=sym, raw_ref=ref, note=note))
        if q.get("float_cap_yuan") is not None:
            evs.append(ev(rctx, "float_market_cap", q["float_cap_yuan"] / 1e8, "亿元", day, record_key=sym, raw_ref=ref, note=note))
        evs.append(ev(rctx, "security_name", q["name"], "text", day, currency="n/a", record_key=sym, raw_ref=ref, note=note))
        evs.append(ev(rctx, "quote_time", stamp, "text", day, currency="n/a", record_key=sym, raw_ref=ref, note=note))
    short = result.get("asked", 0) - len(result["rows"])
    if short > 0:
        missing.append({"field": "price", "reason": f"问了 {result['asked']} 只,东财回了 {len(result['rows'])} 只"})
    return out(evs, extra={"codes": list(result["rows"])}, missing=missing, status="partial" if missing else None)


# ---------------------------------------------------------------- 竞价成交(逐笔第一笔)


def auction_open(codes: Any) -> dict:
    """一批个股当日 09:25 集合竞价撮合的那一笔(东财逐笔 details 的第一笔)。codes: 1..60 个带市场前缀的个股代码。

    参数照开源实现 akshare stock_intraday_em(它用同参数的 details/sse 流,这里用一次取完的 details/get):pos=-0 取当日全部逐笔。
    返回形状和 tx_auction_open 一样:{rows: [{symbol, time, price, volume_lot, amount_yuan}], errors}。逐笔只给价和量,额 = 价 × 量 × 100(估算,写进 basis)。
    """
    if not isinstance(codes, list) or not 1 <= len(codes) <= AUCTION_CODES_MAX or any(not isinstance(c, str) or not _STOCK.fullmatch(c) for c in codes):
        raise ValueError(f"codes 须为 1..{AUCTION_CODES_MAX} 个带市场前缀的个股代码")
    rows: list[dict] = []
    errors: dict[str, str] = {}
    for sym in dict.fromkeys(codes):
        try:
            j = _hosts_json(EM_PUSH2_HOSTS, _DETAILS, {"secid": _secid(sym), "fields1": "f1,f2,f3,f4", "fields2": "f51,f52,f53,f54,f55", "fltt": "2", "pos": "-0"})
            details = (j.get("data") or {}).get("details") or []
            first = str(details[0]).split(",") if details else []
            if len(first) < 3 or not re.fullmatch(r"\d{2}:\d{2}:\d{2}", first[0]):
                errors[sym] = "逐笔是空的"
            elif not first[0].startswith("09:25"):
                errors[sym] = f"第一笔成交在 {first[0]},不是 09:25 的集合竞价"
            else:
                price, vol = _f(first[1]), _f(first[2])
                if price is None or vol is None:
                    errors[sym] = "竞价那一笔的价 / 量不是数"
                else:
                    rows.append({"symbol": sym, "time": first[0], "price": price, "volume_lot": vol, "amount_yuan": round(price * vol * 100, 2)})
        except Exception as e:  # noqa: BLE001
            errors[sym] = _why(e)
    if not rows:
        raise ValueError(f"{len(errors)} 只的竞价成交都没取到:{next(iter(errors.values()))}")
    return {"rows": rows, "errors": errors}


def auction_open_map(result: dict, ctx: dict) -> dict:
    ref = extracted(ctx, result)
    period = ctx.get("as_of") or ""
    mctx = {**ctx, "market": "CN"}
    evs = [ev(mctx, "auction_amount", r["amount_yuan"], "元", period, record_key=r["symbol"], raw_ref=ref, note="09:25 集合竞价撮合成交额(东财逐笔第一笔,额 = 价 × 量 × 100)") for r in result["rows"]]
    missing = [{"field": "auction_amount", "record_key": k, "reason": v} for k, v in result["errors"].items()]
    return out(evs, extra={"result": result}, missing=missing, status="partial" if missing else None)
