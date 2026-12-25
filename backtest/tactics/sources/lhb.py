"""龙虎榜：东财数据中心三张报表（上榜汇总、买入席位、卖出席位），按交易日落盘 `<side>/lhb/<年>/<日期>.json.gz`。

落盘的是报表原文里用得到的几列（`COLS`，含营业部编号和全称），不存分类结果。谁上了榜、有哪几类席位、是哪几家游资，
读的时候现算（`load`），用的就是复盘龙虎榜那一份：`sources.review_dragon.combine_dragon` 每只股票选一个披露事件，
席位按对照表 `sources.dragon_seats` 分类。所以同一只股票同一天，回测和复盘页分到的席位一样；对照表以后再改
（`SEATS_VERSION` 变了），夜里把面板重算一遍就行，不用重取。面板每天记着席位是按第几版分的（panel.py 的 `seats`）。

席位明细说不准的股票，席位是 None（缺数据），不当成没有：严重异常波动这类多日榜只按投资者类别给合计、没有营业部；
融资买入达 50% 的榜只公布买方、融券卖出达 50% 的榜只公布卖方；当天 18:30 之前明细可能还没补齐。
复盘页上这几种也写明「没有营业部明细」「对不上」。

没有人上榜的交易日也落一份空文件，表示「查过，没有」；但最近两天查到空的不落盘 ——
多半是当天的榜还没发布（交易所收盘后才出，数据中心更晚），落了空文件以后就再也不会去取了。

收盘后深交所先出、北交所其次、上交所最晚，席位明细比上榜汇总还晚（2026-12-09 实测 16:56 上交所才进来、买方席位 17:01 才补齐；
2026-12-14 17:31 取的那份上交所还差两只 *ST 的十日偏离榜）。所以：
- 沪市或深市一只都没有的那天是半张榜：不落盘，记进 `pending` 写明哪边还没公布；已经落了的半张榜下次回补重取，还是半张就撤掉。
- 当天 18:30（和复盘数据仓龙虎榜的定稿时刻 `review_archive.ts` 的 DRAGON_HM 同一个）之前取的照样落盘（当晚的模式账本要用），
  记进 `provisional`，下次回补再取一遍核对：变了才重写（面板把那天重算），没变只在 `lhb.settled.json` 记一笔，
  不动原文件 —— 文件时间一变，面板和模式账本就会当成龙虎榜晚到、从那天起重算。

2026-12-25 以前落的文件只存了旧名单分出来的结果，没有席位原文：重取之前只认它「谁上了榜」，席位一律当缺数据。
最近 10 个面板日在当天那趟（`backfill daily`）重取，更早的在夜里 02:00 那趟（`backfill nightly`）从新到旧接着取。
"""
from __future__ import annotations

import json
import time
from datetime import date, datetime, timedelta, timezone
from datetime import time as clock
from pathlib import Path
from typing import Any, Callable, Optional

from backtest.tactics.sources import store

URL = "https://datacenter-web.eastmoney.com/api/data/v1/get"
REPORTS = {"total": ("RPT_DAILYBILLBOARD_DETAILSNEW", "TRADE_ID", "1"),
           "buy": ("RPT_BILLBOARD_DAILYDETAILSBUY", "TRADE_ID,BUY", "1,-1"),
           "sell": ("RPT_BILLBOARD_DAILYDETAILSSELL", "TRADE_ID,SELL", "1,-1")}
SEAT_COLS = ["SECUCODE", "TRADE_ID", "OPERATEDEPT_CODE", "OPERATEDEPT_NAME", "BUY", "SELL", "NET"]
# 只向源站要这几列，落盘的也是它们：combine_dragon 用得到的都在里面
COLS = {"total": ["SECUCODE", "TRADE_ID", "EXPLANATION", "SECURITY_NAME_ABBR", "CHANGE_RATE", "ACCUM_AMOUNT",
                  "BILLBOARD_DEAL_AMT", "BILLBOARD_BUY_AMT", "BILLBOARD_SELL_AMT", "BILLBOARD_NET_AMT"],
        "buy": SEAT_COLS, "sell": SEAT_COLS}
FORMAT = 2             # 落盘格式：2 = 报表原文；没有这一项的是只存分类结果的旧文件
# 复盘的席位分组 → 条件「龙虎榜席位类型」的取值（用户存的战法里就是这些代号，不改名）
KINDS = {"hot": "hot", "quant": "quant", "retail": "retail", "institution": "inst", "northbound": "north", "other": "branch"}
FRESH_DAYS = 1         # 今天和昨天查到空榜：当成还没发布，不落盘
HEADERS = {"User-Agent": "Mozilla/5.0", "Referer": "https://data.eastmoney.com/"}
TZ_SH = timezone(timedelta(hours=8))
SETTLE = clock(18, 30)  # 这个时刻（北京时间）以后取的才算那天出全了
EXCHANGES = ((("6",), "上交所"), (("0", "3"), "深交所"))   # 北交所上榜少，没有不算缺


