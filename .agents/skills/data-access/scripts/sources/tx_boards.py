"""腾讯板块:行业 / 概念板块的实时榜、成分股、分时 / 日线 / 分钟主力净流入。零鉴权。

- 板块榜(tx_board_rank):申万一级(hy,约 31 个)、申万二级(hy2,约 124 个)、概念(gn,约 800 个)的实时涨跌幅、成交额、
  主力净流入 / 流入 / 流出、上涨家数 / 成分股数、领涨股。一次把要的几类全翻完(每页 200 个)。
- 成分股(tx_board_members):给一批板块代码,逐个翻完成分股(代码、名称、现价、涨跌幅、流通 / 总市值、成交额)。
- 板块序列(tx_board_series):板块指数(或个股)的当日分时、日线,和当日逐分钟的主力净流入(累计值)。
- 竞价成交(tx_auction_open):一批个股当日 09:25 集合竞价撮合的那一笔(价、量、额),取自逐笔成交的第一页。

口径(源站原样,不换算):
- 成交额、主力净流入 / 流入 / 流出:**万元**;流通市值、总市值:**亿元**;分钟主力净流入:**元**(当日累计)。
- 「主力」是腾讯的口径:逐笔成交里单笔 ≥ 20 万元或 ≥ 6 万股的算主力(= 超大单 + 大单),和东财的「主力净额」不是同一个算法,不能互相比较。
- 板块指数的点位是腾讯自己编的指数,不是成分股流通市值加权的涨跌幅(那个由上层用成分股报价自己算)。

只取数,不排名打分;取不到就抛错或标缺,不写成 0。源站回得好好的、只是没有这只 / 这一天的序列(代码不对、停牌、北交所没有分钟主力资金)
抛 DataNotAvailable,和被拦、超时、格式不对分开:上层据此不把源站记成坏了。开盘前后那一阵当天的还没发布,抛它的子类 NotYetPublished(见 _none)。
"""
from __future__ import annotations

import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources._http import DataNotAvailable, NotYetPublished, http_get  # noqa: E402
from sources.mappers import ev, extracted, out  # noqa: E402

_HDR = {"User-Agent": "Mozilla/5.0", "Referer": "https://gu.qq.com/"}
_RANK = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank"
_MEMBERS = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList"
# 同一份接口挂在三个主机上：第一个被源站风控拦下（实测连续请求多了回 501 跳转页）时换下一个
_IFZQ_HOSTS = ("https://web.ifzq.gtimg.cn", "https://ifzq.gtimg.cn", "https://proxy.finance.qq.com/ifzqgtimg")
_MINUTE = "/appstock/app/minute/query"
# fqkline 对板块代码只回当天一根；newfqkline 板块与个股都回满 count 根
_KLINE = "/appstock/app/newfqkline/get"
_FUND = "https://proxy.finance.qq.com/cgi/cgi-bin/fundflow/hsfundtab"
_QT = "https://qt.gtimg.cn/q="

BOARD_TYPES = ("hy", "hy2", "gn")
_KIND = {"hy": "industry1", "hy2": "industry2", "gn": "concept"}
_CODE = re.compile(r"pt[0-9A-Za-z]{6,10}")
_STOCK = re.compile(r"(?:sh|sz|bj)\d{6}")
_TICKS = "https://stock.gtimg.cn/data/index.php"
AUCTION_CODES_MAX = 60
_PAGE = 200
_MAX_PAGES = 12
_GAP_SEC = 0.12
MEMBER_CODES_MAX = 40
SERIES_CODES_MAX = 12
SERIES_PARTS = ("minute", "fund", "kline")


def _now() -> datetime:
    return datetime.now(timezone(timedelta(hours=8)))


