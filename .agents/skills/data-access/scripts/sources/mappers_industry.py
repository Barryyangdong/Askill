"""产业温度计(第 13 层)mapper:产业链级证据。symbol / market 按温度计对象填(台股代码 + TW),不是研究标的本身。
每条数字证据的 note 都带读法护栏——报告引用时必须连护栏一起写(risk ⑤ 规则 + 硬测试第 8 组)。"""
from __future__ import annotations

import calendar
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import today_str  # noqa: E402
from sources.mappers import ev, out  # noqa: E402

TW_GUARD = "读法:环比连增=实体爬坡;台光环比转负=第一警讯;台光同时供英伟达链与 AWS Trainium,必须与金像电差分后才能归因"


def _month_range(period: str) -> str:
    y, m = int(period[:4]), int(period[5:7])
    return f"{period}-01..{period}-{calendar.monthrange(y, m)[1]:02d}"


def tw_monthly_revenue_map(result: dict, ctx: dict) -> dict:
    result = result or {}
    day = result.get("checked_at") or today_str()
    evs = []
    stale, errs, missing_metrics = [], list(result.get("errors") or []), []
    for c in result.get("companies") or []:
        cctx = {**ctx, "symbol": c["ticker"], "market": "TW"}
        per = _month_range(c["latest_period"])
        base = f"name={c['name']};period={c['latest_period']};lag_months={c['lag_months']};stale={c['stale']};mom_seq_pct={c.get('mom_seq_pct')};{TW_GUARD}"
        evs.append(ev(cctx, "tw_monthly_revenue", c["revenue_e8twd"], "亿新台币", per, currency="TWD", as_of=day, record_key=c["ticker"], raw_ref=c.get("raw_ref"), note=base))
        if c.get("mom_pct") is not None:
            evs.append(ev(cctx, "tw_monthly_revenue_mom_pct", c["mom_pct"], "%", per, currency="n/a", as_of=day, record_key=c["ticker"], raw_ref=c.get("raw_ref"), note=f"name={c['name']};环比上月;{TW_GUARD}"))
        if c.get("yoy_pct") is not None:
            evs.append(ev(cctx, "tw_monthly_revenue_yoy_pct", c["yoy_pct"], "%", per, currency="n/a", as_of=day, record_key=c["ticker"], raw_ref=c.get("raw_ref"), note=f"name={c['name']};同比去年同月;{TW_GUARD}"))
        if c.get("cum_yoy_pct") is not None:
            evs.append(ev(cctx, "tw_monthly_revenue_cum_yoy_pct", c["cum_yoy_pct"], "%", per, currency="n/a", as_of=day, record_key=c["ticker"], raw_ref=c.get("raw_ref"), note=f"name={c['name']};年初至今累计同比;{TW_GUARD}"))
        if c.get("stale"):
            stale.append(c["ticker"])
        for miss in c.get("missing") or []:
            missing_metrics.append(f"{c['ticker']}:{miss}")
    d = result.get("differential")
    if d and not d.get("reading"):
        missing_metrics.append(f"台光/金像电差分:最新月份不同({d.get('period_2383')} / {d.get('period_2368')}),不比")
    elif d:
        # 差分证据绑定台光(2383)那次响应,note 里带金像电(2368)的 raw_ref(两份输入都可追溯;不继承 capture 的最后一个响应)
        dctx = {**ctx, "symbol": "2383", "market": "TW"}
        evs.append(ev(dctx, "tw_chain_differential", d["reading"], "text", _month_range(d.get("period_2383") or day[:7]), currency="n/a", as_of=day, record_key="2383x2368", raw_ref=d.get("raw_ref_2383"),
                      note=f"ccl_2383_mom_pct={d['ccl_2383_mom_pct']};pcb_2368_mom_pct={d['pcb_2368_mom_pct']};period_2368={d.get('period_2368')};raw_ref_2368={d.get('raw_ref_2368')};{TW_GUARD}"))
    n_ok = len(result.get("companies") or [])
    n_all = n_ok + len(errs)
    status, degraded = "ok", None
    if errs:
        status, degraded = "partial", f"{len(errs)}/{n_all} 家取数失败:" + "; ".join(e["error"] for e in errs)[:200]
    elif stale:
        status, degraded = "partial", f"资料期已过期(> 2 个月):{','.join(stale)}"
    elif missing_metrics:
        status, degraded = "partial", "缺基数:" + "; ".join(missing_metrics)[:200]
    return out(evs, extra={"source": result.get("source"), "checked_tz": result.get("checked_tz"), "companies": n_ok, "errors": errs, "stale": stale, "missing_metrics": missing_metrics, "differential": d, "guard": TW_GUARD},
               missing=missing_metrics, status=status, degraded=degraded)


