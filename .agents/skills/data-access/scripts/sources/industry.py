"""产业温度计(注册表第 13 层):不是关于某家公司,是关于它所在产业链上下游的硬数据。

按公司的行业 / 概念归属挂载(编排器在 risk 阶段前按 datasources/industry_tags.json 判定),risk 阶段当"产业温度计"
写进报告,与公司自己的事实 / 估值对照 = 印证或反证。零鉴权、纯标准库 + requests;每个数字带来源与读法护栏。

实现移植自 产业挖掘-Scan-claude_V2/tools/tw_monthly_sweep.py(2026-08-23),含它们踩过的坑:
  - FinMind 402(配额 / 限流)时**部分失败必须出声**(V2 曾静默从 12 家变 4 家);资料期过期(> 2 个月)不能当"当前";

GPU 租金温度计(500.farm 逐日中位 + Kalshi KXB200MS 远期)2026-12-17 撤掉:500.farm 的统计代理对匿名请求一律 403,
Kalshi 的 GPU 算力合约 12-07 全部结算、没有开着的,找不到合法、免费、同口径的来源(见 docs/data-routing.md)。
"""
from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Optional
from zoneinfo import ZoneInfo

from sources._http import http_get

FINMIND = "https://api.finmindtrade.com/api/v4/data"
TW_DEFAULT = "2383,6274,2368,3081"
TW_NAMES = {"2383": "台光电子·CCL(M8/M9;英伟达链 + AWS Trainium 独供)", "6274": "台燿·CCL(交换机料)",
            "2368": "金像电·PCB(ASIC / Trainium 侧)", "3081": "联亚光电·InP 外延(光芯片上游)"}


class IndustryError(RuntimeError):
    pass


def _prev(y: int, m: int) -> tuple[int, int]:
    return (y - 1, 12) if m == 1 else (y, m - 1)


def _months_between(a: tuple[int, int], b: tuple[int, int]) -> int:
    return (b[0] - a[0]) * 12 + (b[1] - a[1])


TAIPEI = ZoneInfo("Asia/Taipei")


def _now_taipei(now: Optional[datetime]) -> datetime:
    """月营收按台湾时间判"当前月";传入的 now(UTC / aware)换算到台北。"""
    n = now or datetime.now(timezone.utc)
    return (n if n.tzinfo else n.replace(tzinfo=timezone.utc)).astimezone(TAIPEI)


def _finmind_months(ticker: str, start_date: str, now_tw: datetime) -> tuple[dict, Optional[str]]:
    r = http_get(FINMIND, params={"dataset": "TaiwanStockMonthRevenue", "data_id": ticker, "start_date": start_date}, timeout=25, ext="json")
    raw = getattr(r, "_vra_raw_ref", None)
    if r.status_code == 402:
        raise IndustryError(f"FinMind HTTP 402(配额 / 限流):{r.text[:120]}")
    if r.status_code >= 400:
        raise IndustryError(f"FinMind HTTP {r.status_code}:{r.text[:120]}")
    payload = r.json()
    rows = payload.get("data")
    if not isinstance(rows, list):
        raise IndustryError(f"FinMind data 结构异常:{str(payload)[:120]}")
    months: dict[tuple[int, int], float] = {}
    for row in rows:
        try:
            y, m, v = int(row["revenue_year"]), int(row["revenue_month"]), float(row["revenue"])
        except (KeyError, TypeError, ValueError) as e:
            raise IndustryError(f"FinMind 行结构异常:{row!r}"[:160]) from e
        if not (2000 <= y <= 2100 and 1 <= m <= 12) or not math.isfinite(v) or v <= 0:
            raise IndustryError(f"月营收数值 / 期间无效:{row!r}"[:160])
        if (y, m) > (now_tw.year, now_tw.month):
            raise IndustryError(f"FinMind 返回未来月份 {y}-{m:02d}(契约 / 时钟异常)")
        if (y, m) in months and months[(y, m)] != v:
            raise IndustryError(f"FinMind 同一月份 {y}-{m:02d} 出现两个不同值:{months[(y, m)]} vs {v}")
        months[(y, m)] = v  # 完全相同的重复行去重
    return months, raw