def _none(what: str) -> DataNotAvailable:
    """分时、分钟资金是空的,该抛哪一种。开盘前后那一阵是当天的还没发布、到点就有:2026-12-31 09:24–09:27 分时先有,分钟资金一个板块一个板块地补上,
    一批里有的有、有的没有,连着几次都算「取不全」,往群里推了一条报警(12-22、12-24 也推过)。过了 09:31 还空着才是没有"""
    now = _now()
    early = now.weekday() < 5 and "09:00" <= now.strftime("%H:%M") < "09:31"
    return NotYetPublished(f"09:30 开盘后才有今天的{what}") if early else DataNotAvailable(f"{what}是空的")


def _f(v: Any) -> Optional[float]:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x == x and x not in (float("inf"), float("-inf")) else None


def _json(url: str, params: dict) -> dict:
    r = http_get(url, params=params, headers=_HDR, timeout=10, ext="json")
    r.raise_for_status()
    j = r.json()
    if not isinstance(j, dict):
        raise ValueError("腾讯板块接口返回的不是对象")
    return j


def _ifzq(path: str, params: dict) -> dict:
    """分时 / 日线：按主机顺序试，前一个报错(被拦、超时、不是 JSON、接口回 code 不为 0)才换下一个。"""
    last: Optional[Exception] = None
    for host in _IFZQ_HOSTS:
        try:
            j = _json(host + path, params)
            if j.get("code") not in (None, 0, "0"):
                raise ValueError(f"腾讯分时 / 日线接口返回 code={j.get('code')} {str(j.get('msg') or '')[:60]}")
            return j
        except Exception as e:  # noqa: BLE001 —— 换主机再试,全败才抛最后一个
            last = e
    assert last is not None
    raise last


def _data(j: dict) -> dict:
    if j.get("code") not in (0, "0"):
        raise ValueError(f"腾讯板块接口返回 code={j.get('code')} {str(j.get('msg') or '')[:60]}")
    d = j.get("data")
    if not isinstance(d, dict):
        raise ValueError("腾讯板块接口没有 data")
    return d


def _pages(url: str, params: dict) -> tuple[list[dict], int]:
    """翻到 total 条为止;短页 / 空页就停。返回 (行, 源站说的总数)。"""
    rows: list[dict] = []
    total = 0
    for page in range(_MAX_PAGES):
        d = _data(_json(url, {**params, "offset": page * _PAGE, "count": _PAGE}))
        got = [x for x in (d.get("rank_list") or []) if isinstance(x, dict)]
        total = int(_f(d.get("total")) or 0) or total
        rows += got
        if not got or len(got) < _PAGE or (total and len(rows) >= total):
            break
        time.sleep(_GAP_SEC)
    return rows, total


def _uniq(rows: list[dict], key: str) -> list[dict]:
    return list({r[key]: r for r in reversed(rows)}.values())[::-1]


def _up_total(zgb: Any) -> tuple[Optional[int], Optional[int]]:
    m = re.fullmatch(r"(\d+)/(\d+)", str(zgb or "").strip())
    return (int(m.group(1)), int(m.group(2))) if m else (None, None)


def _board_row(x: dict, kind: str) -> Optional[dict]:
    code = str(x.get("code") or "")
    if not _CODE.fullmatch(code) or not x.get("name"):
        return None
    up, total = _up_total(x.get("zgb"))
    raw_lead = x.get("lzg")
    lead: dict = raw_lead if isinstance(raw_lead, dict) else {}
    return {
        "code": code, "name": str(x["name"]), "kind": kind,
        "pct": _f(x.get("zdf")), "speed_pct": _f(x.get("speed")), "amount_wan": _f(x.get("turnover")),
        "float_cap_yi": _f(x.get("ltsz")), "total_cap_yi": _f(x.get("zsz")),
        "main_net_wan": _f(x.get("zljlr")), "main_in_wan": _f(x.get("zllr")), "main_out_wan": _f(x.get("zllc")),
        "up": up, "members": total,
        "leader": {"symbol": str(lead.get("code") or ""), "name": str(lead.get("name") or ""), "pct": _f(lead.get("zdf"))} if lead.get("code") else None,
    }


