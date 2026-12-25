"""按代码 / 名称 / 拼音找标的的 **JSON 入口**：stdin 进 ``{query}`` 或 ``{queries: [...]}``，stdout 出候选。

给共用搜索框和自选批量粘贴用，不需要模型。优先东财，主源异常或无结果时切换腾讯联想。
支持中文名、拼音首字母和代码；响应中标明实际来源。
各来源这次的结果放在输出顶层的 ``source_attempts``（[{source, iface, outcome, note}]，编号同编排器 source_fallback.ts：
东财 ``em_search``、腾讯 ``tencent``，接口 ``search``）：编排器把它记进全站共用的来源状态（东财联想失败、改用腾讯），
不回给页面。东财联想取到了但没结果、腾讯却搜到了，东财记「内容不全」。演练关掉的来源记 ``disabled``。

🔴 只留本产品能处理的三地标的：沪深京 A 股（含科创板、创业板）、沪深场内基金（ETF / LOF）、
   港股、美股。指数、板块、期货、期权、债券、场外基金、新三板、其他国家的股票一律不进候选。
🔴 港股只留 00001–09999：按港交所《Stock Code Allocation Plan》（2026-03-12 版），
   10000–29999 是衍生权证、47000–48999 是界内证、49500–69999 是牛熊证、80000–89999 是人民币柜台，
   这些不是股票本身，搜「腾讯」时不该把一串「腾讯法兴七三购A」排进来。
🔴 输出的代码是界面和台账用的规范形（``600519`` / ``00700.HK`` / ``BRK.B``），与前端 ``normalizeMarketSymbol`` 一致。
🔴 批量模式只在能唯一确定时才替用户选（代码完全一致、名称完全一致、拼音完全一致、或者只有一个候选）；
   有歧义就把候选交回去让用户点，不猜。

用法::

    echo '{"query":"gzmt"}' | python -m backtest.symbol_search
    echo '{"queries":["茅台","txkg","AAPL"]}' | python -m backtest.symbol_search
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from backtest.stdio_utf8 import force_utf8_stdio

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / ".agents" / "skills" / "data-access" / "scripts"))
from common import current_code  # noqa: E402

MAX_QUERY_LEN = 30
MAX_BATCH = 30
DEFAULT_LIMIT = 8
MAX_LIMIT = 20
#: 向接口要的条数比最终给的多：期货、期权、板块等会被筛掉，要多留余量
FETCH_COUNT = 20

#: 东财 SecurityTypeName → 是否是本产品认的 A 股 / 场内基金（MktNum 为 0 深/京、1 沪）
A_TYPES = {"沪A": "股票", "深A": "股票", "京A": "股票", "科创板": "股票", "创业板": "股票", "基金": "场内基金"}
US_MKTS = {"105", "106", "107"}
HK_MKT = "116"

_US_TICKER = re.compile(r"^[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?$")


class SearchError(ValueError):
    """入参不对，或接口不通（错误文字会原样显示在搜索框下面）。"""


def normalize_code(text: str) -> Optional[str]:
    """把一段文字按「代码」理解成规范形；认不出返回 None。和前端 normalizeMarketSymbol 同一套规则：北交所老代码给现在的代码。"""
    raw = current_code(text.strip())
    if not raw:
        return None
    m = re.match(r"^(?:sh|sz|bj)(\d{6})$", raw, re.I) or re.match(r"^(\d{6})\.(?:sh|sz|bj)$", raw, re.I)
    if m:
        return m.group(1)
    if re.fullmatch(r"\d{6}", raw):
        return raw
    m = re.match(r"^hk[:.]?(\d{1,5})$", raw, re.I) or re.match(r"^(\d{1,5})\.hk$", raw, re.I)
    digits = m.group(1) if m else (raw if re.fullmatch(r"\d{1,5}", raw) else None)
    if digits:
        return f"{digits.zfill(5)}.HK"
    m = re.match(r"^us([A-Z][A-Za-z0-9]{0,9}(?:[.-][A-Za-z0-9]{1,4})?)$", raw) or \
        re.match(r"^us[:.]([a-z][a-z0-9]{0,9}(?:[.-][a-z0-9]{1,4})?)$", raw, re.I)
    ticker = (m.group(1) if m else raw).upper()
    return ticker if _US_TICKER.match(ticker) else None


def _match_of(row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """东财一行 → 本产品的候选；不是三地可处理的标的返回 None。"""
    code = str(row.get("Code") or "").strip()
    name = str(row.get("Name") or "").strip()
    mkt = str(row.get("MktNum") or "")
    stype = str(row.get("SecurityTypeName") or "")
    pinyin = str(row.get("PinYin") or "").upper()
    if not code or not name:
        return None
    if mkt in ("0", "1") and re.fullmatch(r"\d{6}", code) and stype in A_TYPES:
        return {"symbol": code, "name": name, "market": "CN", "kind": A_TYPES[stype], "board": stype, "pinyin": pinyin}
    if mkt == HK_MKT and re.fullmatch(r"\d{5}", code) and 1 <= int(code) <= 9999:
        return {"symbol": f"{code}.HK", "name": name, "market": "HK", "kind": "港股", "board": "港股", "pinyin": pinyin}
    if mkt in US_MKTS:
        ticker = code.upper().replace("_", ".")   # 东财把 BRK.B 写成 BRK_B
        if _US_TICKER.match(ticker):
            return {"symbol": ticker, "name": name, "market": "US", "kind": "美股", "board": "美股", "pinyin": pinyin}
    return None


def _clean_query(q: Any) -> str:
    if not isinstance(q, str):
        raise SearchError("搜索词要是文字")
    q = q.strip()
    if not q:
        raise SearchError("搜索词是空的")
    if len(q) > MAX_QUERY_LEN:
        raise SearchError(f"搜索词太长（最多 {MAX_QUERY_LEN} 个字）")
    return q


def tencent_suggest_rows(query: str) -> List[Dict[str, Any]]:
    """腾讯联想转成统一候选行；只解析数据，不执行返回的 JavaScript。"""
    from sources._http import http_get
    response = http_get("https://smartbox.gtimg.cn/s3/", params={"q": query, "t": "all"},
                        headers={"User-Agent": "Mozilla/5.0", "Referer": "https://gu.qq.com/"}, timeout=8)
    response.raise_for_status()
    return parse_tencent_suggestions(response.text)


def parse_tencent_suggestions(text: str) -> List[Dict[str, Any]]:
    match = re.fullmatch(r'\s*v_hint\s*=\s*("(?:[^"\\]|\\.)*")\s*;?\s*', text)
    if not match:
        raise ValueError("联想返回结构不正确")
    payload = json.loads(match.group(1))
    if payload in ("", "N"):
        return []
    rows: List[Dict[str, Any]] = []
    for item in payload.split("^"):
        fields = item.split("~")
        if len(fields) != 5:
            continue
        exchange, code, name, pinyin, kind = fields
        mkt, board = "", ""
        if exchange in ("sh", "sz", "bj") and re.fullmatch(r"\d{6}", code):
            # 🔴 腾讯把科创板标成 GP-A-KCB（2026-12-15 实测 688981 / 688560 / 688256），只认 GP-A 会把科创板全丢掉
            if kind == "GP-A" or kind.startswith("GP-A-"):
                board = "京A" if exchange == "bj" else "科创板" if code.startswith("68") else "创业板" if code.startswith("30") else "沪A" if exchange == "sh" else "深A"
            elif kind in ("ETF", "LOF"):
                board = "基金"
            mkt = "1" if exchange == "sh" else "0"
        elif exchange == "hk" and kind in ("GP", "ETF"):
            mkt, board = HK_MKT, "港股"
        elif exchange == "us" and kind in ("GP", "ETF"):
            ticker, _, venue = code.rpartition(".")
            mkt = {"oq": "105", "o": "105", "n": "106", "a": "107", "p": "107"}.get(venue.lower(), "")
            code, board = ticker.upper(), "美股"
        if mkt and board:
            rows.append({"Code": code, "Name": name, "MktNum": mkt, "SecurityTypeName": board, "PinYin": pinyin})
    return rows


def _attempt(source: str, outcome: str, note: str = "") -> Dict[str, str]:
    return {"source": source, "iface": "search", "outcome": outcome, "note": note[:300]}


def _failure(source: str, exc: BaseException) -> Dict[str, str]:
    from source_drill import is_drill_error
    return _attempt(source, "disabled" if is_drill_error(exc) else "broken", f"{type(exc).__name__}: {exc}")


def _search(query: str, limit: int, attempts: Optional[List[Dict[str, str]]] = None) -> tuple[List[Dict[str, Any]], str]:
    from sources.eastmoney import suggest_rows   # 延迟导入：入参校验不需要联网层
    ask = current_code(query)   # 北交所老代码换成现在的再问，别的原样
    tried: List[Dict[str, str]] = []
    rows, source, primary_ok = [], "东财搜索联想", False
    primary_error: Optional[BaseException] = None
    # 东财偶尔一次请求失败；先重试一次再换腾讯 —— 腾讯联想不收北交所，能用东财就用东财
    for _ in range(2):
        try:
            rows = suggest_rows(ask, FETCH_COUNT)
            primary_ok = True
            break
        except Exception as exc:  # noqa: BLE001 — 单源异常交给独立备用源，不向用户暴露解析异常。
            primary_error = exc
            continue
    if not primary_ok and primary_error is not None:
        tried.append(_failure("em_search", primary_error))
    try:
        if not rows:
            try:
                rows, source = tencent_suggest_rows(ask), "腾讯搜索联想"
            except Exception as exc:  # noqa: BLE001
                tried.append(_failure("tencent", exc))
                if primary_ok:
                    tried.insert(0, _attempt("em_search", "ok", "没有搜到"))
                else:
                    raise SearchError("名称搜索服务暂不可用，请稍后重试，或直接输入完整代码") from exc
            else:
                if primary_ok:
                    # 东财接口通了但没搜到：腾讯搜到了就是东财这次的结果不全，都没搜到就是真没有
                    tried.append(_attempt("em_search", "incomplete" if rows else "ok", "东财没搜到，腾讯搜到了" if rows else "没有搜到"))
                tried.append(_attempt("tencent", "ok"))
        else:
            tried.append(_attempt("em_search", "ok"))
    finally:
        if attempts is not None:
            attempts.extend(tried)
    out: List[Dict[str, Any]] = []
    seen = set()
    for row in rows:
        m = _match_of(row)
        if m and m["symbol"] not in seen:
            seen.add(m["symbol"])
            out.append(m)
    if query.isdigit():
        # 东财把「688」排成 600688、601688… 在前，科创板 688xxx 被截掉；数字搜的是号段，代码开头一致的排前面（其余保持源站顺序）
        out.sort(key=lambda m: not m["symbol"].startswith(query))
    return out[:limit], source


def search(query: str, limit: int = DEFAULT_LIMIT, attempts: Optional[List[Dict[str, str]]] = None) -> List[Dict[str, Any]]:
    """主源异常或无结果时自动切换；候选保留原有市场过滤。attempts 给了就把各来源这次的结果追加进去。"""
    return _search(query, limit, attempts)[0]


def resolve(query: str, matches: List[Dict[str, Any]]) -> Dict[str, Any]:
    """批量粘贴时替用户选一个：只有能唯一确定才选，否则交回候选。

    某条规则命中多个时（「中国平安」A 股和港股同名、「ndsd」两地宁德时代），只把命中的那几个交回去，
    接口顺带联想出来的无关标的（一串美股债券 ETF）不再列给用户。
    """
    code = normalize_code(query)
    upper = query.upper()
    # 写的是北交所老代码：给的是现在的代码，说清楚换了号
    typed = re.search(r"\d{6}", query)
    renamed = f"代码已变更：{typed[0]} → {code}" if typed and code and typed[0] not in code else ""
    rules = (
        (renamed or "代码一致", lambda m: code is not None and m["symbol"] == code),
        ("名称一致", lambda m: m["name"] == query),
        ("拼音一致", lambda m: bool(m["pinyin"]) and m["pinyin"] == upper),
    )
    for why, hit in rules:
        hits = [m for m in matches if hit(m)]
        if len(hits) == 1:
            return {"pick": hits[0], "reason": why}
        if len(hits) > 1:
            return {"pick": None, "reason": f"{why}的有 {len(hits)} 个，请选一个", "matches": hits}
    if not matches and code is not None and not re.fullmatch(r"[A-Z]+", code):
        # 搜索索引里偶尔没有（如 BRK.B），但长得明确就是代码（6 位数字 / 港股 / 带股份类别的美股），按原样用
        market = "HK" if code.endswith(".HK") else "CN" if re.fullmatch(r"\d{6}", code) else "US"
        return {"pick": {"symbol": code, "name": "", "market": market, "kind": "", "board": "", "pinyin": ""},
                "reason": renamed or "搜索里没有，按代码原样使用，请核对"}
    if len(matches) == 1:
        return {"pick": matches[0], "reason": "只有一个候选"}
    if not matches:
        return {"pick": None, "reason": "没找到"}
    return {"pick": None, "reason": f"有 {len(matches)} 个可能，请选一个"}


def build(req: Dict[str, Any], attempts: Optional[List[Dict[str, str]]] = None) -> Dict[str, Any]:
    if "queries" in req:
        qs = req["queries"]
        if not isinstance(qs, list) or not qs:
            raise SearchError("queries 要是非空列表")
        if len(qs) > MAX_BATCH:
            raise SearchError(f"一次最多查 {MAX_BATCH} 个名称")
        items = []
        for raw in qs:
            q = _clean_query(raw)
            matches, source = _search(q, DEFAULT_LIMIT, attempts)
            # code：这段文字如果当代码理解是什么（纯字母没搜到时，界面可以让用户确认「就按美股代码加」）
            # resolve 收窄了候选时，它给的 matches 覆盖前面的完整列表
            items.append({"query": q, "code": normalize_code(q), "matches": matches, "source": source, **resolve(q, matches)})
        return {"items": items, "source": "标的搜索联想（各项标注实际来源）"}
    q = _clean_query(req.get("query"))
    limit = req.get("limit", DEFAULT_LIMIT)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= MAX_LIMIT:
        raise SearchError(f"limit 要是 1 到 {MAX_LIMIT} 的整数")
    matches, source = _search(q, limit, attempts)
    return {"query": q, "matches": matches, "source": source}


CATALOG = {
    "description": "按代码、中文名或拼音首字母找 A 股 / 场内基金 / 港股 / 美股，给出规范代码。"
                   "批量模式只在能唯一确定时替你选，有歧义就列出候选。不含指数、期货、期权、权证和牛熊证。",
    "parameters": {
        "query": "一个搜索词，如 gzmt / 茅台 / 600519 / 腾讯 / AAPL",
        "limit": f"最多返回几个候选（1–{MAX_LIMIT}，默认 {DEFAULT_LIMIT}）",
        "queries": f"批量模式：搜索词列表（最多 {MAX_BATCH} 个），与 query 二选一",
    },
}


def main() -> None:
    force_utf8_stdio()
    raw = sys.stdin.read()
    try:
        req = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError as exc:
        print(json.dumps({"ok": False, "error": f"入参不是合法 JSON：{exc}"}, ensure_ascii=False))
        return
    if not isinstance(req, dict):
        print(json.dumps({"ok": False, "error": "入参必须是对象"}, ensure_ascii=False))
        return
    if req.get("action") == "catalog":
        print(json.dumps({"ok": True, "catalog": CATALOG}, ensure_ascii=False))
        return
    attempts: List[Dict[str, str]] = []
    tail = lambda: {"source_attempts": attempts[:60]} if attempts else {}  # noqa: E731
    try:
        result = build(req, attempts)
    except SearchError as exc:
        print(json.dumps({"ok": False, "error": str(exc), **tail()}, ensure_ascii=False))
        return
    print(json.dumps({"ok": True, "result": result, **tail()}, ensure_ascii=False))


if __name__ == "__main__":
    main()
