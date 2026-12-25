"""人物持仓快照与成交表：官方比赛表格 + 交易类图片（按版面切列）+ 行情硬核对 + 持仓差分推算 + 覆盖与缺口。

  python -I scripts/mentor_data_trades.py --mentor tgb-1116585 [--bars-wanted-only]

先跑 mentor_data_posts.py 与 mentor_data_images.py。流程：
  1. 解析交易类图片的表格行（叠行模板 / 单行表 / 清仓分析页），委托未成、撤单、零成交、逆回购不进成交表，另存 orders_excluded.jsonl。
  2. 写出 bars-wanted.json（成交里出现的代码与年份），由 fetch_daily_bars_tencent.py 串行取不复权日线；再跑本脚本核对。
  3. 定 verify 等级 A/B/C；C 级行裁成小图到 crops/，人工看图结论写 manual-corrections.json 后重跑即生效。
  4. 持仓：官方比赛持仓表直接入；图片持仓过了版面自洽核对才入，没过的进 positions_rejected.jsonl。
  5. 持仓差分推算成交（官方类别标签、同账户相邻交易日数量变化），与真实成交互相核对。
  6. coverage.json、report-stats.json。
个人交割与持仓明细只写本机 .local/，不进仓库、不进 AI 数据包。
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_daily_bars_tencent import bars_for, trading_days  # noqa: E402
from mentor_data_common import DATA, OCR_CACHE, Mentor, Names, bare, half, mentor, read_json, read_jsonl, security_kind, write_json, write_jsonl  # noqa: E402
from mentor_data_tables import fix_side, parse_closed_trades, parse_datetime, parse_number, parse_pc_rows, parse_rows_by_content, parse_single, parse_stacked, status_of  # noqa: E402

OCR_BIN = DATA / "bin" / "mentor_ocr"
PRICE_TOL = 0.01
REPO_NAME = re.compile(r"^(R-?\d{3}|GC\d{3}|RC\d{3}|Ｒ-\d{3})$")


# ---------------- 交易日历与名称 ----------------

class Calendar:
    def __init__(self, years=range(2005, 2027)):
        self.days: set[str] = set()
        self.known_years: set[int] = set()
        for y in years:
            d = trading_days(y)
            if d:
                self.days |= d
                self.known_years.add(y)
        self.sorted = sorted(self.days)

    def is_trading(self, day: str) -> bool | None:
        if int(day[:4]) not in self.known_years:
            return None
        return day in self.days

    def on_or_before(self, day: str) -> str | None:
        import bisect
        i = bisect.bisect_right(self.sorted, day)
        return self.sorted[i - 1] if i else None

    def prev(self, day: str) -> str | None:
        import bisect
        i = bisect.bisect_left(self.sorted, day)
        return self.sorted[i - 1] if i else None

    def adjacent(self, a: str, b: str) -> bool:
        return self.prev(b) == a


class Resolver:
    """简称 → 代码。精确命中优先；OCR 错一个字的（三字以上简称）在全表里唯一时才采纳，并标 fuzzy。"""

    def __init__(self, names: Names):
        self.names = names
        self.by_len: dict[int, list[str]] = defaultdict(list)
        for key in names.loose:
            self.by_len[len(key)].append(key)

    def resolve(self, raw: str, day: str | None) -> tuple[str | None, str, list[str]]:
        name = re.sub(r"[\s　]", "", half(raw or ""))
        name = name.replace("Ａ", "A").replace("Ｂ", "B")
        if not name:
            return None, "empty", []
        codes = self.names.codes_for(name)
        how = "exact"
        if not codes and len(bare(name)) >= 3:
            target = bare(name)
            near = set()
            for key in self.by_len[len(target)]:
                if sum(a != b for a, b in zip(key, target)) == 1:
                    near |= self.names.loose[key]
            codes, how = near, "fuzzy"
        if not codes and len(name) >= 4:
            # 左侧「买 / 卖」角标常与简称粘成一块（「网智能自控」）：去掉首字后能精确命中才采纳
            codes, how = self.names.codes_for(name[1:]), "strip_badge"
        codes = {c for c in codes if security_kind(c) == "stock"}
        if day:
            alive = set()
            for c in codes:
                entry = self.names.dated.get(c)
                if entry and ((entry.get("listed") and entry["listed"] > day) or (entry.get("delisted") and entry["delisted"] < day)):
                    continue
                alive.add(c)
            codes = alive or codes
        if len(codes) == 1:
            return next(iter(codes)), how, sorted(codes)
        if day and len(codes) > 1:
            same = [c for c in codes if (self.names.name_on(c, day) or "") and bare(self.names.name_on(c, day)) == bare(name)]
            if len(same) == 1:
                return same[0], how + "+dated", sorted(codes)
        return None, "ambiguous" if codes else "unresolved", sorted(codes)


# ---------------- 图片与上下文 ----------------

def post_time(img: dict) -> str | None:
    """图片的发布时间：帖子楼层时间；官方比赛报单图没有楼层，用报单日期（当日收盘后报）。"""
    times = sorted(r["published"] for r in img.get("refs") or [] if r.get("published"))
    if times:
        return times[0]
    for ctx in img.get("contexts") or []:
        if ctx.get("reported_date"):
            return ctx["reported_date"] + "T15:00"
    return None


def load_ocr(sha: str) -> dict | None:
    p = OCR_CACHE / f"{sha}.json"
    return read_json(p) if p.exists() else None


def topic_titles(m: Mentor) -> dict[str, str]:
    out = {}
    for r in read_jsonl(m.out / "posts.jsonl"):
        if r.get("topic_title"):
            out.setdefault(r["tid"], r["topic_title"])
    return out


CONTEST_WORDS = re.compile(r"杯|实盘赛|实盘比赛|争霸赛|大赛|精英赛")


def contest_of(img: dict, titles: dict[str, str]) -> str | None:
    for ctx in img.get("contexts") or []:
        if ctx.get("kind") == "official_report_image" and ctx.get("seq"):
            return f"spmatch-{ctx['seq']}"
    for ref in img.get("refs") or []:
        title = titles.get(ref.get("tid") or "")
        if title and CONTEST_WORDS.search(title):
            return f"{title}（tid {ref['tid']}）"
    return None


def account_of(page_text: str) -> str | None:
    m = re.search(r"(?:关闭|美闭|←)?([一-鿿]{2,4}证[券劵])[-\s]*\*{0,4}(\*\*\d{4}|\d{2}\*+\d{4}|\d{4,12})", page_text)
    if not m:
        return None
    tail = re.sub(r"\D", "", m.group(2))[-4:]
    return f"{m.group(1).replace('劵', '券')}-{tail}"


def image_snapshot_date(page_text: str, posted: str | None, cal: Calendar) -> tuple[str | None, str]:
    """持仓图的日期：图内「持仓股同步于MM-DD」优先（年份取自发帖时间），否则用发帖日（盘前发的取前一交易日）。"""
    if not posted:
        return None, "unknown"
    pday = posted[:10]
    m = re.search(r"同步于(\d{2})-(\d{2})", page_text)
    if m:
        y = int(pday[:4])
        cand = f"{y:04d}-{m.group(1)}-{m.group(2)}"
        if cand > pday:
            cand = f"{y - 1:04d}-{m.group(1)}-{m.group(2)}"
        return cand, "image_sync_date"
    hhmm = posted[11:16] if len(posted) > 10 else ""
    if hhmm and hhmm < "09:15":
        return cal.prev(pday) or None, "post_date_previous_session"
    if cal.is_trading(pday):
        return pday, "post_date"
    return cal.on_or_before(pday), "post_date_last_session"


# ---------------- 成交 ----------------

def parse_trade_image(img: dict) -> tuple[dict | None, list[dict]]:
    ocr = load_ocr(img["sha"])
    if not ocr:
        return None, []
    for fn in (parse_closed_trades, parse_stacked, parse_single, parse_pc_rows, parse_rows_by_content):
        t = fn(ocr)
        if t and t["records"] and t["kind"] in ("deal", "order"):
            return t, t["records"]
    return None, []


def normalize_trade(rec: dict, tpl: dict, img: dict, idx: int, posted: str | None) -> dict:
    cd = tpl.get("comma_decimal", False)
    name = re.sub(r"\s", "", rec.get("name") or "")
    side = rec.get("side")
    side = side if side in ("buy", "sell") else fix_side(side or "")
    day = clock = None
    if rec.get("datetime"):
        day, clock = parse_datetime(rec["datetime"])
        if not side:
            lead = rec["datetime"].strip()[:1]
            side = {"买": "buy", "卖": "sell"}.get(lead)
    if rec.get("date"):
        day = parse_datetime(rec["date"])[0] or day
    if rec.get("time"):
        clock = parse_datetime(rec["time"])[1] or clock
    date_source = "image" if day else None
    if not day and posted:
        day, date_source = posted[:10], "post_date"
    t = tpl["template"]
    status_raw = rec.get("status")
    time_label = (tpl.get("labels") or {}).get("time") or ""
    if t in ("ths_order", "pc_rows_noheader") or t.startswith("single") and tpl["kind"] == "order":
        # 单行委托表的「成交价格 / 成交数量」列映射到 price / qty，叠行与 PC 版用 avg_price / filled_qty
        price = parse_number(rec.get("avg_price") if "avg_price" in rec else rec.get("price"), cd)
        qty = parse_number(rec.get("filled_qty") if "filled_qty" in rec else rec.get("qty"), cd)
        order_price = parse_number(rec.get("order_price"), cd)
        order_qty = parse_number(rec.get("order_qty"), cd)
        amount = parse_number(rec.get("amount"), cd) if t == "pc_rows_noheader" else None
        time_semantics = "unknown_header_cropped" if t == "pc_rows_noheader" else "order_time"
    else:
        price = parse_number(rec.get("price"), cd)
        qty = parse_number(rec.get("qty"), cd)
        order_price = parse_number(rec.get("order_price"), cd)
        order_qty = parse_number(rec.get("order_qty"), cd)
        amount = parse_number(rec.get("amount"), cd)
        time_semantics = ("order_time" if "委托" in time_label else "deal_time") if clock else None
    code_img = (re.search(r"(?<!\d)\d{6}(?!\d)", rec.get("code") or "") or [""])[0]
    lead = re.match(r"^(\d{6})(?=\D)", name)
    if lead:  # 代码和简称粘在名称列里（「000758中色股份」）
        code_img, name = code_img or lead.group(1), name[6:]
    if qty is not None and qty < 0:
        qty, side = -qty, side or "sell"
    if price is not None and price < 0:  # 有的券商交割单卖出的数量、均价都记负数
        price, side = -price, side or "sell"
    if amount is not None and amount < 0:
        amount = -amount
    fee = parse_number(rec.get("fee"), cd)
    status = status_of(status_raw or "") if status_raw else None
    return {
        "_key": f"{img['sha']}#{idx}", "_tpl": t, "_raw": {k: v for k, v in rec.items() if not k.startswith("_")}, "_box": rec.get("_box"),
        "_conf": rec.get("_conf"), "name_on_image": name, "side": side, "date": day, "date_source": date_source, "clock": clock,
        "time_semantics": time_semantics, "price": price, "qty": qty, "amount": amount, "fee": fee, "order_price": order_price,
        "order_qty": order_qty, "status_raw": status_raw, "status": status, "image_sha": img["sha"],
        "code_on_image": code_img if len(code_img) == 6 else None, "order_page": t in ("ths_order", "pc_rows_noheader") or tpl["kind"] == "order",
    }


def exclusion_reason(t: dict) -> str | None:
    if REPO_NAME.match(t["name_on_image"] or ""):
        return "逆回购，不并入股票交割"
    st = t["status"]
    q = t["qty"]
    if st in ("cancelled", "pending", "rejected") and not q:
        return {"cancelled": "撤单且成交数量0", "pending": "委托未成交（已报/未成）", "rejected": "废单"}[st]
    if q == 0:
        if st == "filled":
            return "状态写已成但成交数量为0，字段矛盾"
        return "成交数量为0"
    if t["_tpl"] == "ths_order" and t["price"] == 0:
        return "成交均价为0，未成交"
    return None


def apply_corrections(t: dict, corr: dict) -> dict | None:
    sha, _, idx = t["_key"].partition("#")
    c = corr.get(t["_key"]) or corr.get(f"{sha[:16]}#{idx}")  # 键可写全 sha 或前 16 位
    if not c:
        return None
    for k, v in (c.get("set") or {}).items():
        t[k] = v
    return c


STATUSBAR_CLOCK = re.compile(r"^(?:[^\d]{0,4})?(\d{1,2}):(\d{2})(?![:\d])")


def statusbar_clock(ocr: dict | None) -> str | None:
    """手机截图顶部状态栏的时钟（HH:MM），只看最上面 4% 的高度。"""
    for ln in (ocr or {}).get("lines", []):
        x, y, w, h = ln["box"]
        if y > 0.04:
            continue
        m = STATUSBAR_CLOCK.match(ln["text"].strip())
        if m and int(m.group(1)) < 24:
            return f"{int(m.group(1)):02d}:{m.group(2)}"
    return None


def neighbor_days(cal: Calendar, day: str, n: int = 3) -> list[str]:
    import bisect
    i = bisect.bisect_left(cal.sorted, day)
    if i >= len(cal.sorted) or cal.sorted[i] != day:
        return []
    return cal.sorted[max(0, i - n): i] + cal.sorted[i + 1: i + 1 + n]


def price_unique_to_day(code: str, day: str, price: float, cal: Calendar, n: int = 3) -> tuple[bool | None, list]:
    """价格是否只落在这一天的高低价内（前后各 n 个交易日都不在区间里）。邻日行情取不到（未缓存）就不下结论。"""
    others = neighbor_days(cal, day, n)
    if len(others) < 2 * n:
        return None, []
    also = []
    for d in others:
        bar, why = bars_for(code, d)
        if bar is None:
            if "停牌" in why:
                continue  # 当天没交易，不可能是那天成交
            return None, []
        if bar[2] - PRICE_TOL <= price <= bar[1] + PRICE_TOL:
            also.append(d)
    return not also, also


def date_evidence(t: dict, checks: dict, cal: Calendar) -> str | None:
    """委托页图内没有日期时，看有没有独立于「按发帖日推定」的日期证据。

    - 状态栏时钟：发帖当天是交易日，状态栏时间不早于页面上最晚的委托时间、不晚于发帖时间、且相差不到 3 小时（截图就在当天）。
    - 发帖时间落在当天交易时段（09:15–15:00），且成交价只落在这一天的高低价内（前后各 3 个交易日都不在区间里）。
    """
    posted = t.get("_posted") or ""
    if checks.get("date_basis") != "post_date" or len(posted) < 16 or not t.get("date"):
        return None
    pclock = posted[11:16]
    sb = t.get("_statusbar")
    latest = t.get("_page_latest_clock")
    if sb and sb <= pclock and _minutes(pclock) - _minutes(sb) <= 180 and (not latest or latest[:5] <= sb) and sb >= "09:15":
        return f"状态栏时钟 {sb}（发帖 {pclock}）"
    if "09:15" <= pclock <= "15:00" and t.get("code") and t.get("price"):
        uniq, _also = price_unique_to_day(t["code"], t["date"], t["price"], cal)
        if uniq:
            return f"发帖时间 {pclock} 在当日交易时段，且成交价只落在当日高低价内（前后各 3 个交易日都不在区间）"
    return None


def _minutes(hhmm: str) -> int:
    return int(hhmm[:2]) * 60 + int(hhmm[3:5])


def name_vs_code(names: Names, code: str, name: str, day: str | None) -> str:
    """图上同时有代码和简称：简称是否是该代码（当天 / 曾经）的名字；OCR 错一个字（三字以上）记 fuzzy。"""
    rel = names.matches(code, name, day)
    if rel != "conflict":
        return rel
    target = bare(name)
    tchars = re.findall(r"[一-鿿]", target)
    for known in names.names_of.get(code, set()):
        k = bare(known)
        if len(k) == len(target) >= 3 and sum(a != b for a, b in zip(k, target)) == 1:
            return "fuzzy"
    for known in names.names_of.get(code, set()):
        kchars = re.findall(r"[一-鿿]", bare(known))
        common = sum(1 for c in set(tchars) if c in kchars)
        # OCR 把简称认错两个字（「充州蝶业」/ 兖州煤业）：代码在图上，同位置汉字过半相同才认
        same_pos = sum(1 for a, b in zip(tchars, kchars) if a == b)
        if len(tchars) == len(kchars) >= 3 and same_pos >= 2 and common * 2 >= len(kchars):
            return "ocr_similar"
    return rel


def check_trade(t: dict, names: Names, resolver: Resolver, cal: Calendar, amount_column: bool) -> None:
    checks: dict = {"ocr_conf_min": t.get("_conf"), "date_source": t["date_source"], "notes": []}
    if t["date_source"] == "post_date" and t.get("_posted"):
        d, basis = image_snapshot_date("", t["_posted"], cal)
        if d:
            t["date"] = d
        checks["date_basis"] = basis
    day = t["date"]
    if t.get("code") is not None:
        code, how, cands = t["code"], "manual", [t["code"]]
    elif t.get("code_on_image") and security_kind(t["code_on_image"]) in ("stock", "repo", "fund", "bond"):
        code, how, cands = t["code_on_image"], "code_on_image", [t["code_on_image"]]
    else:
        code, how, cands = resolver.resolve(t["name_on_image"], day)
    t["code"] = code
    t["name_that_day"] = names.name_on(code, day) if code and day else None
    if code is None:
        checks["name_code"] = {"ok": False, "how": how, "candidates": cands[:6]}
    elif how == "code_on_image":
        has_name = len(re.findall(r"[一-鿿]", t["name_on_image"] or "")) >= 2
        rel = name_vs_code(names, code, t["name_on_image"], day) if has_name else "code_only"
        if rel == "code_only" and not names.names_of.get(code):
            rel = "unknown"  # 名称表里没有这个代码，代码可能读错
        checks["name_code"] = {"ok": rel in ("dated", "undated", "fuzzy", "code_only", "ocr_similar"), "how": how, "relation": rel}
    else:
        rel = names.matches(code, t["name_on_image"], day) if how in ("exact", "exact+dated", "manual") else how
        ok = rel in ("dated", "undated", "fuzzy", "strip_badge", "fuzzy+dated") or (rel == "conflict" and how == "manual")
        checks["name_code"] = {"ok": ok, "how": how, "relation": rel}
    # 交易日
    td = cal.is_trading(day) if day else None
    checks["trading_day"] = {"ok": td, "reason": None if td is not None else "缺日期或日历未取"}
    # 价格在当日高低之间
    if code and day and t["price"]:
        bar, why = bars_for(code, day)
        if bar:
            o, hi, lo, c = bar
            ok = lo - PRICE_TOL <= t["price"] <= hi + PRICE_TOL
            checks["price_in_range"] = {"ok": ok, "low": lo, "high": hi}
        else:
            checks["price_in_range"] = {"ok": None, "reason": why}
    else:
        checks["price_in_range"] = {"ok": None, "reason": "缺代码、日期或价格"}
    # 成交数量按股计，必须是整数。相邻列粘连会读出「30000.008」这种尾巴：尾巴不足 0.01 就取整再核对金额，最高 B；否则判错
    if t["qty"] and abs(t["qty"] - round(t["qty"])) > 1e-6:
        raw_qty = t["qty"]
        if abs(raw_qty - round(raw_qty)) < 0.01:
            t["qty"] = float(round(raw_qty))
            checks["qty_integer"] = {"ok": True, "fixed_from": raw_qty}
            checks["notes"].append(f"数量读作 {raw_qty}，按整数股取 {int(t['qty'])}")
        else:
            checks["qty_integer"] = {"ok": False, "raw": raw_qty}
    # 价 × 量 = 金额
    if t["amount"] is not None and t["price"] and t["qty"]:
        calc = t["price"] * t["qty"]
        # 均价最多 3 位小数，舍入误差不超过 数量 × 0.0005；放宽到 0.0006 与金额的万分之一，再宽就会放过漏读的价位数字
        ok = abs(calc - t["amount"]) <= max(1.0, 0.0006 * t["qty"], 0.0001 * abs(t["amount"]))
        checks["amount_match"] = {"ok": ok, "calc": round(calc, 2)}
    else:
        checks["amount_match"] = {"ok": None, "reason": "原图无金额列" if not amount_column else "金额未识别"}
    # 成交量不能超过同一行的委托量（相邻列粘连时会读出「3700」+「3037…」= 37003037 这种数）
    if t.get("order_qty") and t["qty"]:
        checks["qty_le_order"] = {"ok": t["qty"] <= t["order_qty"], "order_qty": t["order_qty"]}
    missing_fields = [f for f in ("side", "price", "qty", "date") if not t.get(f)]
    if missing_fields:
        checks["notes"].append("缺字段：" + "、".join(missing_fields))
    if t.get("order_page"):
        ev = date_evidence(t, checks, cal) if t["date_source"] == "post_date" else None
        if ev:
            checks["date_evidence"] = ev
        if t["date_source"] == "post_date" and not missing_fields:
            checks["notes"].append("日期有独立证据：" + ev if ev else "日期按发帖日推定")
    t["checks"] = checks
    t["verify"] = grade(checks, missing_fields, amount_column, bool(t.get("order_page")))


def grade(checks: dict, missing_fields: list[str], amount_column: bool, order_page: bool = False) -> str:
    """A：图内各项齐全且全部核对通过；B：缺一项（原图无金额列，或日期取自发帖日）；C：缺两项以上或有核对不过。

    委托页（只有委托价 / 均价 / 成交量，天然没有金额列）单独定级：
      日期在图内、或有独立日期证据（状态栏时钟、发帖在交易时段且价格只落在当日区间），名称与价格核对通过 → A；
      日期只能按发帖日推定、价格在当日区间内、名称对得上 → B（标「日期按发帖日推定」）；其余 C。
    """
    if missing_fields:
        return "C"
    core = [checks["name_code"]["ok"], checks["trading_day"]["ok"], checks["price_in_range"]["ok"], checks["amount_match"]["ok"],
            checks.get("qty_le_order", {}).get("ok"), checks.get("qty_integer", {}).get("ok")]
    if any(x is False for x in core):
        return "C"
    if "fixed_from" in checks.get("qty_integer", {}):
        cap = "B"  # 数量是程序取整修正过的，不算图内原样核对通过
    else:
        cap = "A"
    level = _grade(checks, amount_column, order_page)
    return max(level, cap)


def _grade(checks: dict, amount_column: bool, order_page: bool) -> str:
    if checks["price_in_range"]["ok"] is None or checks["trading_day"]["ok"] is None:
        return "C"  # 取不到行情 / 日历，不是原图缺列
    if order_page:
        if checks["date_source"] == "image" or checks.get("date_evidence"):
            return "A"
        return "B" if checks["date_source"] == "post_date" else "C"
    absent = 0
    if checks["amount_match"]["ok"] is None:
        if amount_column:
            return "C"  # 有金额列却没识别出来，属识别存疑
        absent += 1
    if checks["date_source"] != "image":
        absent += 1  # 日期不在图内，取自发帖日
    if absent == 0:
        return "A"
    return "B" if absent == 1 else "C"


def business_of(t: dict) -> str:
    kind = security_kind(t.get("code"), t["name_on_image"])
    return {"stock": "stock", "repo": "repo", "fund": "fund", "bond": "bond"}.get(kind, "unknown")


def crop(img_path: Path, box: list[float], out: Path) -> bool:
    if not OCR_BIN.exists() or not box:
        return False
    x, y, w, h = box
    pad_y = h * 0.6 + 0.01
    args = [str(OCR_BIN), "crop", str(img_path), str(out), "0", str(max(0, y - pad_y)), "1", str(min(1 - max(0, y - pad_y), h + 2 * pad_y)), "2"]
    return subprocess.run(args, capture_output=True).returncode == 0


def reocr_sides(m: Mentor, todo: list[tuple[dict, dict]]) -> None:
    """整张图 OCR 漏掉了方向列（券商 PC 版红绿小字常这样）：把这一行裁出来放大 3 倍再识别一次，
    行内只认出一种方向词才采纳，记 checks.side_source=row_reocr。"""
    if not todo or not OCR_BIN.exists():
        return
    crop_dir = m.out / "row-crops"
    crop_dir.mkdir(exist_ok=True)
    listing = []
    keys = []
    for t, img in todo:
        box = t["_box"]
        key = "row-" + hashlib.sha256(f"{img['sha']}|{box}".encode()).hexdigest()[:32]
        keys.append(key)
        if (OCR_CACHE / f"{key}.json").exists():
            continue
        out = crop_dir / f"{key}.png"
        if not out.exists():
            x, y, w, h = box
            pad = h * 0.35
            args = [str(OCR_BIN), "crop", str(m.raw / img["file"]) if not Path(img["file"]).is_absolute() else img["file"], str(out),
                    "0", str(max(0, y - pad)), "1", str(min(1 - max(0, y - pad), h + 2 * pad)), "3"]
            if subprocess.run(args, capture_output=True).returncode != 0:
                continue
        listing.append(f"{key}\t{out}\n")
    if listing:
        lst = m.out / "row-ocr-todo.tsv"
        lst.write_text("".join(listing), "utf-8")
        subprocess.run([str(OCR_BIN), "ocr", str(lst), str(OCR_CACHE)], capture_output=True)
    for (t, _img), key in zip(todo, keys):
        o = load_ocr(key)
        if not o:
            continue
        sides = {fix_side(x["text"]) for x in o.get("lines", []) if re.search(r"[买卖入出]", x["text"]) and len(x["text"].strip()) <= 6} - {None}
        if len(sides) == 1:
            t["side"] = sides.pop()
            t["_side_source"] = "row_reocr"


def build_trades(m: Mentor, images: list[dict], names: Names, resolver: Resolver, cal: Calendar, titles: dict) -> tuple[list, list, list]:
    corr_path = m.out / "manual-corrections.json"
    corr = read_json(corr_path) if corr_path.exists() else {}
    trades, excluded, crops = [], [], []
    crop_dir = m.out / "crops"
    if crop_dir.exists():
        for old in crop_dir.glob("*.png"):
            old.unlink()
    for img in images:
        if not img.get("ocr") or img.get("class") not in ("deal", "order"):
            continue
        tpl, recs = parse_trade_image(img)
        if not tpl:
            excluded.append({"image_sha": img["sha"], "reason": "交易类图片但版面未识别出表格（残片或不支持的版式）", "codex_type": img.get("codex_type")})
            continue
        posted = post_time(img)
        amount_column = tpl["template"] in ("ths_deal", "ths_deal_today", "ths_closed_trades") or "amount" in tpl.get("columns", [])
        sb = statusbar_clock(load_ocr(img["sha"]))
        normed = [normalize_trade(rec, tpl, img, i, posted) for i, rec in enumerate(recs)]
        latest = max((x["clock"] for x in normed if x["clock"]), default=None)
        reocr_sides(m, [(x, img) for x in normed if not x["side"] and x.get("_box") and x["qty"]])
        for i, rec in enumerate(recs):
            t = normed[i]
            t["_posted"], t["_statusbar"], t["_page_latest_clock"] = posted, sb, latest
            c = apply_corrections(t, corr)
            if c and c.get("drop"):
                excluded.append(public_excluded(t, img, "人工看图：" + c.get("note", "非成交行")))
                continue
            why = "页面导航文字，不是成交行" if NAV_JUNK.fullmatch(t["name_on_image"] or "") else exclusion_reason(t)
            if why:
                excluded.append(public_excluded(t, img, why))
                continue
            check_trade(t, names, resolver, cal, amount_column)
            if t.get("_side_source"):
                t["checks"]["side_source"] = "整图漏读方向列，单行放大 3 倍重识别得到"
            if c:
                t["checks"]["manual"] = {"note": c.get("note"), "fields": sorted((c.get("set") or {}).keys()), "label": "人工看图纠正" if c.get("set") else "人工看图确认"}
                if c.get("confirm_only") and t["verify"] == "C":
                    t["checks"]["notes"].append("人工看图确认读数无误，但行情或名称核对仍不过")
            if c and c.get("keep_c_reason"):
                t["verify"] = "C"
                t["checks"]["notes"].append(c["keep_c_reason"])
            t["contest"] = contest_of(img, titles)
            t["business"] = business_of(t)
            trades.append(t)
            if t["verify"] == "C":
                out = m.out / "crops" / f"{img['sha'][:16]}-{i:02d}.png"
                out.parent.mkdir(exist_ok=True)
                if not out.exists():
                    crop(m.raw / img["file"], t["_box"], out)
                crops.append({"key": t["_key"], "crop": str(out), "raw": t["_raw"], "checks": t["checks"]})
    # 同一笔在多张图里出现：按 (日期, 时间, 代码, 方向, 价, 量) 去重
    seen: dict[tuple, dict] = {}
    unique = []
    for t in trades:
        k = (t["date"], t["clock"], t.get("code") or t["name_on_image"], t["side"], t["price"], t["qty"])
        if k in seen and seen[k]["image_sha"] != t["image_sha"]:
            seen[k].setdefault("also_in", []).append(t["image_sha"])
            continue  # 同一图内相同的几行是分笔成交，不合并
        seen[k] = t
        unique.append(t)
    return unique, excluded, crops


def public_excluded(t: dict, img: dict, reason: str) -> dict:
    return {"image_sha": img["sha"], "row": t["_key"], "reason": reason, "name_on_image": t["name_on_image"], "side": t["side"], "date": t["date"],
            "order_time": t["clock"], "order_price": t["order_price"], "order_qty": t["order_qty"], "filled_qty": t["qty"], "avg_price": t["price"],
            "status_raw": t["status_raw"]}


def trade_row(t: dict) -> dict:
    return {
        "date": t["date"], "time": t["clock"] if t["time_semantics"] == "deal_time" else None, "code": t.get("code"),
        "name_that_day": t.get("name_that_day"), "name_on_image": t["name_on_image"], "side": t["side"], "price": t["price"], "qty": t["qty"],
        "amount": t["amount"], "fee": t["fee"], "business": t["business"], "status": "filled", "source": "deal-image", "image_sha": t["image_sha"],
        "contest": t.get("contest"), "verify": t["verify"],
        "checks": {**t["checks"], "order_time": t["clock"] if t["time_semantics"] == "order_time" else None,
                   **({"displayed_time": t["clock"], "time_semantics": "表头被裁，时间列含义未知"} if t["time_semantics"] == "unknown_header_cropped" else {}),
                   "code_on_image": t.get("code_on_image"), "template": t["_tpl"],
                   "status_on_image": t["status_raw"], "row": t["_key"], **({"also_in": t["also_in"]} if t.get("also_in") else {})},
    }


# ---------------- 持仓 ----------------

# 参与「过关」判定的版面核对：价位落在 0.01 元格上、市值 = 数量 × 现价、浮动盈亏比例自洽。
# 「盈亏 = (现价 − 成本) × 数量」只作参考：同花顺「成本」口径随版本变（摊薄 / 含费），不能当硬条件。
GATING = {"price_grid", "mv_eq_qty_x_price", "float_pct", "lot_round"}
NON_STOCK = re.compile(r"标准[券劵]|申购|配号|中签|转债|[A-Z]?B$|^R-|^GC\d|逆回购|国债|理财|C[A-Z]B\d$|[A-Z]{2}[BP]\d$|[A-Z]X?C\d$|[A-Z]P\d$|ETF|ETE|LOF|进取|稳健|分级|基金")
NAV_JUNK = re.compile(r".?[页頁真贡]|明细|行情|自选|交易|资讯|查询")

def num(x, cd):
    return parse_number(x, cd) if isinstance(x, str) else x


def near(a: float | None, b: float | None, rel: float = 0.002, ab: float = 1.0) -> bool | None:
    if a is None or b is None:
        return None
    return abs(a - b) <= max(ab, rel * max(abs(a), abs(b)))


def position_checks(rec: dict, tpl: dict) -> tuple[dict, dict]:
    cd = tpl.get("comma_decimal", False)
    t = tpl["template"]
    qty = num(rec.get("qty") if "qty" in rec else rec.get("hold_qty"), cd)
    if qty is None and rec.get("available"):
        qty_av = num(rec.get("available"), cd)
    else:
        qty_av = num(rec.get("available"), cd)
    mv = num(rec.get("market_value"), cd)
    if not qty and mv:
        # 余额列为 0 但有市值：当天买入的在「在途股份」，有的客户端实际数量在「库存数量」
        for k in sorted(x for x in rec if x.startswith("qty_alt")):
            alt = num(rec.get(k), cd)
            if alt:
                qty = alt
                break
    cost = num(rec.get("cost"), cd)
    price = num(rec.get("price") if "price" in rec else rec.get("cur_price"), cd)
    qty_source = "image"
    if not qty and qty_av and "hold_qty" not in rec and "qty" not in rec:
        qty, qty_source = qty_av, "available"  # 表里只有「可用」列
    if not qty and mv and price:
        # 余额、可用都是 0 但有市值（当天买入、表里没有在途列）：市值 ÷ 现价恰好是整百股才采纳
        implied = mv / price
        lots = round(implied / 100) * 100
        if lots and abs(implied - lots) <= 0.002 * lots:
            qty, qty_source = float(lots), "market_value/price"
    vals = {"qty": qty, "available": qty_av, "market_value": mv, "cost": cost, "price": price, "qty_source": qty_source}
    ck: dict = {}
    if qty_source == "market_value/price":
        ck["lot_round"] = True  # 数量由市值÷现价得出，市值=数量×现价、价位格两项不再独立，只记整百股这一项
    elif qty and mv:
        implied = mv / qty
        vals["implied_price"] = round(implied, 4)
        ck["price_grid"] = abs(implied * 100 - round(implied * 100)) < 0.06  # A 股价位 0.01 元
    if qty and mv and price and qty_source != "market_value/price":
        ck["mv_eq_qty_x_price"] = near(mv, qty * price, 0.002, 1.0)
    if t == "ths_hold_float" or t == "ths_hold_float3":
        fp = num(rec.get("float_pnl"), cd)
        pct = num(rec.get("float_pnl_pct"), cd)
        if fp is not None and pct is not None and mv and mv - fp > 0:
            ck["float_pct"] = abs(fp / (mv - fp) * 100 - pct) <= 0.06
    if t == "ths_hold_cost":
        pnl = num(rec.get("pnl"), cd)
        if pnl is not None and price and cost and qty:
            ck["pnl_eq"] = near(pnl, (price - cost) * qty, 0.01, 2.0)
    if t.startswith("single"):
        pnl = num(rec.get("pnl"), cd)
        if pnl is not None and price and cost and qty:
            ck["pnl_eq"] = near(pnl, (price - cost) * qty, 0.02, 2.0)
    return vals, ck


def label_value(ocr: dict, label: str) -> float | None:
    """资产区「标签在上、数值在下」：取标签正下方（横向重叠、纵向最近）的数。"""
    lines = ocr.get("lines", [])
    lab = next((ln for ln in lines if ln["text"].replace(" ", "").startswith(label)), None)
    if not lab:
        return None
    lx, ly, lw, lh = lab["box"]
    best = None
    for ln in lines:
        x, y, w, h = ln["box"]
        if y <= ly + lh * 0.5 or y - ly > 0.08 or x > lx + lw or x + w < lx:
            continue
        v = parse_number(ln["text"])
        if v is not None and (best is None or y < best[0]):
            best = (y, v)
    return best[1] if best else None


def build_image_positions(m, images, names, resolver, cal, titles) -> tuple[list, list, list]:
    kept, rejected, snapshots = [], [], []
    for img in images:
        if not img.get("ocr") or img.get("class") != "holdings":
            continue
        ocr = load_ocr(img["sha"])
        tpl = parse_stacked(ocr) or parse_single(ocr)
        if not tpl or tpl["kind"] != "holdings":
            rejected.append({"image_sha": img["sha"], "reason": "持仓图但版面未识别出持仓表"})
            continue
        posted = post_time(img)
        day, dsrc = image_snapshot_date(tpl["page_text"], posted, cal)
        account = account_of(tpl["page_text"])
        total_mv = label_value(ocr, "总市值")
        sync = re.search(r"同步于\d{2}-\d{2}(\d{2}:\d{2})", tpl["page_text"])
        snap = {"image_sha": img["sha"], "date": day, "date_source": dsrc, "account": account, "posted": posted, "template": tpl["template"],
                "sync_time": sync.group(1) if sync else None, "total_mv": total_mv, "rows": [], "contest": contest_of(img, titles)}
        for i, rec in enumerate(tpl["records"]):
            name = re.sub(r"\s", "", rec.get("name") or "")
            if not name:
                continue
            vals, ck = position_checks(rec, tpl)
            code_img = (re.search(r"(?<!\d)\d{6}(?!\d)", rec.get("code") or "") or [""])[0]
            lead = re.match(r"^(\d{6})(?=\D)", name)
            if lead:
                code_img, name = code_img or lead.group(1), name[6:]
            if len(code_img) == 6 and security_kind(code_img) == "stock" and names.names_of.get(code_img):
                rel = name_vs_code(names, code_img, name, day)
                code, how = (code_img, f"code_on_image+{rel}") if rel != "conflict" else (None, "代码与简称对不上")
            else:
                code, how, cands = resolver.resolve(name, day)
            if vals["qty"] is None and vals["market_value"] == 0 and vals["available"] in (0, None):
                vals["qty"] = 0.0  # 清仓后留在列表里的空行
            gating = {k: v for k, v in ck.items() if k in GATING}
            passed = sum(1 for v in gating.values() if v is True)
            failed = [k for k, v in gating.items() if v is False]
            non_stock = NON_STOCK.search(name)
            zero = vals["qty"] == 0 and (vals["market_value"] in (0, None))
            if non_stock or NAV_JUNK.fullmatch(name):
                conf = "low"
                code = None
                how = "非A股股票行（标准券 / 新股申购 / 转债 / B股）" if non_stock else "页面导航文字"
            elif code and not failed and (passed >= 2 or (passed == 1 and day)):
                conf = "high" if passed >= 2 and dsrc == "image_sync_date" else "medium"
            elif code and zero and not failed:
                conf = "medium"
            else:
                conf = "low"
            row = {
                "date": day, "code": code, "name_on_image": name, "name_that_day": names.name_on(code, day) if code and day else None,
                "qty": vals["qty"], "cost": vals["cost"], "price": vals["price"], "market_value": vals["market_value"],
                "source": "image", "contest": snap["contest"], "image_sha": img["sha"], "confidence": conf,
                "checks": {"template": tpl["template"], "date_source": dsrc, "account": account, "sync_time": snap["sync_time"], "posted": posted,
                           "available": vals["available"], "implied_price": vals.get("implied_price"), "name_resolution": how, "qty_source": vals["qty_source"],
                           "arithmetic": ck, "row": f"{img['sha']}#{i}", "ocr_conf_min": rec.get("_conf")},
            }
            if conf == "low":
                row["checks"]["reject_reason"] = (how if non_stock or NAV_JUNK.fullmatch(name) else "名称对不上代码" if not code else "") + ("；版面核对不过：" + "、".join(failed) if failed else "") + ("；可核对项不足" if not failed and code else "")
                rejected.append(row)
            else:
                kept.append(row)
                snap["rows"].append(row)
        if snap["rows"] or tpl["records"]:
            snap["complete"] = bool(total_mv is not None and snap["rows"] and near(sum(r["market_value"] or 0 for r in snap["rows"]), total_mv, 0.01, 5.0))
            snapshots.append(snap)
    return kept, rejected, snapshots


def official_tables(m: Mentor) -> dict[str, dict]:
    """官方比赛表格，按 seq 合并：{seq: {income:[...], holdings:[{date,name,category}], source_url}}；只认 lookeUserID=本人。"""
    out: dict[str, dict] = {}
    for p in sorted(m.raw.rglob("official-tables-*.json")):
        d = read_json(p)
        if f"lookeUserID={m.uid}" not in (d.get("source_url") or "") and str(d.get("author_id")) != m.uid:
            continue
        seq = str(d.get("seq"))
        slot = out.setdefault(seq, {"income": {}, "holdings": [], "holdings_dates": set(), "files": [], "notes": []})
        slot["files"].append(str(p.relative_to(m.raw)))
        if d.get("note"):
            slot["notes"].append(d["note"])
        rows = [[c["text"] if isinstance(c, dict) else c for c in r] for pg in d.get("pages") or [] for r in pg["rows"]]
        if d.get("kind") == "income":
            for r in rows:
                if r and re.fullmatch(r"\d{6}", r[0]):
                    day = f"20{r[0][:2]}-{r[0][2:4]}-{r[0][4:6]}"
                    slot["income"][day] = dict(zip(["date", "init", "prev", "today", "flow", "pnl", "position_pct", "prev_ret", "ret", "total_ret", "rank", "n_stocks", "note"], [day] + r[1:]))
        elif d.get("kind") == "holdings":
            cur = None
            for r in rows:
                if not r or r[0] == "日期":
                    continue
                if re.fullmatch(r"\d{8}", r[0] or ""):
                    cur = f"{r[0][:4]}-{r[0][4:6]}-{r[0][6:8]}"
                    name, cat, qty, amt = r[3], r[4], r[5], r[6]
                elif len(r) >= 6 and cur:
                    name, cat, qty, amt = r[2], r[3], r[4], r[5]
                else:
                    continue
                key = (cur, name, cat)
                if key in {(h["date"], h["name"], h["category"]) for h in slot["holdings"]}:
                    continue
                slot["holdings"].append({"date": cur, "name": name, "category": cat, "qty": qty, "amount": amt})
                slot["holdings_dates"].add(cur)
    # 单独保存的收益明细（official-seq<N>-returns.json：columns + rows）
    for p in sorted(m.raw.rglob("official-seq*-returns.json")):
        d = read_json(p)
        if str(d.get("author_id")) != m.uid:
            continue
        seq = re.search(r"spmatchSeq=(\d+)", d.get("source_url") or "")
        if not seq:
            continue
        slot = out.setdefault(seq.group(1), {"income": {}, "holdings": [], "holdings_dates": set(), "files": [], "notes": []})
        slot["files"].append(str(p.relative_to(m.raw)))
        if d.get("competition"):
            slot["notes"].append(f"官方页比赛名：{d['competition']}")
        for r in d.get("rows") or []:
            if r and re.fullmatch(r"\d{6}", str(r[0])):
                day = f"20{r[0][:2]}-{r[0][2:4]}-{r[0][4:6]}"
                slot["income"].setdefault(day, dict(zip(["date", "init", "prev", "today", "flow", "pnl", "position_pct", "prev_ret", "ret", "total_ret", "rank", "n_stocks", "note"], [day] + list(r[1:]))))
    for slot in out.values():
        slot["holdings_dates"] = sorted(slot["holdings_dates"])
    return out


def build_official_positions(official: dict, names, resolver) -> tuple[list, list]:
    """官方持仓表：类别「买入 / 持仓」视为当日收盘持有（数量未公布记 null）；「卖出」不算持仓，转为推算成交。"""
    positions, labeled = [], []
    groups = group_identical_seqs(official)
    for seqs in groups:
        seq = seqs[0]
        for h in official[seq]["holdings"]:
            code, how, _ = resolver.resolve(h["name"], h["date"])
            qty = None if h["qty"] in ("--", "", None) else parse_number(h["qty"])
            base = {"date": h["date"], "code": code, "name_on_image": h["name"], "name_that_day": names.name_on(code, h["date"]) if code else None}
            if h["category"] in ("买入", "持仓"):
                positions.append({**base, "qty": qty, "cost": None, "price": None, "market_value": None if h["amount"] in ("--", "") else parse_number(h["amount"]),
                                  "source": "official-table", "contest": "、".join(f"spmatch-{s}" for s in seqs), "image_sha": None, "confidence": "high",
                                  "checks": {"category": h["category"], "name_resolution": how, "seqs": seqs, "note": "官方表数量、金额为「--」，记 null"}})
            if h["category"] in ("买入", "卖出"):
                labeled.append({**base, "side": "buy" if h["category"] == "买入" else "sell", "seqs": seqs})
    return positions, labeled


def group_identical_seqs(official: dict) -> list[list[str]]:
    """同一账户报名多个比赛时，各 seq 的持仓表相同或互为子集：合并成一组，只算一次。"""
    keyed = []
    for seq, slot in official.items():
        rows = {(h["date"], h["name"], h["category"]) for h in slot["holdings"]}
        if rows:
            keyed.append((seq, rows))
    keyed.sort(key=lambda x: -len(x[1]))
    groups: list[tuple[set, list[str]]] = []
    for seq, rows in keyed:
        for g in groups:
            if rows <= g[0] or len(rows & g[0]) >= 0.9 * len(rows):
                g[1].append(seq)
                break
        else:
            groups.append((set(rows), [seq]))
    return [sorted(g[1], key=int) for g in groups]


# ---------------- 持仓差分推算 ----------------

def infer_from_official(official: dict, labeled: list, cal: Calendar, names, resolver) -> list[dict]:
    out = []
    for lab in labeled:
        out.append(inferred_row(lab["date"], lab["code"], lab["name_on_image"], lab["name_that_day"], lab["side"], None, "B",
                                {"basis": "官方持仓表类别标签「买入/卖出」", "seqs": lab["seqs"], "qty": "官方表为「--」"}, "、".join(f"spmatch-{s}" for s in lab["seqs"])))
    # 相邻交易日的名单差：前一日持有、后一日不见且无「卖出」标签 → 推断卖出（C）
    for seqs in group_identical_seqs(official):
        hold = defaultdict(set)
        sold = defaultdict(set)
        for h in official[seqs[0]]["holdings"]:
            (sold if h["category"] == "卖出" else hold)[h["date"]].add(h["name"])
        days = sorted(set(hold) | set(sold))
        income = official[seqs[0]]["income"]
        for a, b in zip(days, days[1:]):
            if not cal.adjacent(a, b):
                continue
            for name in hold[a] - hold[b] - sold[b]:
                n_b = income.get(b, {}).get("n_stocks")
                code, _, _ = resolver.resolve(name, b)
                out.append(inferred_row(b, code, name, names.name_on(code, b) if code else None, "sell", None, "C",
                                        {"basis": "前一交易日在持仓表、当日既不在持仓也无卖出标签", "prev_day": a, "official_n_stocks_that_day": n_b},
                                        "、".join(f"spmatch-{s}" for s in seqs)))
    return out


def infer_from_snapshots(snapshots: list[dict], cal: Calendar) -> list[dict]:
    """同一账户、相邻交易日的图片持仓：数量变化推出买卖方向与数量。每日取最晚一张。"""
    by_acc: dict[str, dict[str, dict]] = defaultdict(dict)
    for s in snapshots:
        if not s["date"] or not s["rows"]:
            continue
        # 截图里认不出账户的：按同一种版面当作一个账户连起来，推算最高只给 C（可能混了不同账户）
        acc = s["account"] or "未识别账户"
        if not acc:
            continue
        cur = by_acc[acc].get(s["date"])
        if cur is None or (s["posted"] or "") > (cur["posted"] or ""):
            by_acc[acc][s["date"]] = s
    out = []
    for acc, days in by_acc.items():
        ds = sorted(days)
        for a, b in zip(ds, ds[1:]):
            if not cal.adjacent(a, b):
                continue
            A = {r["code"]: r for r in days[a]["rows"] if r["code"]}
            B = {r["code"]: r for r in days[b]["rows"] if r["code"]}
            for code in set(A) | set(B):
                qa = A[code]["qty"] if code in A else (0 if days[a]["complete"] else None)
                qb = B[code]["qty"] if code in B else (0 if days[b]["complete"] else None)
                if qa is None or qb is None or qa == qb:
                    continue
                side = "buy" if qb > qa else "sell"
                both_high = (code in A and A[code]["confidence"] == "high") and (code in B and B[code]["confidence"] == "high") and not acc.startswith("未识别账户")
                src = B.get(code) or A.get(code)
                out.append(inferred_row(b, code, src["name_on_image"], src["name_that_day"], side, abs(qb - qa), "B" if both_high else "C",
                                        {"basis": "同账户相邻交易日持仓数量差", "account": acc, "prev_day": a, "qty_prev": qa, "qty_this": qb,
                                         "prev_snapshot": days[a]["image_sha"], "this_snapshot": days[b]["image_sha"],
                                         "window": f"{a} {days[a]['sync_time'] or days[a]['posted']} → {b} {days[b]['sync_time'] or days[b]['posted']}",
                                         "note": "数量差是两张快照之间的净变化，可能含多笔或日内回转"}, src.get("contest")))
    return out


def inferred_row(day, code, name_img, name_day, side, qty, verify, checks, contest) -> dict:
    return {"date": day, "time": None, "code": code, "name_that_day": name_day, "name_on_image": name_img, "side": side, "price": None, "qty": qty,
            "amount": None, "fee": None, "business": "stock" if code and security_kind(code) == "stock" else "unknown", "status": "filled",
            "source": "inferred-from-positions", "image_sha": None, "contest": contest, "verify": verify, "checks": checks}


def cross_check(real: list[dict], inferred: list[dict]) -> dict:
    """真实交割（A/B/C）与推算成交互相核对。按 (代码, 日期) 对齐；推算的日期是窗口末日。"""
    idx = defaultdict(list)
    for t in real:
        if t.get("code"):
            idx[(t["code"], t["date"])].append(t)
    stats = Counter()
    detail = []
    used = set()
    for inf in inferred:
        hits = idx.get((inf["code"], inf["date"]), [])
        if not hits:
            stats["only_inferred"] += 1
            continue
        same = [h for h in hits if h["side"] == inf["side"]]
        if not same:
            stats["conflict"] += 1
            detail.append({"kind": "方向矛盾", "code": inf["code"], "date": inf["date"], "inferred": inf["side"], "real": sorted({h["side"] for h in hits}, key=str)})
            continue
        q = sum(h["qty"] or 0 for h in same)
        if inf["qty"] is not None and q and abs(q - inf["qty"]) > 0:
            stats["matched_side_qty_differs"] += 1
            detail.append({"kind": "方向一致、数量不同", "code": inf["code"], "date": inf["date"], "inferred_qty": inf["qty"], "real_qty_sum": q})
        else:
            stats["matched"] += 1
        for h in same:
            used.add(id(h))
    covered_days = {(i["date"]) for i in inferred}
    stats["only_real_on_covered_days"] = sum(1 for t in real if id(t) not in used and t["date"] in covered_days)
    stats["only_real_total"] = sum(1 for t in real if id(t) not in used)
    return {"stats": dict(stats), "detail": detail[:50]}


# ---------------- 主流程 ----------------

def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mentor", required=True)
    ap.add_argument("--raw")
    a = ap.parse_args()
    m = mentor(a.mentor, a.raw)
    images = list(read_jsonl(m.out / "images.jsonl"))
    if not images:
        raise SystemExit("先跑 mentor_data_images.py")
    names = Names()
    resolver = Resolver(names)
    cal = Calendar()
    titles = topic_titles(m)

    trades, excluded, crops = build_trades(m, images, names, resolver, cal, titles)
    wanted: dict[str, set[int]] = defaultdict(set)
    for t in trades:
        if t.get("code") and t.get("date"):
            y = int(t["date"][:4])
            wanted[t["code"]].add(y)
            # 委托页核对「价格只落在这一天」要看前后各 3 个交易日，年初年末跨年
            if t["date"][5:] <= "01-10":
                wanted[t["code"]].add(y - 1)
            if t["date"][5:] >= "12-20":
                wanted[t["code"]].add(y + 1)
    write_json(m.out / "bars-wanted.json", {c: sorted(y) for c, y in sorted(wanted.items())})

    img_pos, rejected, snapshots = build_image_positions(m, images, names, resolver, cal, titles)
    official = official_tables(m)
    off_pos, labeled = build_official_positions(official, names, resolver)
    # 同日同代码同来源只留一条：图片取发帖最晚的一张
    # 同一天同一代码有多张图时，留可信度最高的，同级取发帖最晚的
    img_pos.sort(key=lambda r: ({"medium": 0, "high": 1}.get(r["confidence"], 0), r["checks"]["posted"] or ""))
    dedup: dict[tuple, dict] = {}
    for r in img_pos:
        dedup[(r["date"], r["code"], r["checks"]["account"], r["contest"])] = r
    positions = sorted(off_pos + list(dedup.values()), key=lambda r: (r["date"] or "", r["code"] or "", r["source"]))

    real_rows = [trade_row(t) for t in trades if t["business"] == "stock" or t["verify"] != "A"]
    inferred = infer_from_official(official, labeled, cal, names, resolver) + infer_from_snapshots(snapshots, cal)
    xc = cross_check(real_rows, inferred)
    all_trades = sorted(real_rows + inferred, key=lambda r: (r["date"] or "", r["time"] or "", r["code"] or ""))

    write_jsonl(m.out / "trades.jsonl", all_trades)
    write_jsonl(m.out / "orders_excluded.jsonl", excluded)
    write_jsonl(m.out / "positions.jsonl", positions)
    write_jsonl(m.out / "positions_rejected.jsonl", rejected)
    write_jsonl(m.out / "c-review-queue.jsonl", crops)
    write_jsonl(m.out / "snapshots.jsonl", [{k: v for k, v in s.items() if k != "rows"} | {"n_rows": len(s["rows"])} for s in snapshots])

    stats = {
        "trades_deal_image": dict(Counter(r["verify"] for r in real_rows)),
        "trades_inferred": dict(Counter(r["verify"] for r in inferred)),
        "trades_inferred_by_basis": dict(Counter(r["checks"]["basis"] for r in inferred)),
        "excluded": dict(Counter(e["reason"] for e in excluded)),
        "positions": dict(Counter((r["source"], r["confidence"]) for r in positions).most_common()) if False else {f"{k[0]}/{k[1]}": v for k, v in Counter((r["source"], r["confidence"]) for r in positions).items()},
        "positions_rejected": len(rejected),
        "positions_rejected_reasons": dict(Counter((r.get("checks") or {}).get("reject_reason") or r.get("reason") for r in rejected).most_common(8)),
        "snapshots": len(snapshots), "snapshots_complete": sum(1 for s in snapshots if s.get("complete")),
        "cross_check": xc, "manual_corrections": sum(1 for r in real_rows if r["checks"].get("manual")),
        "c_queue": len(crops), "bars_wanted_codes": len(wanted),
    }
    stats["samples"] = evaluate_samples(m, images, [t | {"time": t["clock"]} for t in trades], excluded)
    write_json(m.out / "report-stats.json", stats)
    write_coverage(m, official, positions, all_trades, real_rows)
    print(json.dumps({k: v for k, v in stats.items() if k != "cross_check"}, ensure_ascii=False, indent=1))
    print("cross_check", xc["stats"])


# ---------------- 人工样本对答案 ----------------

def evaluate_samples(m: Mentor, images: list[dict], trades: list[dict], excluded: list[dict]) -> dict:
    """用 Codex 人工逐像素确认过的订单样本对答案。不属于本人物的样本也跑一遍同一套解析（图片在本机时），检验通用性。"""
    path = m.raw / "verified-order-samples.json"
    if not path.exists():
        return {}
    samples = read_json(path)
    by_sha = {i["sha"]: i for i in images}
    out = []
    for s in samples:
        price = s.get("average_fill_price")
        qty = s.get("filled_quantity")
        clock = s.get("order_time") or s.get("displayed_time")
        rows = [t for t in trades if t["image_sha"] == s["sha256"] or s["sha256"] in (t.get("also_in") or [])]
        scope = "本人物" if s.get("mentor_id") == m.id else f"其他人物 {s.get('mentor_id')}"
        if not rows and s["sha256"] not in by_sha:
            img_path = Path(s.get("image_path") or "")
            if img_path.exists():
                rows = parse_foreign_sample(s["sha256"], img_path)
        hit = [t for t in rows if t["qty"] == qty and t["price"] is not None and abs(t["price"] - price) < 0.0005
               and (bare(t["name_on_image"] or "") == bare(s["name"]) or (s.get("code") and (t.get("code_on_image") or t.get("code")) == s["code"]))]
        timed = [t for t in hit if (t.get("clock") or t.get("time") or (t.get("checks") or {}).get("order_time")) == clock]
        out.append({"name": s["name"], "scope": scope, "price": price, "qty": qty, "time": clock, "hit": bool(hit), "time_hit": bool(timed),
                    "verify": hit[0].get("verify") if hit else None, "why_missed": None if hit else (("图片不在本机" if not Path(s.get("image_path") or "").exists() else "版式未支持：表头被裁掉或整行文字粘成一块（券商 PC 版式），解析器没认出表格") if not rows else "解析结果与样本不一致：" + json.dumps(
                        [(t["name_on_image"], t["price"], t["qty"]) for t in rows][:6], ensure_ascii=False))})
    return {"total": len(out), "hit": sum(o["hit"] for o in out), "time_hit": sum(o["time_hit"] for o in out), "rows": out}


def parse_foreign_sample(sha: str, img_path: Path) -> list[dict]:
    if not (OCR_CACHE / f"{sha}.json").exists() and OCR_BIN.exists():
        listing = DATA / "sample-ocr.tsv"
        listing.write_text(f"{sha}\t{img_path}\n", "utf-8")
        subprocess.run([str(OCR_BIN), "ocr", str(listing), str(OCR_CACHE)], capture_output=True)
    tpl, recs = parse_trade_image({"sha": sha})
    if not tpl:
        return []
    return [normalize_trade(r, tpl, {"sha": sha}, i, None) for i, r in enumerate(recs)]


# ---------------- 覆盖与缺口 ----------------

def write_coverage(m: Mentor, official: dict, positions: list, trades: list, real: list) -> None:
    pstats = read_json(m.out / "posts-stats.json") if (m.out / "posts-stats.json").exists() else {}
    posts = list(read_jsonl(m.out / "posts.jsonl"))
    contests = []
    for seqs in group_identical_seqs(official) + [[s] for s, v in official.items() if not v["holdings"]]:
        for seq in seqs:
            slot = official[seq]
            inc = sorted(slot["income"])
            contests.append({
                "seq": seq, "name": KNOWN_SEQ.get(seq), "name_status": "官方比赛栏目已确认" if seq in KNOWN_SEQ else "届次名称待核（只有官方 seq 编号）",
                "period": [inc[0], inc[-1]] if inc else None, "income_days": len(inc), "holdings_days": len(slot["holdings_dates"]),
                "holdings_rows": len(slot["holdings"]), "same_account_as": [s for s in seqs if s != seq], "notes": slot["notes"],
                "image_position_days": len({p["date"] for p in positions if p["source"] == "image" and p["contest"] and f"spmatch-{seq}" in p["contest"]}),
                "deal_days": len({t["date"] for t in real if t.get("contest") and f"spmatch-{seq}" in t["contest"]}),
            })
    forum = defaultdict(lambda: {"position_days": set(), "deal_days": set()})
    for p in positions:
        if p["source"] == "image" and p["contest"] and not p["contest"].startswith("spmatch"):
            forum[p["contest"]]["position_days"].add(p["date"])
    for t in real:
        if t.get("contest") and not t["contest"].startswith("spmatch"):
            forum[t["contest"]]["deal_days"].add(t["date"])
    forum_list = [{"contest": k, "position_days": len(v["position_days"]), "deal_days": len(v["deal_days"]),
                   "first": min(v["position_days"] | v["deal_days"]), "last": max(v["position_days"] | v["deal_days"])} for k, v in forum.items()]
    # 发言里出现过的比赛帖（本人在比赛帖回复过）
    contest_threads = Counter()
    for r in posts:
        if r.get("topic_title") and CONTEST_WORDS.search(r["topic_title"]):
            contest_threads[(r["tid"], r["topic_title"])] += 1
    deal_dates = sorted({t["date"] for t in real if t["date"]})
    gaps = {
        "posts_index_summary_only": [{"tid": r["tid"], "reply_id": r["reply_id"], "published_at": r["published_at"], "topic_title": r["topic_title"]}
                                     for r in posts if r["body_status"] == "index_summary_only"],
        "official_holdings_missing": [{"seq": s, "note": "持仓页只有表头或未抓到；收益页有数据"} for s, v in official.items() if not v["holdings"] and v["income"]],
        "trades_c_level": [{"row": t["checks"].get("row"), "date": t["date"], "name_on_image": t.get("name_on_image")} for t in real if t["verify"] == "C"],
        "contest_threads_replied": [{"tid": k[0], "title": k[1], "own_replies": v} for k, v in contest_threads.most_common()],
    }
    cov = {
        "mentor": m.id, "uid": m.uid, "name": m.name, "generated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "contests_official": contests, "contests_forum_images": forum_list,
        "posts": {"index_total": pstats.get("index_total"), "full_text": pstats.get("full"), "index_summary_only": pstats.get("index_summary_only"),
                  "full_text_in_index": pstats.get("index_ids_with_full_text"), "by_source": pstats.get("by_source")},
        "positions": {"rows": len(positions), "days": len({p["date"] for p in positions}),
                      "by_source": dict(Counter(p["source"] for p in positions)),
                      "first": min((p["date"] for p in positions if p["date"]), default=None), "last": max((p["date"] for p in positions if p["date"]), default=None)},
        "trades": {"deal_image_rows": len(real), "deal_dates": deal_dates, "inferred_rows": len(trades) - len(real)},
        "gaps": gaps,
    }
    write_json(m.out / "coverage.json", cov)


KNOWN_SEQ = {"37": "第二届上证杯"}  # 官方比赛栏目明确写出的届次名；其余 seq 只有编号，待联网核对


if __name__ == "__main__":
    main()