def _source_time(code: str) -> str:
    """板块行情的时间戳(YYYYMMDDHHMMSS):板块榜接口自己不带时间,另问一次腾讯行情。取不到返回空串。"""
    try:
        r = http_get(_QT + code, headers=_HDR, timeout=8, encoding="gbk", ext="txt")
        vals = r.text.split('"')[1].split("~")
        stamp = vals[30].strip() if len(vals) > 30 else ""
        return stamp if re.fullmatch(r"\d{14}", stamp) else ""
    except Exception:
        return ""


def board_rank(board_type: str = "all") -> dict:
    """板块实时榜。board_type: hy(申万一级)/ hy2(申万二级)/ gn(概念)/ all(三类都取)。

    返回 {boards: [{code, name, kind(industry1|industry2|concept), pct(%), speed_pct(%), amount_wan, float_cap_yi, total_cap_yi,
    main_net_wan, main_in_wan, main_out_wan, up(上涨家数), members(成分股数), leader}], totals: {类: 源站说的个数}, got: {类: 实际取到},
    source_time(YYYYMMDDHHMMSS,取不到为空)}。某一类没翻全时 got < totals,映射层标 partial。
    """
    types = BOARD_TYPES if board_type == "all" else (board_type,)
    if any(t not in BOARD_TYPES for t in types):
        raise ValueError(f"board_type 须为 {list(BOARD_TYPES)} 或 all")
    boards: list[dict] = []
    totals: dict[str, int] = {}
    got: dict[str, int] = {}
    for t in types:
        rows, total = _pages(_RANK, {"board_type": t, "sort_type": "priceRatio", "direct": "down"})
        parsed = [b for b in (_board_row(x, _KIND[t]) for x in rows) if b]
        uniq = _uniq(parsed, "code")
        boards += uniq
        totals[t], got[t] = total or len(uniq), len(uniq)
        time.sleep(_GAP_SEC)
    if not boards:
        raise ValueError("腾讯板块榜是空的")
    return {"board_type": board_type, "boards": boards, "totals": totals, "got": got, "source_time": _source_time(boards[0]["code"])}


def board_rank_map(result: dict, ctx: dict) -> dict:
    ref = extracted(ctx, result)
    stamp = result.get("source_time") or ""
    period = f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}" if stamp else (ctx.get("as_of") or "")
    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
    evs = [ev(mctx, "board_count", result["got"][t], "个", period, record_key=t, raw_ref=ref,
              note="腾讯板块榜;成交额 / 主力净流入单位万元,市值亿元;主力 = 超大单 + 大单(单笔 ≥ 20 万元或 ≥ 6 万股)") for t in result["got"]]
    short = [t for t in result["got"] if result["got"][t] < result["totals"].get(t, 0)]
    missing = [{"field": "board_count", "record_key": t, "reason": f"源站说有 {result['totals'][t]} 个,只取到 {result['got'][t]} 个"} for t in short]
    if not stamp:
        missing.append({"field": "source_time", "reason": "板块行情时间戳没取到,不知道这份榜是哪天几点的"})
    return out(evs, extra={"result": result}, missing=missing, status="partial" if missing else None)


def _member_row(x: dict) -> Optional[dict]:
    sym = str(x.get("code") or "")
    if not re.fullmatch(r"(?:sh|sz|bj)\d{6}", sym):
        return None
    return {"symbol": sym, "name": str(x.get("name") or ""), "price": _f(x.get("zxj")), "pct": _f(x.get("zdf")),
            "float_cap_yi": _f(x.get("ltsz")), "total_cap_yi": _f(x.get("zsz")), "amount_wan": _f(x.get("turnover"))}


