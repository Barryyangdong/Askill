"""交易所 / 备用源:龙虎榜交易所原文(深交所翻页取全 + 上交所主板、科创板交易公开信息;东财龙虎榜没取到时由 review_dragon 顶上)、
公告备源(深市走深交所官方,沪市走东财 np-anotice)。"""
from __future__ import annotations

import json
import os
import re
import ssl
import sys
import urllib.request
from typing import Callable, Optional

from requests import RequestException

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import UA, norm_ticker  # noqa: E402
from sources._http import http_get, http_json, insecure_tls_allowed, last_raw_ref, note_source, record_raw  # noqa: E402

_NOVERIFY = ssl.create_default_context()
_NOVERIFY.check_hostname = False
_NOVERIFY.verify_mode = ssl.CERT_NONE


def _szse_json(url: str, headers: dict, data: Optional[bytes] = None, timeout: int = 15) -> tuple:
    """深交所接口:先正常校验证书;SSL 失败再免校验重试并在返回里标注(不静默)。返回 (json, tls_verified)"""
    try:
        r = http_get(url, headers=headers, timeout=timeout, ext="json") if data is None else None
        if r is not None:
            r.raise_for_status()
            return r.json(), True
        import requests
        resp = requests.post(url, data=data, headers=headers, timeout=timeout)
        resp.raise_for_status()
        record_raw(resp.content, "json", url)
        return resp.json(), True
    except Exception as e:  # noqa: BLE001
        if "SSL" not in type(e).__name__ and "certificate" not in str(e).lower():
            raise
        if not insecure_tls_allowed():
            raise RuntimeError(f"深交所接口证书校验失败({type(e).__name__});若接受风险可设 VRA_ALLOW_INSECURE_TLS=1 降级(仅研究用)") from e
        req = urllib.request.Request(url, data=data, headers=headers)
        with urllib.request.urlopen(req, timeout=timeout, context=_NOVERIFY) as resp:
            body = resp.read()
        record_raw(body, "json", url)
        return json.loads(body), False


_SZSE_DRAGON = ("https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1842_xxpl&TABKEY=tab1"
                "&txtStart={day}&txtEnd={day}&PAGENO={page}")
_SZSE_HEAD = {"User-Agent": UA, "Referer": "https://www.szse.cn/disclosure/supervision/dealinfo/index.html"}
_SZSE_MAX_PAGES = 40  # 一页 10 条;一天上榜一两百条也不过 20 页,超出说明返回不对
# 上交所交易公开信息:主板、科创板各一个结构化接口(上交所网站「每日交易公开信息」页自己用的,一次回全天,不分页)。
# 排版好的全文(showTradePublicFile)缺十日、三十日的严重异常波动榜,主板那份也不含科创板,所以不用它。
_SSE_QUERIES = (("main", "https://query.sse.com.cn/marketdata/tradedata/queryAllTradeOpenDate.do?jsonCallBack=cb&token=QUERY&flag=1&tradeDate={ymd}"),
                ("star", "https://query.sse.com.cn/marketdata/tradedata/queryKCBTradeInfo.do?jsonCallBack=cb&flag=1&tradeDate={ymd}"))