def seats_version() -> int:
    """席位对照表现在是第几版。"""
    store.use_scripts()
    from sources.dragon_seats import SEATS_VERSION
    return int(SEATS_VERSION)


def combine(parts: dict[str, list[dict]]) -> dict[str, dict]:
    """三张报表 → {代码: {seats: 席位类型, hot: 游资叫法}}，只含 A 股股票。None = 席位明细说不准（见文件头）。"""
    store.use_scripts()
    from sources.review_dragon import combine_dragon
    out: dict[str, dict] = {}
    for row in combine_dragon(parts["total"], parts["buy"], parts["sell"]):
        known = row["seat_state"] == "ok"
        out[row["symbol"]] = {
            "seats": sorted(kind for group, kind in KINDS.items() if row[group]["seats"]) if known else None,
            "hot": sorted({seat["name"] for seat in row["hot"]["seats"]}) if known else None,
        }
    return out


def _report(kind: str, day: str, get: Callable[..., Any]) -> list[dict]:
    name, sort, order = REPORTS[kind]
    rows: list[dict] = []
    for page in range(1, 41):
        payload = get(URL, params={"reportName": name, "columns": ",".join(COLS[kind]), "source": "WEB", "client": "WEB",
                                   "filter": f"(TRADE_DATE='{day}')", "pageSize": 500, "pageNumber": page,
                                   "sortColumns": sort, "sortTypes": order})
        if payload.get("code") == 9201 and page == 1:
            return []
        result = payload.get("result")
        if not payload.get("success") or not isinstance(result, dict) or not isinstance(result.get("data"), list):
            raise RuntimeError(f"东财龙虎榜 {kind} 报表不可用：{str(payload.get('message'))[:80]}")
        rows += result["data"]
        if page >= int(result["pages"]):
            if len(rows) != int(result["count"]):
                raise RuntimeError(f"东财龙虎榜 {kind} 报表条数不完整")
            break
        time.sleep(0.3)
    return rows


def _pack(parts: dict[str, list[dict]]) -> dict[str, list[list]]:
    """落盘的样子：每张报表一组行，只留 `COLS`，按内容排好序 —— 源站给的先后偶尔会变，不能当成内容变了。"""
    return {kind: sorted(([row.get(col) for col in cols] for row in parts[kind]), key=lambda r: json.dumps(r, ensure_ascii=False))
            for kind, cols in COLS.items()}


def _with_rows(data: Optional[dict]) -> bool:
    return data is not None and data.get("format") == FORMAT


def _stocks(data: dict) -> dict[str, dict]:
    if _with_rows(data):
        return combine({kind: [dict(zip(data["cols"][kind], row)) for row in data["rows"][kind]] for kind in REPORTS})
    return {code: {"seats": None, "hot": None} for code in data.get("stocks") or {}}


def board_gaps(stocks: dict[str, dict]) -> list[str]:
    """有人上榜、但沪市或深市一只都没有：那边还没公布（每个交易日两市都有上榜）。"""
    if not stocks:
        return []
    return [f"{name}龙虎榜还没公布" for prefixes, name in EXCHANGES if not any(code.startswith(prefixes) for code in stocks)]


def settles_at(day: str) -> datetime:
    return datetime.combine(date.fromisoformat(day), SETTLE, tzinfo=TZ_SH)


def _settled_file(root: Optional[Path]) -> Path:
    return store.side_dir(root) / "lhb.settled.json"


def _verified(root: Optional[Path]) -> set[str]:
    data = store.read_json(_settled_file(root))
    return set(data.get("days") or []) if isinstance(data, dict) else set()


def final(day: str, root: Optional[Path] = None, verified: Optional[set[str]] = None) -> bool:
    """这一天落盘的那份不用再取：存着席位原文，两市都有，而且是 18:30 以后取的（或那以后核对过没变）。"""
    data = store.read_day("lhb", day, root)
    if data is None or not _with_rows(data) or board_gaps(_stocks(data)):
        return False
    return day in (verified if verified is not None else _verified(root)) or datetime.fromisoformat(data["fetched_at"]) >= settles_at(day)


def _get(url: str, params: dict) -> dict:
    import requests
    resp = requests.get(url, params=params, headers=HEADERS, timeout=20)
    resp.raise_for_status()
    return resp.json()