def board_members(codes: Any) -> dict:
    """一批板块的成分股。codes: 板块代码数组(pt 开头,最多 40 个)。

    返回 {boards: [{code, total(源站说的只数), members: [{symbol, name, price, pct(%), float_cap_yi, total_cap_yi, amount_wan}], error?}]}。
    某个板块取不到只记在它自己的 error 里,不拖垮整批;全部取不到才抛错。
    """
    if not isinstance(codes, list) or not 1 <= len(codes) <= MEMBER_CODES_MAX or any(not isinstance(c, str) or not _CODE.fullmatch(c) for c in codes):
        raise ValueError(f"codes 须为 1..{MEMBER_CODES_MAX} 个 pt 开头的板块代码")
    boards: list[dict] = []
    for code in dict.fromkeys(codes):
        try:
            rows, total = _pages(_MEMBERS, {"_appver": "11.17.0", "board_code": code, "sort_type": "priceRatio", "direct": "down"})
            members = [m for m in (_member_row(x) for x in rows) if m]
            members = _uniq(members, "symbol")
            boards.append({"code": code, "total": total or len(members), "members": members})
        except Exception as e:  # noqa: BLE001  一个板块失败不拖垮整批
            boards.append({"code": code, "total": 0, "members": [], "error": f"{type(e).__name__}: {str(e)[:120]}"})
        time.sleep(_GAP_SEC)
    if all(b.get("error") for b in boards):
        raise ValueError(f"{len(boards)} 个板块的成分股都没取到:{boards[0]['error']}")
    return {"boards": boards}


def board_members_map(result: dict, ctx: dict) -> dict:
    ref = extracted(ctx, result)
    period = ctx.get("as_of") or ""
    evs, missing = [], []
    for b in result["boards"]:
        if b.get("error"):
            missing.append({"field": "member_count", "record_key": b["code"], "reason": b["error"]})
            continue
        evs.append(ev({**ctx, "symbol": "MARKET", "market": "CN"}, "member_count", len(b["members"]), "只", period, record_key=b["code"], raw_ref=ref))
        if len(b["members"]) < b["total"]:
            missing.append({"field": "member_count", "record_key": b["code"], "reason": f"源站说有 {b['total']} 只,只取到 {len(b['members'])} 只"})
    return out(evs, extra={"result": result}, missing=missing, status="partial" if missing else None)


def _minute(code: str) -> dict:
    d = _ifzq(_MINUTE, {"code": code}).get("data") or {}
    node = d.get(code) or {}
    inner = (node.get("data") or {}) if isinstance(node, dict) else {}
    date = str(inner.get("date") or "")
    points = []
    for line in inner.get("data") or []:
        parts = str(line).split()
        if len(parts) >= 3 and re.fullmatch(r"\d{4}", parts[0]) and _f(parts[1]) is not None:
            point = {"time": f"{parts[0][:2]}:{parts[0][2:]}", "price": _f(parts[1]), "volume_cum": _f(parts[2])}
            if len(parts) >= 4 and _f(parts[3]) is not None:
                point["amount_cum"] = _f(parts[3])   # 个股才有:累计成交额(元)
            points.append(point)
    qt = ((node.get("qt") or {}).get(code) or []) if isinstance(node, dict) else []
    if not re.fullmatch(r"\d{8}", date) or not points:
        raise _none("分时")
    return {"date": f"{date[:4]}-{date[4:6]}-{date[6:]}", "prev_close": _f(qt[4]) if len(qt) > 4 else None, "points": points}


def _fund(code: str) -> dict:
    d = _data(_json(_FUND, {"code": code, "type": "todayFundTrend", "klineNeedDay": 20}))
    rows = ((d.get("todayFundTrend") or {}).get("minList")) or []
    points = []
    for x in rows:
        t = str(x.get("time") or "")
        if re.fullmatch(r"\d{12}", t) and _f(x.get("MainNetInflow")) is not None:
            points.append({"time": f"{t[8:10]}:{t[10:]}", "main_net_yuan": _f(x.get("MainNetInflow")), "super_net_yuan": _f(x.get("SuperNetInflow")),
                           "big_net_yuan": _f(x.get("BigNetInflow")), "date": f"{t[:4]}-{t[4:6]}-{t[6:8]}"})
    if not points:
        raise DataNotAvailable("北交所没有分钟主力净流入") if code.startswith("bj") else _none("分钟主力净流入")
    date = points[-1]["date"]
    return {"date": date, "points": [{k: v for k, v in p.items() if k != "date"} for p in points if p["date"] == date]}