_SSE_HEAD = {"User-Agent": UA, "Referer": "https://www.sse.com.cn/disclosure/diclosure/public/"}
# 上榜原因代码 → 原因(抄自上交所网站 dataPackage;规则改过的写成 [(起用日, 原因)],按交易日取最后一个起用的)
_SSE_REASONS: dict[str, dict[str, list[tuple[str, str]]]] = {
    "main": {
        "11": [("0", "有价格涨跌幅限制的日收盘价格涨幅偏离值达到7%的前三只证券"), ("20211008", "有价格涨跌幅限制的日收盘价格涨幅偏离值达到7%的前五只证券")],
        "12": [("0", "有价格涨跌幅限制的日收盘价格跌幅偏离值达到7%的前三只证券"), ("20211008", "有价格涨跌幅限制的日收盘价格跌幅偏离值达到7%的前五只证券")],
        "13": [("0", "有价格涨跌幅限制的日价格振幅达到15%的前三只证券"), ("20211008", "有价格涨跌幅限制的日价格振幅达到15%的前五只证券")],
        "14": [("0", "有价格涨跌幅限制的日换手率达到20%的前三只证券"), ("20211008", "有价格涨跌幅限制的日换手率达到20%的前五只证券")],
        "15": [("0", "无价格涨跌幅限制的证券"), ("20230410", "无价格涨跌幅限制首个交易日的证券")],
        "1": [("0", "非ST、*ST和S证券连续三个交易日内收盘价格涨幅偏离值累计达到20%的证券"), ("20260706", "非S证券连续三个交易日内收盘价格涨幅偏离值累计达到20%的证券")],
        "2": [("0", "非ST、*ST和S证券连续三个交易日内收盘价格跌幅偏离值累计达到20%的证券"), ("20260706", "非S证券连续三个交易日内收盘价格跌幅偏离值累计达到20%的证券")],
        "3": [("0", "ST、*ST和S证券连续三个交易日内收盘价格涨幅偏离值累计达到15%的证券"), ("20230410", "ST、*ST证券连续三个交易日内收盘价格涨幅偏离值累计达到12%的证券")],
        "4": [("0", "ST、*ST和S证券连续三个交易日内收盘价格跌幅偏离值累计达到15%的证券"), ("20230410", "ST、*ST证券连续三个交易日内收盘价格跌幅偏离值累计达到12%的证券")],
        "5": [("0", "连续三个交易日内的日均换手率与前五个交易日日均换手率的比值到达30倍，并且该股票、封闭式基金连续三个交易日内累计换手率达到20%")],
        "7": [("0", "S股连续三个交易日内收盘价格涨幅偏离值累计达到15%的证券")],
        "8": [("0", "S股连续三个交易日内收盘价格跌幅偏离值累计达到15%的证券")],
        "31": [("0", "当日无价格涨跌幅限制的A股，出现异常波动停牌的")],
        "32": [("0", "当日无价格涨跌幅限制的B股，出现异常波动停牌的")],
        "37": [("0", "风险警示股票盘中换手率达到或超过30")],
        "51": [("0", "退市整理的证券")],
        "52": [("0", "实施特别停牌的证券")],
        "Z3": [("0", "连续10个交易日内4次出现同正向异常波动的证券")],
        "Z4": [("0", "连续10个交易日内4次出现同负向异常波动的证券")],
        "Z5": [("0", "有价格涨跌幅限制的连续10个交易日内收盘价格涨幅偏离值累计达到100%的证券")],
        "Z6": [("0", "有价格涨跌幅限制的连续10个交易日内收盘价格跌幅偏离值累计达到-50%的证券")],
        "Z7": [("0", "有价格涨跌幅限制的连续30个交易日内收盘价格涨幅偏离值累计达到200%的证券")],
        "Z8": [("0", "有价格涨跌幅限制的连续30个交易日内收盘价格跌幅偏离值累计达到-70%的证券")],
    },
    "star": {
        "1": [("0", "有价格涨跌幅限制的日收盘价格涨幅达到15%的前五只证券")],
        "2": [("0", "有价格涨跌幅限制的日收盘价格跌幅达到15%的前五只证券")],
        "3": [("0", "有价格涨跌幅限制的日价格振幅达到30%的前五只证券")],
        "4": [("0", "有价格涨跌幅限制的日换手率达到30%的前五只证券")],
        "5": [("0", "有价格涨跌幅限制的连续3个交易日内收盘价格涨幅偏离值累计达到30%的证券")],
        "6": [("0", "有价格涨跌幅限制的连续3个交易日内收盘价格跌幅偏离值累计达到30%的证券")],
        "7": [("0", "连续10个交易日内3次出现同正向异常波动的证券")],
        "8": [("0", "连续10个交易日内3次出现同负向异常波动的证券")],
        "9": [("0", "有价格涨跌幅限制的连续10个交易日内收盘价格涨幅偏离值累计达到100%的证券")],
        "10": [("0", "有价格涨跌幅限制的连续10个交易日内收盘价格跌幅偏离值累计达到-50%的证券")],
        "11": [("0", "有价格涨跌幅限制的连续30个交易日内收盘价格涨幅偏离值累计达到200%的证券")],
        "12": [("0", "有价格涨跌幅限制的连续30个交易日内收盘价格跌幅偏离值累计达到-70%的证券")],
        "15": [("0", "实施特别停牌的证券")],
        "16": [("0", "退市整理的证券")],
    },
}


