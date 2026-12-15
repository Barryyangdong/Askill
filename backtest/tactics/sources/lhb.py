"""龙虎榜：东财数据中心三张报表（上榜汇总、买入席位、卖出席位），按交易日落盘 `<side>/lhb/<年>/<日期>.json.gz`。

每只上榜股票：上榜原因、席位类型（inst 机构专用 / north 沪深股通专用 / hot 名录里的游资席位 / branch 其余营业部）、
游资名（营业部全称对上仓库现有名录 `sources.review_dragon._HOT_LABELS` 的标签；名录是公开示例，不是交易所披露的身份）、
龙虎榜净买额（元）。没有人上榜的交易日也落一份空文件，表示「查过，没有」；但最近两天查到空的不落盘——
多半是当天的榜还没发布（交易所收盘后才出，数据中心更晚），落了空文件以后就再也不会去取了。

收盘后深交所先出、北交所其次、上交所最晚，席位明细比上榜汇总还晚（2026-12-09 实测 16:56 上交所才进来、买方席位 17:01 才补齐；
2026-12-14 17:31 取的那份上交所还差两只 *ST 的十日偏离榜）。所以：
- 沪市或深市一只都没有的那天是半张榜：不落盘，记进 `pending` 写明哪边还没公布；已经落了的半张榜下次回补重取，还是半张就撤掉。
- 当天 18:30（和复盘数据仓龙虎榜的定稿时刻 `review_archive.ts` 的 DRAGON_HM 同一个）之前取的照样落盘（当晚的模式账本要用），
  记进 `provisional`，下次回补再取一遍核对：变了才重写（面板把那天重算），没变只在 `lhb.settled.json` 记一笔，
  不动原文件 —— 文件时间一变，面板和模式账本就会当成龙虎榜晚到、从那天起重算。
"""
from __future__ import annotations

import time
from datetime import date, datetime, timedelta, timezone
from datetime import time as clock
from pathlib import Path
from typing import Any, Callable, Optional

from backtest.tactics.limits import board_of
from backtest.tactics.sources import store

URL = "https://datacenter-web.eastmoney.com/api/data/v1/get"
REPORTS = {"total": ("RPT_DAILYBILLBOARD_DETAILSNEW", "TRADE_ID", "1"),
           "buy": ("RPT_BILLBOARD_DAILYDETAILSBUY", "TRADE_ID,BUY", "1,-1"),
           "sell": ("RPT_BILLBOARD_DAILYDETAILSSELL", "TRADE_ID,SELL", "1,-1")}
SEAT_TYPES = {"inst": "机构专用", "north": "沪深股通专用", "hot": "游资席位（名录内）", "branch": "其他营业部"}
FRESH_DAYS = 1         # 今天和昨天查到空榜：当成还没发布，不落盘
HEADERS = {"User-Agent": "Mozilla/5.0", "Referer": "https://data.eastmoney.com/"}
TZ_SH = timezone(timedelta(hours=8))
SETTLE = clock(18, 30)  # 这个时刻（北京时间）以后取的才算那天出全了
EXCHANGES = ((("6",), "上交所"), (("0", "3"), "深交所"))   # 北交所上榜少，没有不算缺


def hot_labels() -> dict[str, str]:
    try:
        store.use_scripts()
        from sources.review_dragon import _HOT_LABELS   # 仓库现有的席位 → 游资标签
        return dict(_HOT_LABELS)
    except Exception:  # noqa: BLE001 - 名录读不到时只是没有游资名
        return {}


def seat_type(name: str, labels: dict[str, str]) -> str:
    if "机构专用" in name:
        return "inst"
    if "股通专用" in name:
        return "north"
    return "hot" if name in labels else "branch"


def _report(kind: str, day: str, get: Callable[..., Any]) -> list[dict]:
    name, sort, order = REPORTS[kind]
    rows: list[dict] = []
    for page in range(1, 41):
        payload = get(URL, params={"reportName": name, "columns": "ALL", "source": "WEB", "client": "WEB",
                                   "filter": f"(TRADE_DATE='{day}')", "pageSize": 500, "pageNumber": page,
                                   "sortColumns": sort, "sortTypes": order})
        if payload.get("code") == 9201 and page == 1:
            return []
        result = payload.get("result")
        if not payload.get("success") or not isinstance(result, dict) or not isinstance(result.get("data"), list):
            raise RuntimeError(f"东财龙虎榜 {kind} 报表不可用：{str(payload.get('message'))[:80]}")
        rows += result["data"]
        if page >= int(result.get("pages") or 1):
            break
        time.sleep(0.3)
    return rows