def _kline(code: str, count: int) -> dict:
    d = (_ifzq(_KLINE, {"param": f"{code},day,,,{count},{'' if code.startswith('pt') else 'qfq'}"}).get("data") or {}).get(code) or {}
    rows = d.get("qfqday") or d.get("day") or []
    bars = []
    for r in rows:
        if isinstance(r, list) and len(r) >= 6 and re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(r[0])):
            o, c, h, lo, v = (_f(r[i]) for i in range(1, 6))
            if None not in (o, c, h, lo):
                bars.append({"date": r[0], "open": o, "close": c, "high": h, "low": lo, "volume": v})
    if not bars:
        raise DataNotAvailable("日线是空的")
    return {"bars": bars}


def board_series(codes: Any, parts: Any = None, count: int = 120) -> dict:
    """板块指数(或个股)的当日分时 / 日线 / 逐分钟主力净流入。codes: 最多 12 个板块代码(pt 开头)或个股代码(sh600519 这种,分时另带累计成交额 amount_cum);parts: minute / fund / kline 的子集(不给 = 三样都取)。

    返回 {boards: [{code, minute?: {date, prev_close, points:[{time, price, volume_cum}]}, fund?: {date, points:[{time, main_net_yuan(累计), super_net_yuan, big_net_yuan}]},
    kline?: {bars:[{date, open, close, high, low, volume}]}, errors: {part: 原因}}]}。
    原因以 `DataNotAvailable:` / `NotYetPublished:` 开头的是源站没有这只 / 这一天的这样、或当天的还没发布(不是源站坏了);要的全没有数据时整个抛这两种,有别的错抛 ValueError。
    """
    if not isinstance(codes, list) or not 1 <= len(codes) <= SERIES_CODES_MAX or any(not isinstance(c, str) or not (_CODE.fullmatch(c) or _STOCK.fullmatch(c)) for c in codes):
        raise ValueError(f"codes 须为 1..{SERIES_CODES_MAX} 个板块代码(pt 开头)或带市场前缀的个股代码")
    want = list(SERIES_PARTS) if parts is None else parts
    if not isinstance(want, list) or not want or any(p not in SERIES_PARTS for p in want):
        raise ValueError(f"parts 须为 {list(SERIES_PARTS)} 的子集")
    count = int(count)
    if not 2 <= count <= 640:
        raise ValueError("count 须在 2..640")
    loaders = {"minute": _minute, "fund": _fund, "kline": lambda c: _kline(c, count)}
    boards = []
    first = True
    for code in dict.fromkeys(codes):
        b: dict = {"code": code, "errors": {}}
        for p in dict.fromkeys(want):
            # 两次请求之间才隔一下;最后一次之后不等 —— 个股抽屉只取一只,收尾那一下白白多等
            if not first:
                time.sleep(_GAP_SEC)
            first = False
            try:
                b[p] = loaders[p](code)
            except Exception as e:  # noqa: BLE001
                b["errors"][p] = f"{type(e).__name__}: {str(e)[:120]}"
        boards.append(b)
    if all(len(b["errors"]) == len(set(want)) for b in boards):
        errs = [x for b in boards for x in b["errors"].values()]
        real = [x for x in errs if not x.startswith(("DataNotAvailable:", _NOT_YET))]
        if not real:
            raise (NotYetPublished if _only_not_yet(errs) else DataNotAvailable)(errs[0].split(": ", 1)[-1])
        raise ValueError(f"板块序列一样都没取到:{real[0]}")
    return {"boards": boards, "parts": list(dict.fromkeys(want))}


_NOT_YET = "NotYetPublished:"


def _only_not_yet(errs: list) -> bool:
    return bool(errs) and all(x.startswith(_NOT_YET) for x in errs)