def szse_dragon_list(day: str) -> tuple[list[dict], bool]:
    """深交所交易公开信息(竞价交易)按页取全:每条一个上榜原因,一只股票可能有几条。
    成交金额 cjje 原单位亿元、两位小数(截断),换成元。返回 (行, 证书是否校验过)。"""
    rows: list[dict] = []
    page, pages, total, verified = 1, 1, 0, True
    while page <= pages:
        data, ok = _szse_json(_SZSE_DRAGON.format(day=day, page=page), _SZSE_HEAD)
        verified = verified and ok
        ref = last_raw_ref()
        table = data[0] if isinstance(data, list) and data and isinstance(data[0], dict) else {}
        meta = table.get("metadata") or {}
        try:
            pages, count = int(meta["pagecount"]), int(meta["recordcount"])
        except (KeyError, TypeError, ValueError) as error:
            raise RuntimeError("深交所公开信息的返回里没有分页信息") from error
        if page == 1:
            total = count
        elif count != total:
            raise RuntimeError("深交所公开信息翻页途中总条数变了")
        if pages > _SZSE_MAX_PAGES:
            raise RuntimeError(f"深交所公开信息有 {pages} 页,超出预期")
        for item in table.get("data") or []:
            if str(item.get("dqrq") or "") != day:
                raise RuntimeError("深交所公开信息返回了别的交易日")
            rows.append({"symbol": str(item.get("zqdm") or ""), "board": "SZ", "name": str(item.get("zqjc") or "").strip(),
                         "reason": str(item.get("plyy") or "").strip(), "amount": _amount(item.get("cjje"), 1e8), "_raw": ref})
        page += 1
    if len(rows) != total:
        raise RuntimeError(f"深交所公开信息只取到 {len(rows)} 条,表头写着 {total} 条")
    return rows, verified


def _amount(text, scale: float) -> Optional[float]:
    try:
        return round(float(str(text).replace(",", "")) * scale, 2)
    except (TypeError, ValueError):
        return None


def sse_reason(plate: str, code: str, ymd: str) -> str:
    """上榜原因代码 → 原因;表里没有的代码照实写代码,不猜。"""
    named = [name for since, name in _SSE_REASONS[plate].get(code, []) if since <= ymd]
    return named[-1] if named else f"上交所上榜原因代码 {code}"


def parse_sse_rows(plate: str, payload: dict, ymd: str, raw_ref: Optional[str] = None) -> list[dict]:
    """上交所结构化接口的一页 → 每只每个原因一条。成交金额:主板单日、三日榜是 secTxAmount(元),
    十日、三十日榜和科创板是 regionTxAmt(万元)。"""
    data = (payload.get("pageHelp") or {}).get("data")
    if data is None:
        return []
    if not isinstance(data, list):
        raise RuntimeError("上交所公开信息返回的不是逐只列表")
    rows = []
    for item in data:
        if str(item.get("tradeDate") or "") != ymd:
            raise RuntimeError("上交所公开信息返回了别的交易日")
        amount = _amount(item["secTxAmount"], 1) if item.get("secTxAmount") not in (None, "") else _amount(item.get("regionTxAmt"), 1e4)
        rows.append({"symbol": str(item.get("secCode") or ""), "board": "SH", "name": str(item.get("secAbbr") or "").strip(),
                     "reason": sse_reason(plate, str(item.get("refType") or ""), ymd), "amount": amount, "_raw": raw_ref})
    return rows


