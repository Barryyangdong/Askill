"""建「代码 → 历次证券简称及起止日期」的本地表 knowledge/market/stock-name-history.json。

只覆盖人格档案 cases 里出现过的代码和名称（含同名、曾用名撞上的其他代码），不做全市场。数据源都是公开页：
  1. 东财 F10 公司资料（RPT_F10_BASIC_ORGINFO）：现简称、按先后排列的曾用名、上市日期。走仓库的串行封装 common.em_get。
  2. 深交所「简称变更」报表：深市每次更名的生效日期；深交所「终止上市」报表：退市日期。
  3. 上交所股票列表（含终止上市）：沪市上市 / 退市日期；上交所公告标题检索：沪市更名公告日期（公告日，标 approx）。
所有请求串行、带间隔，原始响应缓存在 .local/market-names/，中断后重跑会接着取。

用法：python scripts/build_stock_name_history.py            # 取数 + 生成
      python scripts/build_stock_name_history.py --offline  # 只用缓存重新生成
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".local" / "market-names"
OUT = ROOT / "knowledge" / "market" / "stock-name-history.json"
PERSONAS = ROOT / "knowledge" / "mentors" / "personas"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
EM_URL = "https://datacenter.eastmoney.com/securities/api/data/v1/get"
sys.path.insert(0, str(Path(__file__).resolve().parent))
from mentor_data_common import exchange_of  # noqa: E402  A 股号段按三位完整前缀判断


class _AShare:
    """兼容旧写法 A_SHARE.match(code)：沪深京 A 股股票号段（三位前缀）。"""

    @staticmethod
    def match(code: str) -> bool:
        return exchange_of(code or "") is not None


A_SHARE = _AShare()
MIN_GAP = 1.1  # 外部请求严格串行，间隔不少于 1 秒
G_REFORM_END = "2006-10-09"  # 股改「G」标记统一取消的日期
# 只看公告标题配不对、逐份看过正文的：最后这几个简称各自的第一天（公告里写的生效日，不是公告日）
CHECKED = {
    "600701": [("*ST工新", "2009-04-27"), ("工大高新", "2010-07-01"),   # 都写在 2010-06-30 的撤销公告里（2010-010）
               ("*ST工新", "2016-04-25"),                                # 2016-04-22 公告（2016-016）
               ("工大高新", "2017-02-14"),                               # 2017-02-11 公告（2017-017）
               ("*ST工新", "2018-05-03"),                                # 2018-05-02 公告（2018-042）
               ("退市工新", "2021-03-15")],                              # 2021-03-06 公告（2021-018），网址在 no-limit-first-days.json
}
OFFLINE = False


def half(text: str) -> str:
    """全角字母数字转半角、去空白：深交所报表里是「深发展Ａ」，帖子里写「深发展A」。"""
    out = []
    for ch in text or "":
        code = ord(ch)
        out.append(chr(code - 0xFEE0) if 0xFF01 <= code <= 0xFF5E else ch)
    return re.sub(r"\s+", "", "".join(out))


def cached(name: str, fetch):
    path = CACHE / name
    if path.exists():
        return json.loads(path.read_text())
    if OFFLINE:
        return None
    data = fetch()
    time.sleep(MIN_GAP)
    if data is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False))
    return data


def plain_get(url: str, params: dict, referer: str | None = None):
    import requests

    headers = {"User-Agent": UA} | ({"Referer": referer} if referer else {})
    for attempt in range(3):
        try:
            r = requests.get(url, params=params, headers=headers, timeout=20)
            if r.status_code == 200:
                return r.json()
        except Exception:  # noqa: BLE001 — 重试
            pass
        time.sleep(max(MIN_GAP, 1.5 * (attempt + 1)))
    return None


def em_all() -> list[dict]:
    """东财全量公司资料（约 50 页），只留 A 股。"""
    sys.path.insert(0, str(ROOT / ".agents" / "skills" / "data-access" / "scripts"))
    rows: list[dict] = []
    page, pages = 1, 1
    while page <= pages:
        def fetch(page=page):
            from common import em_get

            r = em_get(EM_URL, params={"reportName": "RPT_F10_BASIC_ORGINFO", "columns": "SECUCODE,SECURITY_CODE,SECURITY_NAME_ABBR,FORMERNAME,LISTING_DATE,TRADE_MARKET_CODE",
                                       "pageSize": 500, "pageNumber": page, "source": "HSF10", "client": "PC"}, timeout=20)
            body = r.json()
            return body["result"] if body.get("result") else None

        result = cached(f"em-orginfo/p{page:03d}.json", fetch)
        if not result:
            break
        pages = result["pages"]
        # 新三板（市场码 069001004*）与北交所共用 83/87/43 段，只留沪深京交易所上市的
        rows += [r for r in result["data"] if A_SHARE.match(r.get("SECURITY_CODE") or "") and not str(r.get("TRADE_MARKET_CODE") or "").startswith("069001004")]
        page += 1
    return rows


def szse_report(catalog: str, tab: str, label: str) -> list[dict]:
    rows: list[dict] = []
    page, pages = 1, 1
    while page <= pages:
        def fetch(page=page):
            body = plain_get("https://www.szse.cn/api/report/ShowReport/data", {"SHOWTYPE": "JSON", "CATALOGID": catalog, "TABKEY": tab, "PAGENO": page})
            block = next((b for b in body or [] if b["metadata"]["tabkey"] == tab), None)
            return {"pages": block["metadata"]["pagecount"], "data": block["data"]} if block and block["data"] else None

        result = cached(f"szse-{label}/p{page:03d}.json", fetch)
        if not result:
            break
        pages = result["pages"]
        rows += result["data"]
        page += 1
    return rows


def sse_list() -> list[dict]:
    rows: list[dict] = []
    page, pages = 1, 1
    while page <= pages:
        def fetch(page=page):
            body = plain_get("https://query.sse.com.cn/commonQuery.do", {
                "isPagination": "true", "sqlId": "COMMON_SSE_CP_GPJCTPZ_GPLB_ZZGP_L", "pageHelp.pageSize": 500, "pageHelp.pageNo": page,
                "pageHelp.beginPage": page, "pageHelp.endPage": page}, referer="https://www.sse.com.cn/")
            help_ = (body or {}).get("pageHelp") or {}
            return {"pages": help_.get("pageCount") or 1, "data": help_["data"]} if help_.get("data") else None

        result = cached(f"sse-list/p{page:03d}.json", fetch)
        if not result:
            break
        pages = result["pages"]
        rows += result["data"]
        page += 1
    return rows


def sse_bulletins(code: str, words: tuple[str, ...] = ("简称",), label: str = "sse-bulletin") -> list[dict]:
    """沪市某只股票标题里带关键词的公告：「简称」是更名公告，「风险警示 / 特别处理」是戴帽摘帽。"""
    def fetch():
        out = []
        for word in words:
            body = plain_get("https://query.sse.com.cn/security/stock/queryCompanyBulletinNew.do", {
                "isPagination": "true", "pageHelp.pageSize": 100, "pageHelp.pageNo": 1, "START_DATE": "1998-01-01", "END_DATE": "2026-12-31",
                "SECURITY_CODE": code, "TITLE": word}, referer="https://www.sse.com.cn/")
            if body is None:
                return None
            for group in (body.get("pageHelp") or {}).get("data") or []:
                for item in group if isinstance(group, list) else [group]:
                    out.append({"date": item.get("SSEDATE"), "title": item.get("TITLE")})
        return {"items": out}

    result = cached(f"{label}/{code}.json", fetch)
    return (result or {}).get("items", [])


def st_level(name: str) -> int:
    if name.startswith("退市") or name.endswith("退"):
        return 3
    return 2 if "*ST" in name else 1 if "ST" in name else 0


def st_boundaries(chain: list[str], bulletins: list[dict], boundary: dict[int, tuple[str, bool]]) -> dict[int, tuple[str, bool]]:
    """用戴帽 / 摘帽公告给 ST 相关的更名补日期。从最近的一次往前配：早年的公告可能查不到，宁可留空。"""
    events: list[tuple[str, str]] = []
    for item in sorted(bulletins, key=lambda b: b.get("date") or ""):
        title, date = half(item.get("title") or ""), iso(item.get("date"))
        if not date or re.search(r"可能|提示性|风险提示|或被|将被|申请|预计|进展|督导|核查|意见|问询|回复|说明会", title):
            continue
        kind = "off" if re.search(r"撤销|撤消", title) else "on" if re.search(r"实施|实行", title) and re.search(r"风险警示|特别处理", title) else None
        if kind and not (events and events[-1][0] == kind and (dt_days(events[-1][1], date) <= 60)):
            events.append((kind, date))
        elif kind:
            events[-1] = (kind, date)
    boundary = dict(boundary)
    used: set[int] = set()
    for i in reversed(range(len(chain) - 1)):
        if i in boundary:
            continue
        before, after = st_level(chain[i]), st_level(chain[i + 1])
        if before == after or 3 in (before, after):
            continue
        kind = "on" if after > before else "off"
        later = min((boundary[j][0] for j in boundary if j > i), default="9999-12-31")
        earlier = max((boundary[j][0] for j in boundary if j < i), default="0000-01-01")
        pick = next((k for k in reversed(range(len(events))) if k not in used and events[k][0] == kind and earlier <= events[k][1] <= later), None)
        if pick is not None:
            used.add(pick)
            boundary[i] = (events[pick][1], True)
    return boundary


def dt_days(a: str, b: str) -> int:
    import datetime as dt

    return abs((dt.date.fromisoformat(b) - dt.date.fromisoformat(a)).days)


def iso(value) -> str | None:
    text = str(value or "").strip()
    if re.fullmatch(r"\d{8}", text):
        return f"{text[:4]}-{text[4:6]}-{text[6:]}"
    return text[:10] if re.match(r"\d{4}-\d\d-\d\d", text) else None


def chain_of(row: dict) -> list[str]:
    """东财的曾用名链 + 现简称，去掉首日的 N 前缀和连续重复。"""
    names = [half(n) for n in (row.get("FORMERNAME") or "").split("→") if n.strip()]
    current = half(row.get("SECURITY_NAME_ABBR") or "")
    if current and (not names or names[-1] != current):
        names.append(current)
    out: list[str] = []
    for n in names:
        if re.match(r"^(N|XD|XR|DR)", n) and len(n) > 2 and len(names) > 1:
            continue
        if not out or out[-1] != n:
            out.append(n)
    return out or [current]


def spans_from_changes(listed: str | None, delisted: str | None, changes: list[dict], fallback: list[str]) -> list[dict]:
    """深市：按报表里的更名记录排出每个简称的起止日期。"""
    changes = sorted(changes, key=lambda c: c["date"])
    if not changes:
        return undated_spans(listed, delisted, fallback, {})
    spans = [{"name": changes[0]["before"], "from": listed, "to": changes[0]["date"]}]
    for i, c in enumerate(changes):
        spans.append({"name": c["after"], "from": c["date"], "to": changes[i + 1]["date"] if i + 1 < len(changes) else delisted})
    return [s for s in spans if s["name"] and (s["from"] is None or s["to"] is None or s["from"] < s["to"])]


def undated_spans(listed: str | None, delisted: str | None, chain: list[str], boundary: dict[int, tuple[str, bool]]) -> list[dict]:
    """沪市或没有更名记录的：只有先后顺序。boundary[i] 是第 i 个名字结束、第 i+1 个开始的日期。"""
    spans = []
    for i, name in enumerate(chain):
        start = (listed, False) if i == 0 else boundary.get(i - 1, (None, False))
        end = (delisted, False) if i == len(chain) - 1 else boundary.get(i, (None, False))
        span = {"name": name, "from": start[0], "to": end[0]}
        if start[1] or end[1]:
            span["approx"] = True
        spans.append(span)
    return spans


def sse_boundaries(chain: list[str], bulletins: list[dict]) -> dict[int, tuple[str, bool]]:
    boundary: dict[int, tuple[str, bool]] = {}
    for i, name in enumerate(chain[:-1]):
        if name.startswith("G") and not chain[i + 1].startswith("G"):
            boundary[i] = (G_REFORM_END, False)
    for item in sorted(bulletins, key=lambda b: b.get("date") or ""):
        title, date = half(item.get("title") or ""), iso(item.get("date"))
        if not date or not re.search(r"变更.*简称|简称.*变更|更名", title) or re.search(r"拟|预案|提示|议案|扩位", title):
            continue
        for i in reversed(range(len(chain) - 1)):  # 同一个简称可能用过两段，取时间上放得进去的最后一段
            if i in boundary or not (title.startswith(chain[i]) or chain[i + 1] in title):
                continue
            if st_level(chain[i + 1]) == 3 and "退市整理" not in title:  # 换成退市简称只会在进退市整理期那天
                continue
            if all(boundary[j][0] <= date for j in boundary if j < i) and all(boundary[j][0] >= date for j in boundary if j > i):
                boundary[i] = (date, True)  # 公告日，生效日通常在其后几天内
                break
    return boundary


def checked_boundaries(code: str, chain: list[str], boundary: dict[int, tuple[str, bool]]) -> dict[int, tuple[str, bool]]:
    """CHECKED 里的股票：看过公告正文的那几步用正文写的日期，前面的照旧。简称顺序和核对时对不上就停下，不硬套。"""
    rows = CHECKED.get(code)
    if not rows:
        return boundary
    first = len(chain) - len(rows)
    if first < 1 or chain[first:] != [name for name, _ in rows]:
        raise ValueError(f"{code} 的简称顺序变了：{chain}，CHECKED 里的日期要重新核对")
    kept = {i: v for i, v in boundary.items() if i < first - 1 and v[0] < rows[0][1]}
    return kept | {first - 1 + k: (day, False) for k, (_, day) in enumerate(rows)}


def wanted_from_personas(index: dict[str, set[str]]) -> tuple[set[str], set[str]]:
    """档案 cases 里出现的代码，以及按名称（现名或曾用名）能撞上的全部代码。"""
    codes: set[str] = set()
    names: set[str] = set()
    ordered = sorted(index, key=len, reverse=True)
    for path in sorted(PERSONAS.glob("*.json")):
        try:
            persona = json.loads(path.read_text())
        except ValueError:
            continue
        for mode in persona.get("modes", []):
            for case in mode.get("cases", []):
                text = half(case.get("stock", ""))
                codes |= {c for c in re.findall(r"(?<!\d)\d{6}(?!\d)", text) if A_SHARE.match(c)}
                rest = text
                for name in ordered:
                    if len(name) >= 3 and name in rest:
                        names.add(name)
                        rest = rest.replace(name, " ")
                for token in re.findall(r"[一-鿿]{2,}", rest):  # 剩下的可能是两字简称或外号
                    if token in index:
                        names.add(token)
                    else:
                        hits = {n for n in index if n.startswith(token)}
                        if 1 <= len({c for n in hits for c in index[n]}) <= 3:
                            names |= hits
    for name in names:
        codes |= index.get(name, set())
    return codes, names


def build(offline: bool = False, extra_codes: set[str] | None = None, all_market: bool = False) -> dict:
    """extra_codes：除人格档案外还要查更名公告的代码（如人物交割 / 持仓里出现的）。

    all_market=True 时表里收全部 A 股：深市按交易所更名报表全部带日期（不额外请求）；沪市只改过一次名以上的，
    只给 extra_codes 与档案里的代码查公告，其余只排先后顺序（from/to 为空）。
    """
    global OFFLINE
    OFFLINE = offline
    em = {r["SECURITY_CODE"]: r for r in em_all()}
    index: dict[str, set[str]] = {}
    for code, row in em.items():
        for name in set(chain_of(row)) | {half(n) for n in (row.get("FORMERNAME") or "").split("→") if n.strip()}:
            index.setdefault(name, set()).add(code)
    sz_changes: dict[str, list[dict]] = {}
    for r in szse_report("SSGSGMXX", "tab2", "names"):
        if iso(r.get("bgrq")):
            sz_changes.setdefault(r["zqdm"], []).append({"date": iso(r["bgrq"]), "before": half(r.get("bgqzqjc")), "after": half(r.get("bghzqjc"))})
    for code, rows in sz_changes.items():
        for c in rows:
            for name in (c["before"], c["after"]):
                if name:
                    index.setdefault(name, set()).add(code)
    sz_delist = {r["zqdm"]: iso(r.get("zzrq")) for r in szse_report("1793_ssgs", "tab2", "delist")}
    sh = {r.get("A_STOCK_CODE") or r.get("COMPANY_CODE"): r for r in sse_list()}
    (CACHE / "all-names.json").write_text(json.dumps({k: sorted(v) for k, v in index.items()}, ensure_ascii=False))

    codes, names = wanted_from_personas(index)
    wanted = codes | {c for c in (extra_codes or set()) if A_SHARE.match(c)}
    table_codes = wanted | ({c for c in set(em) | set(sz_changes) | set(sh) if A_SHARE.match(c or "")} if all_market else set())
    table: dict[str, dict] = {}
    for code in sorted(table_codes):
        row = em.get(code)
        sse_row = sh.get(code) or {}
        listed = iso((row or {}).get("LISTING_DATE")) or iso(sse_row.get("LIST_DATE"))
        if not row and not sse_row and code not in sz_changes:
            continue
        chain = chain_of(row) if row else [half(sse_row.get("COMPANY_ABBR") or "")]
        if exchange_of(code) == "sz":
            delisted = sz_delist.get(code)
            spans = spans_from_changes(listed, delisted, sz_changes.get(code, []), chain)
            source = "深交所简称变更报表" if sz_changes.get(code) else "东财公司资料（无更名记录）"
        else:
            delisted = iso(sse_row.get("DELIST_DATE"))
            fetch_ok = code in wanted and exchange_of(code) == "sh"
            boundary = sse_boundaries(chain, sse_bulletins(code) if fetch_ok else []) if len(chain) > 1 else {}
            if fetch_ok and len({st_level(n) for n in chain} - {3}) > 1:
                boundary = st_boundaries(chain, sse_bulletins(code, ("风险警示", "特别处理"), "sse-bulletin-st"), boundary)
            spans = undated_spans(listed, delisted, chain, checked_boundaries(code, chain, boundary))
            source = "东财曾用名顺序 + 公告正文写的更名日" if code in CHECKED else "东财曾用名顺序 + 上交所更名公告日" if len(chain) > 1 else "东财公司资料（无更名记录）"
        table[code] = {"listed": listed, "delisted": delisted, "names": spans, "source": source}
    result = {
        "note": "代码 → 历次证券简称。from/to 为空表示只知道先后顺序、不知道确切日期；approx 表示日期取的是更名公告日。" + ("收全部 A 股：深市日期来自交易所更名报表；沪市只为人格档案与人物交割持仓涉及的代码查了更名公告。" if all_market else "只覆盖人格档案案例涉及的股票。"),
        "sources": ["东方财富 F10 公司资料（现简称、曾用名顺序、上市日期）", "深圳证券交易所：简称变更、终止上市报表", "上海证券交易所：股票列表（含终止上市）、公告标题检索"],
        "codes": table,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, indent=1))
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--offline", action="store_true", help="不联网，只用 .local/market-names/ 里的缓存")
    parser.add_argument("--codes-file", action="append", default=[], help="JSON（代码列表或以代码为键的对象）：另外要查更名公告的代码，可给多次")
    parser.add_argument("--all-market", action="store_true", help="表里收全部 A 股（深市全带日期，不额外请求）")
    args = parser.parse_args()
    extra: set[str] = set()
    for f in args.codes_file:
        data = json.loads(Path(f).read_text())
        extra |= set(data if isinstance(data, list) else data.keys())
    result = build(args.offline, extra, args.all_market)
    codes = result["codes"]
    dated = sum(all(s["from"] and (s["to"] or i == len(v["names"]) - 1) for i, s in enumerate(v["names"])) for v in codes.values())
    print(f"写入 {OUT.relative_to(ROOT)}：{len(codes)} 个代码，其中 {dated} 个每段简称都有日期，{sum(bool(v['delisted']) for v in codes.values())} 个已退市")


if __name__ == "__main__":
    main()