def _build_company(ticker: str, months: dict, now: datetime) -> dict:
    """now 已是台北时间。缺前月 / 去年同月 / 累计基数不抛,但写进 missing(mapper 据此标 partial)。"""
    if not months:
        raise IndustryError("无月营收数据")
    y, m = max(months)
    current = months[(y, m)]
    previous = months.get(_prev(y, m))
    prior_year = months.get((y - 1, m))
    missing = []
    if previous is None:
        missing.append("前月(环比基数)")
    if prior_year is None:
        missing.append("去年同月(同比基数)")
    seq = []
    cur = (y, m)
    periods = []
    for _ in range(4):
        periods.append(cur)
        cur = _prev(*cur)
    for p in reversed(periods):
        v, b = months.get(p), months.get(_prev(*p))
        if v and b:
            seq.append(round((v / b - 1) * 100, 1))
    cum_ok = all((y, i) in months and (y - 1, i) in months for i in range(1, m + 1))
    if not cum_ok:
        missing.append("年初至今累计基数(缺月)")
    cum = sum(months[(y, i)] for i in range(1, m + 1)) if cum_ok else None
    cum_prior = sum(months[(y - 1, i)] for i in range(1, m + 1)) if cum_ok else None
    lag = _months_between((y, m), (now.year, now.month))
    return {"ticker": ticker, "name": TW_NAMES.get(ticker, ticker), "latest_period": f"{y}-{m:02d}", "lag_months": lag, "missing": missing,
            "stale": lag > 2, "revenue_twd": current, "revenue_e8twd": round(current / 1e8, 2),
            "mom_pct": round((current / previous - 1) * 100, 1) if previous else None,
            "yoy_pct": round((current / prior_year - 1) * 100, 1) if prior_year else None,
            "cum_yoy_pct": round((cum / cum_prior - 1) * 100, 1) if cum is not None and cum_prior else None,
            "mom_seq_pct": seq, "months_available": len(months)}


def _differential(companies: list) -> Optional[dict]:
    """R6.6 读法:台光(2383)同时供英伟达链与 AWS Trainium,不能单独归因 → 与金像电(2368,ASIC / Trainium 侧 PCB)差分。"""
    by = {c["ticker"]: c for c in companies}
    a, b = by.get("2383"), by.get("2368")
    if not a or not b or a.get("mom_pct") is None or b.get("mom_pct") is None:
        return None
    if a.get("latest_period") != b.get("latest_period"):
        # 🔴 两家最新月份不同(一家已公布九月、一家还停在八月):环比不是同一个月,不能放在一起归因(第四轮审计 B6)
        return {"reading": None, "period_2383": a.get("latest_period"), "period_2368": b.get("latest_period")}
    ccl, pcb = a["mom_pct"], b["mom_pct"]
    if ccl > 0 and pcb > 0:
        reading = "台光与金像电环比同增:更可能是 Trainium / ASIC 链在拉,不能单独归因英伟达链"
    elif ccl > 0 and pcb <= 0:
        reading = "台光环比增而金像电平 / 负:更像英伟达链在拉"
    elif ccl <= 0 and pcb <= 0:
        reading = "台光与金像电环比同弱:真降温信号(第一警讯)"
    else:
        reading = "台光环比转负而金像电增:ASIC 侧独强,英伟达链排产需警惕"
    return {"ccl_2383_mom_pct": ccl, "pcb_2368_mom_pct": pcb, "reading": reading, "raw_ref_2383": a.get("raw_ref"), "raw_ref_2368": b.get("raw_ref"),
            "period_2383": a.get("latest_period"), "period_2368": b.get("latest_period")}


def tw_monthly_revenue(tickers: str = TW_DEFAULT, years: int = 2, now: Optional[datetime] = None) -> dict:
    """台股法定月营收(每月 10 日前披露,滞后 ~10 天):英伟达链排产最快的硬数据。返回 {companies, errors, differential, checked_at}。
    全部失败 → 抛(信封 failed);部分失败 / 资料期过期 → 由 mapper 标 partial 出声。"""
    now_tw = _now_taipei(now)
    start = f"{now_tw.year - int(years)}-01-01"
    companies: list[dict] = []
    errors: list[dict] = []
    for t in [x.strip() for x in str(tickers).split(",") if x.strip()]:
        try:
            months, raw = _finmind_months(t, start, now_tw)
            c = _build_company(t, months, now_tw)
            c["raw_ref"] = raw
            companies.append(c)
        except Exception as e:  # noqa: BLE001 — 每家单独记错,最后再判全灭
            errors.append({"ticker": t, "error": f"{type(e).__name__}: {str(e)[:160]}"})
    if not companies:
        raise IndustryError("台系月营收全部失败:" + "; ".join(e["error"] for e in errors)[:300])
    return {"companies": companies, "errors": errors, "differential": _differential(companies),
            "checked_at": now_tw.strftime("%Y-%m-%d"), "checked_tz": "Asia/Taipei", "source": "FinMind TaiwanStockMonthRevenue(零鉴权)"}