def backfill(days: list[str], *, root: Optional[Path] = None, pause: float = 0.6, retries: int = 3,
             get: Callable[..., dict] = _get, log: Callable[[str], None] = lambda _m: None,
             sleep: Callable[[float], None] = time.sleep, today: Optional[str] = None,
             now: Callable[[], datetime] = lambda: datetime.now(TZ_SH), seconds: Optional[float] = None) -> dict:
    """按日回补（新的在前）。不用再取的日子跳过（`final`）；某天重试后仍失败就停在那里，下次接着来。

    最近 `FRESH_DAYS` 个自然日内的日子查到空榜、或任何一天查到半张榜（沪市或深市一只都没有）不落盘，
    记进返回的 `pending`（原因在 `pending_reasons`），下次再取。出全之前取的记进 `provisional`，下次再核对一遍。
    seconds：最多取这么久，到点就停在两天之间。返回的 `left` 是该取还没取到的天数。
    """
    fresh_from = (date.fromisoformat(today) if today else date.today()) - timedelta(days=FRESH_DAYS)
    began = time.monotonic()
    with store.locked("lhb", root):
        verified = _verified(root)
        fetched: list[str] = []
        pending: list[str] = []
        reasons: dict[str, str] = {}
        provisional: list[str] = []
        stopped: Optional[dict] = None
        todo = sorted((d for d in days if not final(d, root, verified)), reverse=True)
        left = len(todo)
        for day in todo:
            if seconds is not None and time.monotonic() - began > seconds:
                break
            old = store.read_day("lhb", day, root)
            error = ""
            for attempt in range(retries):
                try:
                    parts = {}
                    for kind in REPORTS:
                        parts[kind] = _report(kind, day, get)
                        sleep(pause)
                    at = now()
                    if not parts["total"] and date.fromisoformat(day) >= fresh_from:
                        pending.append(day)
                        reasons[day] = "还没发布（查到的是空榜）"
                        log(f"{day} 龙虎榜还没发布（查到的是空榜），先不落盘")
                        error = ""
                        break
                    stocks = combine(parts)
                    if not stocks and old and _stocks(old):
                        raise RuntimeError("源站这次给的是空榜，本机原来那份有人上榜，不拿空的盖掉")
                    gaps = board_gaps(stocks)
                    if gaps:
                        pending.append(day)
                        reasons[day] = "、".join(gaps)
                        # 以前落下的半张榜也撤掉：用到龙虎榜的条件这一天按缺数据算，不按半张榜算
                        store.day_file("lhb", day, root).unlink(missing_ok=True)
                        log(f"{day} {reasons[day]}（只有半张榜），先不落盘")
                        error = ""
                        break
                    early = at < settles_at(day)
                    if stocks and not early and not (parts["buy"] and parts["sell"]):
                        raise RuntimeError("有人上榜，席位明细却是空的")
                    rows = _pack(parts)
                    if old and _with_rows(old) and old["cols"] == COLS and old["rows"] == rows:
                        if not early:          # 核对过、没变：记一笔，不动原文件
                            verified.add(day)
                            store.write_json(_settled_file(root), {"days": sorted(verified)})
                    else:
                        store.write_json(store.day_file("lhb", day, root),
                                         {"date": day, "source": "东财数据中心龙虎榜", "fetched_at": at.isoformat(timespec="seconds"),
                                          "format": FORMAT, "cols": COLS, "rows": rows})
                        fetched.append(day)
                    if early:
                        provisional.append(day)
                    error = ""
                    break
                except Exception as exc:  # noqa: BLE001
                    error = f"{type(exc).__name__}: {exc}"[:200]
                    sleep(pause * 4 * (attempt + 1))
            if error:
                stopped = {"date": day, "reason": error}
                log(f"{day} 龙虎榜取数失败，停在这里：{error}")
                break
            left -= 1
            if day in pending:
                continue
            store.progress("lhb", root, current=day, fetched=len(fetched), left=left)
            if len(fetched) % 20 == 0:
                log(f"龙虎榜已取 {len(fetched)} 天，到 {day}")
        return {"fetched": len(fetched), "stopped": stopped, "left": left, "pending": sorted(pending), "pending_reasons": reasons,
                "provisional": sorted(provisional), "days": len(store.list_days("lhb", root))}


def has_rows(day: str, root: Optional[Path] = None) -> bool:
    """这一天的文件存着席位原文（能按现在的对照表分）。"""
    return _with_rows(store.read_day("lhb", day, root))


def load(day: str, root: Optional[Path] = None) -> Optional[dict[str, dict]]:
    """{代码: {seats, hot}}，席位按现在的对照表分。None = 这一天没回补过；{} = 查过，没有股票上榜。"""
    data = store.read_day("lhb", day, root)
    return None if data is None else _stocks(data)