def build_day(total: list[dict], buys: list[dict], sells: list[dict], labels: dict[str, str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for row in total:
        code = str(row.get("SECURITY_CODE") or "")
        if board_of(code) is None:
            continue
        item = out.setdefault(code, {"reasons": [], "seats": [], "hot": [], "net": 0.0})
        reason = str(row.get("EXPLANATION") or "").strip()
        if reason and reason not in item["reasons"]:
            item["reasons"].append(reason)
            item["net"] = round(item["net"] + float(row.get("BILLBOARD_NET_AMT") or 0.0), 2)
    for row in buys + sells:
        hit = out.get(str(row.get("SECURITY_CODE") or ""))
        dept = str(row.get("OPERATEDEPT_NAME") or "").strip()
        if hit is None or not dept:
            continue
        kind = seat_type(dept, labels)
        if kind not in hit["seats"]:
            hit["seats"].append(kind)
        if kind == "hot" and labels[dept] not in hit["hot"]:
            hit["hot"].append(labels[dept])
    for item in out.values():
        item["seats"].sort()
        item["hot"].sort()
    return out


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
    """这一天落盘的那份是不是出全以后的：两市都有，而且是 18:30 以后取的（或那以后核对过没变）。
    老文件没记取数时刻，按文件时间算。"""
    path = store.day_file("lhb", day, root)
    data = store.read_day("lhb", day, root)
    if data is None or board_gaps(data.get("stocks") or {}):
        return False
    if day in (verified if verified is not None else _verified(root)):
        return True
    try:
        at = datetime.fromisoformat(data["fetched_at"]) if data.get("fetched_at") else datetime.fromtimestamp(path.stat().st_mtime, TZ_SH)
    except (OSError, TypeError, ValueError):
        return False
    return at >= settles_at(day)


def _get(url: str, params: dict) -> dict:
    import requests
    resp = requests.get(url, params=params, headers=HEADERS, timeout=20)
    resp.raise_for_status()
    return resp.json()


def backfill(days: list[str], *, root: Optional[Path] = None, pause: float = 0.6, retries: int = 3,
             get: Callable[..., dict] = _get, log: Callable[[str], None] = lambda _m: None,
             sleep: Callable[[float], None] = time.sleep, today: Optional[str] = None,
             now: Callable[[], datetime] = lambda: datetime.now(TZ_SH)) -> dict:
    """按日回补（新的在前）。出全了的日子跳过（`final`）；某天重试后仍失败就停在那里，下次接着来。

    最近 `FRESH_DAYS` 个自然日内的日子查到空榜、或任何一天查到半张榜（沪市或深市一只都没有）不落盘，
    记进返回的 `pending`（原因在 `pending_reasons`），下次再取。出全之前取的记进 `provisional`，下次再核对一遍。
    """
    fresh_from = (date.fromisoformat(today) if today else date.today()) - timedelta(days=FRESH_DAYS)
    with store.locked("lhb", root):
        verified = _verified(root)
        labels = hot_labels()
        fetched: list[str] = []
        pending: list[str] = []
        reasons: dict[str, str] = {}
        provisional: list[str] = []
        stopped: Optional[dict] = None
        for day in sorted((d for d in days if not final(d, root, verified)), reverse=True):
            error = ""
            for attempt in range(retries):
                try:
                    parts = []
                    for kind in ("total", "buy", "sell"):
                        parts.append(_report(kind, day, get))
                        sleep(pause)
                    at = now()
                    if not parts[0] and date.fromisoformat(day) >= fresh_from:
                        pending.append(day)
                        reasons[day] = "还没发布（查到的是空榜）"
                        log(f"{day} 龙虎榜还没发布（查到的是空榜），先不落盘")
                        error = ""
                        break
                    stocks = build_day(parts[0], parts[1], parts[2], labels)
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
                    old = store.read_day("lhb", day, root)
                    if old is not None and (old.get("stocks") or {}) == stocks:
                        if not early:          # 核对过、没变：记一笔，不动原文件
                            verified.add(day)
                            store.write_json(_settled_file(root), {"days": sorted(verified)})
                    else:
                        store.write_json(store.day_file("lhb", day, root),
                                         {"date": day, "source": "东财数据中心龙虎榜", "fetched_at": at.isoformat(timespec="seconds"), "stocks": stocks})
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
            if day in pending:
                continue
            store.progress("lhb", root, current=day, fetched=len(fetched))
            if len(fetched) % 20 == 0:
                log(f"龙虎榜已取 {len(fetched)} 天，到 {day}")
        return {"fetched": len(fetched), "stopped": stopped, "pending": sorted(pending), "pending_reasons": reasons,
                "provisional": sorted(provisional), "days": len(store.list_days("lhb", root))}


def load(day: str, root: Optional[Path] = None) -> Optional[dict[str, dict]]:
    """None = 这一天没回补过；{} = 查过，没有股票上榜。"""
    data = store.read_day("lhb", day, root)
    return None if data is None else (data.get("stocks") or {})