def board_series_map(result: dict, ctx: dict) -> dict:
    ref = extracted(ctx, result)
    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
    evs, missing = [], []
    for b in result["boards"]:
        for p, why in b["errors"].items():
            missing.append({"field": f"{p}_points", "record_key": b["code"], "reason": why})
        if "minute" in b:
            evs.append(ev(mctx, "minute_points", len(b["minute"]["points"]), "根", b["minute"]["date"], record_key=b["code"], raw_ref=ref, note="腾讯板块指数分时;点位是腾讯编的指数"))
        if "fund" in b:
            evs.append(ev(mctx, "fund_points", len(b["fund"]["points"]), "根", b["fund"]["date"], record_key=b["code"], raw_ref=ref, note="逐分钟主力净流入,当日累计,元;主力 = 超大单 + 大单"))
        if "kline" in b:
            evs.append(ev(mctx, "kline_bars", len(b["kline"]["bars"]), "根", b["kline"]["bars"][-1]["date"], record_key=b["code"], raw_ref=ref))
    # 缺的都是当天还没发布的(开盘前后):到点就齐,来源健康不算故障
    waiting = {"not_yet_published": True} if _only_not_yet([m["reason"] for m in missing]) else {}
    return out(evs, extra={"result": result, **waiting}, missing=missing, status="partial" if missing else None)


def auction_open(codes: Any) -> dict:
    """一批个股当日集合竞价撮合的那一笔。codes: 带市场前缀的个股代码,最多 60 个。

    返回 {rows: [{symbol, time(HH:MM:SS), price, volume_lot(手), amount_yuan}], errors: {symbol: 原因}}。
    取的是逐笔成交第一页的第一笔;它的时间不在 09:25 那一分钟(停牌、没有竞价成交)的票不进 rows,原因记在 errors。
    逐笔只有当日,不认日期;全部没取到才抛错。
    """
    if not isinstance(codes, list) or not 1 <= len(codes) <= AUCTION_CODES_MAX or any(not isinstance(c, str) or not _STOCK.fullmatch(c) for c in codes):
        raise ValueError(f"codes 须为 1..{AUCTION_CODES_MAX} 个带市场前缀的个股代码")
    rows: list[dict] = []
    errors: dict[str, str] = {}
    for sym in dict.fromkeys(codes):
        try:
            r = http_get(_TICKS, params={"appn": "detail", "action": "data", "c": sym, "p": 0}, headers=_HDR, timeout=8, encoding="gbk", ext="txt")
            r.raise_for_status()
            body = r.text.split('"')[1] if '"' in r.text else ""
            first = body.split("|")[0].split("/") if body else []
            if len(first) < 6 or not re.fullmatch(r"\d{2}:\d{2}:\d{2}", first[1]):
                errors[sym] = "逐笔第一页是空的"
            elif not first[1].startswith("09:25"):
                errors[sym] = f"第一笔成交在 {first[1]},不是 09:25 的集合竞价"
            else:
                price, vol, amount = _f(first[2]), _f(first[4]), _f(first[5])
                if price is None or vol is None or amount is None:
                    errors[sym] = "竞价那一笔的价 / 量 / 额不是数"
                else:
                    rows.append({"symbol": sym, "time": first[1], "price": price, "volume_lot": vol, "amount_yuan": amount})
        except Exception as e:  # noqa: BLE001
            errors[sym] = f"{type(e).__name__}: {str(e)[:100]}"
        time.sleep(_GAP_SEC / 2)
    if not rows:
        raise ValueError(f"{len(errors)} 只的竞价成交都没取到:{next(iter(errors.values()))}")
    return {"rows": rows, "errors": errors}


def auction_open_map(result: dict, ctx: dict) -> dict:
    ref = extracted(ctx, result)
    period = ctx.get("as_of") or ""
    mctx = {**ctx, "market": "CN"}
    evs = [ev(mctx, "auction_amount", r["amount_yuan"], "元", period, record_key=r["symbol"], raw_ref=ref, note="09:25 集合竞价撮合成交额(逐笔第一笔)") for r in result["rows"]]
    missing = [{"field": "auction_amount", "record_key": k, "reason": v} for k, v in result["errors"].items()]
    return out(evs, extra={"result": result}, missing=missing, status="partial" if missing else None)