def sse_dragon_list(day: str) -> tuple[list[dict], bool]:
    """上交所主板 + 科创板交易公开信息;当天还没出或非交易日为空列表。返回 (行, True)。"""
    ymd = day.replace("-", "")
    rows: list[dict] = []
    for plate, url in _SSE_QUERIES:
        response = http_get(url.format(ymd=ymd), headers=_SSE_HEAD, timeout=15, ext="js")
        response.raise_for_status()
        text = response.text
        if "(" not in text:
            raise RuntimeError("上交所公开信息返回的不是预期格式")
        payload = json.loads(text[text.index("(") + 1: text.rindex(")")]) or {}
        rows += parse_sse_rows(plate, payload, ymd, getattr(response, "_vra_raw_ref", None))
    return rows, True


# 交易所这一天一只都还没公布(缺口的写法;review_dragon 按它认出「还没公布」和「没取到」)
NOT_PUBLISHED = "这一天还没有交易公开信息"


def dragon_tiger_backup(trade_date: Optional[str] = None) -> dict:
    """龙虎榜交易所原文:深交所翻页取全 + 上交所主板、科创板结构化接口,金额统一为元。
    {date, rows:[{symbol, board, name, reason, amount, _raw}], gaps}:一只股票每个上榜原因一条;
    成交金额是这只股票当天(多日榜为异常期间累计)的成交额,不是席位买卖额。不含北交所。"""
    if not trade_date:
        from datetime import datetime
        from common import TZ_SH
        trade_date = datetime.now(TZ_SH).strftime("%Y-%m-%d")
    rows: list[dict] = []
    gaps: list[str] = []
    fetchers: tuple[tuple[str, str, Callable[[str], tuple[list[dict], bool]]], ...] = (
        ("szse", "深交所", szse_dragon_list), ("sse", "上交所", sse_dragon_list))
    for source, label, fetch in fetchers:
        try:
            got, verified = fetch(trade_date)
        except (RequestException, RuntimeError, ValueError, OSError) as error:
            note_source(source, "dragon", "broken", f"{label}交易公开信息:{error}")
            gaps.append(f"{label}交易公开信息没取到")
            continue
        if not verified:
            gaps.append(f"{label}接口证书未校验(VRA_ALLOW_INSECURE_TLS 已开)")
        note_source(source, "dragon", "ok" if got else "not_available", "" if got else f"{label}{NOT_PUBLISHED}")
        if not got:
            gaps.append(f"{label}{NOT_PUBLISHED}")
        rows += got
    return {"date": trade_date, "rows": rows, "gaps": gaps}


def announcements_backup(code: str, page_size: int = 20) -> list[dict]:
    """公告备源:[{title, time, pdf}];深市 → szse annList,沪市 / 北交所 → 东财 np-anotice"""
    digits, market = norm_ticker(code, stock_only=True)
    if market == "SZ":
        body = json.dumps({"channelCode": ["listedNotice_disc"], "pageSize": page_size, "pageNum": 1, "stock": [digits]}).encode()
        d, _ = _szse_json("https://www.szse.cn/api/disc/announcement/annList", {"User-Agent": UA, "Content-Type": "application/json", "Referer": "https://www.szse.cn/disclosure/listed/notice/index.html"}, data=body)
        return [{"title": a.get("title"), "time": (a.get("publishTime") or "")[:10], "pdf": "https://disc.static.szse.cn/download" + (a.get("attachPath") or "")} for a in d.get("data", []) or []]
    d = http_json(f"https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size={page_size}&page_index=1&ann_type=A&client_source=web&stock_list={digits}&f_node=0&s_node=0", headers={"User-Agent": UA}, timeout=15)
    return [{"title": a.get("title"), "time": (a.get("notice_date") or "")[:10], "pdf": f"https://pdf.dfcfw.com/pdf/H2_{a.get('art_code', '')}_1.pdf"} for a in (d.get("data") or {}).get("list") or []]
