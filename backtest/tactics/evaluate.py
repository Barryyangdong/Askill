"""内置战法与内置模式的逐年评估（给「内置模式怎么挑」用）。只读面板，不联网、不经模型。

    python scripts/build_mode_catalog.py --data-root <数据根> --eval docs/handoff/worklog/modes-redo-catalog.md

- 战法：只用日线可算的内置战法（不含盘中买点、不含跌破分时均价卖点），单战法回测（引擎的逐日净值：每天新开仓预算
  = min(昨收现金, 昨收净值 ÷ 默认持有天数)）。佣金万一、滑点 0.1%、严格执行。
- 模式：mode_presets.json 里的内置模式，组合回测（20 万本金，设置同 mode_presets.json）。要分钟线的模式只在面板
  每天都有分钟线时才算。
- 全区间 = 面板已算好的全部交易日；开头那一年不足 60 个交易日的并进下一年（catalog.year_groups）。

门槛（SPEC §6.4）：全区间跑赢同期上证；年度为正的至少占八成（5 年里 4 年）；最大回撤不超过 20%；出手日不少于 60 天；
最好的 5 天贡献不到全部收益的一半；成交额上限 2% 后仍成立（只对模式有意义，单战法回测不设成交额上限）。
"""
from __future__ import annotations

import json
import math
from datetime import date, datetime
from pathlib import Path
from typing import Any, Optional

from backtest.tactics import catalog, cli, columnar, panel, portfolio, report
from backtest.tactics.mode_probe import DEFINITIONS, resolve

SETTINGS = {"execution": "strict", "ex_right": "adjust", "commission_bps": 1, "slippage_pct": 0.1, "oos_ratio": 0.3}


def _year_rows(dates: list[str], curve: list[float], trades: list[dict], bench: dict) -> list[dict]:
    """trades：{buy, ret（小数，None = 没卖）}，buy 是 dates 下标。"""
    rows = []
    for label, lo, hi in catalog.year_groups(dates):
        base = curve[lo - 1] if lo > 0 else 1.0
        peak, dd = base, 0.0
        for eq in curve[lo:hi + 1]:
            peak = max(peak, eq)
            dd = max(dd, (peak - eq) / peak * 100)
        sub = [t for t in trades if lo <= t["buy"] <= hi]
        done = [t["ret"] for t in sub if t["ret"] is not None]
        part = [1.0 if lo == 0 else curve[lo - 1], *curve[lo:hi + 1]]
        rows.append({"year": label, "first": dates[lo], "last": dates[hi], "total_pct": (curve[hi] / base - 1) * 100,
                     "max_dd_pct": dd, "days": len({t["buy"] for t in sub}),
                     "win_rate": sum(1 for v in done if v > 0) / len(done) * 100 if done else None,
                     "best5": catalog.best_days_share([x / part[0] for x in part[1:]]),
                     "bench": catalog._bench_pct(bench, lo, hi)})
    return rows


def _row(kind: str, key: str, name: str, dates: list[str], curve: list[float], trades: list[dict], bench: dict,
         *, capped: Optional[float] = None, note: str = "") -> dict:
    total, dd = catalog.curve_stats(curve)
    done = [t["ret"] for t in trades if t["ret"] is not None]
    full = {"year": "全区间", "first": dates[0], "last": dates[-1], "total_pct": total, "max_dd_pct": dd,
            "days": len({t["buy"] for t in trades}),
            "win_rate": sum(1 for v in done if v > 0) / len(done) * 100 if done else None,
            "best5": catalog.best_days_share(curve), "bench": catalog._bench_pct(bench, 0, len(dates) - 1)}
    years = _year_rows(dates, curve, trades, bench)
    return {"kind": kind, "key": key, "name": name, "full": full, "years": years, "capped_total_pct": capped, "note": note,
            "verdict": verdict(full, years, kind, capped)}


def verdict(full: dict, years: list[dict], kind: str, capped: Optional[float]) -> dict:
    need = math.ceil(len(years) * catalog.GATE_YEARS_SHARE)
    positive = sum(1 for y in years if y["total_pct"] > 0)
    checks = {
        "beat": full["bench"] is not None and full["total_pct"] > full["bench"],
        "years": positive >= need,
        "dd": full["max_dd_pct"] <= catalog.GATE_MAX_DD,
        "days": full["days"] >= catalog.GATE_MIN_DAYS,
        "best5": full["best5"] is not None and full["best5"] < catalog.GATE_BEST5,
        "cap": None if kind == "tactic" else (capped is not None and full["bench"] is not None and capped > full["bench"]),
    }
    why = []
    if not checks["beat"]:
        why.append(f"没跑赢上证（{full['total_pct']:+.1f}% 对 {full['bench']:+.1f}%）")
    if not checks["years"]:
        why.append(f"年度为正只有 {positive}/{len(years)}（要 {need}）")
    if not checks["dd"]:
        why.append(f"最大回撤 {full['max_dd_pct']:.1f}%")
    if not checks["days"]:
        why.append(f"出手只有 {full['days']} 天")
    if not checks["best5"]:
        why.append("整段没赚钱" if full["best5"] is None else f"最好 5 天占 {full['best5']:.0f}%")
    if checks["cap"] is False:
        why.append("设 2% 成交额上限后没跑赢上证")
    return {"checks": checks, "pass": not why, "why": why, "positive_years": positive, "need_years": need}


def run(root: Optional[Path] = None, today: Optional[date] = None) -> dict:
    today = today or datetime.now(catalog.BEIJING).date()
    status, days, _ = report.usable_days(root)
    prep = report.prepare({"start": days[0], "end": days[-1]}, root, today)
    dates = prep.in_range
    store = columnar.ready(prep.days, root)
    _regime, bench, _notes = catalog.market_series(store, dates)
    pos = {d: i for i, d in enumerate(dates)}
    rows = []
    for item in cli.presets()["presets"]:
        t = item["tactic"]
        if t.get("buy_groups") or any(x["type"] == "below_vwap" for x in t.get("exits", [])):
            continue
        res = report.run_backtest({**SETTINGS, "tactic": t, "range": {"start": dates[0], "end": dates[-1]}}, root=root, today=today)
        nav = res["nav"]
        if not nav["available"] or [p["date"] for p in nav["points"]] != dates:
            raise ValueError(f"{item['id']} 的净值不完整：{nav.get('reason')}")
        curve = [p["nav"] for p in nav["points"]]
        trades = [{"buy": pos[x["buy_date"]], "ret": None if x.get("sell_date") is None else x["return_pct"] / 100}
                  for x in nav["trades"] if x["buy_date"] in pos]
        flags = "已归档" if item.get("archived") else "历史筛选" if item.get("experimental") else ""
        rows.append(_row("tactic", item["id"], t["name"], dates, curve, trades, bench, note=flags))
    defs = json.loads(DEFINITIONS.read_text(encoding="utf-8"))
    minute_days = set((status.get("coverage") or {}).get("minute", []))
    for item in defs["presets"]:
        mode = resolve(item["spec"])
        needs_minute = item["id"] == "wujiang_halfway"
        if needs_minute and not minute_days.issuperset(dates):
            continue
        runs = {}
        for cap in (item["spec"].get("max_turnover_pct"), None):
            req = {**defs["settings"], "range": {"start": dates[0], "end": dates[-1]}, "execution": "strict",
                   "mode": {**mode, "max_turnover_pct": cap}}
            runs[cap] = portfolio.run_mode(req, root=root, today=today)
        res = runs[item["spec"].get("max_turnover_pct")]
        initial = res["capital"]["initial"]
        curve = [c["equity"] / initial for c in res["curve"]]
        trades = [{"buy": pos[s["buy_date"]], "ret": None if s.get("holding") else s["return_pct"] / 100}
                  for s in res["samples"] if s.get("buy_date")]
        uncapped = runs[None]["capital"]["total_return_pct"]
        note = (f"成交额上限 {item['spec'].get('max_turnover_pct')}%；不设上限时累计 {uncapped:+.2f}%"
                + ("；要分钟线，长面板（2022 起）算不了" if needs_minute else ""))
        rows.append(_row("mode", item["id"], item["spec"]["name"], dates, curve, trades, bench,
                         capped=res["capital"]["total_return_pct"], note=note))
    return {"panel": {"first": dates[0], "last": dates[-1], "days": len(dates), "snapshot_id": status.get("snapshot")},
            "settings": SETTINGS, "rows": rows}


def _p(v: Optional[float], digits: int = 1, sign: bool = True) -> str:
    if v is None:
        return "—"
    return f"{v:+.{digits}f}%" if sign else f"{v:.{digits}f}%"


def markdown(data: dict) -> str:
    p = data["panel"]
    lines = [
        "# 模式重做 · 内置战法与模式的逐年评估",
        "",
        f"面板 {p['first']} 至 {p['last']}，{p['days']} 个交易日，快照 `{(p['snapshot_id'] or '')[:12]}`。"
        "由 `scripts/build_mode_catalog.py --eval` 生成，数字照实，没有挑区间、没有调参数。",
        "",
        "- 战法：单战法回测（引擎逐日净值，每天新开仓预算 = min(昨收现金, 昨收净值 ÷ 默认持有天数)），佣金万一、滑点 0.1%、严格执行。",
        "- 模式：组合回测，20 万本金，设置同 `backtest/tactics/mode_presets.json`（成交额上限 2%）。",
        "- 「赚钱笔数」= 卖出收益 > 0 的笔数 ÷ 已卖出笔数；「最好 5 天」= 最好的 5 个交易日赚的钱 ÷ 整段盈利（整段没赚钱写 —）；"
        "出手日 = 有买入的交易日数。开头不足 60 个交易日的年份并进下一年。",
        "- 门槛（SPEC §6.4）：①全区间跑赢上证 ②年度为正至少八成 ③最大回撤 ≤ 20% ④出手日 ≥ 60 ⑤最好 5 天 < 50% ⑥成交额上限 2% 后仍跑赢上证（只对模式）。",
        "",
        "## 过关情况",
        "",
        "| 类型 | id | 名字 | 全区间累计 | 上证 | 最大回撤 | 出手日 | 最好 5 天 | 结论 |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for r in data["rows"]:
        f, v = r["full"], r["verdict"]
        lines.append(f"| {'模式' if r['kind'] == 'mode' else '战法'} | `{r['key']}` | {r['name']}{('（' + r['note'] + '）') if r['note'] else ''} | "
                     f"{_p(f['total_pct'])} | {_p(f['bench'])} | {_p(f['max_dd_pct'], sign=False)} | {f['days']} | "
                     f"{_p(f['best5'], 0, sign=False)} | {'过关' if v['pass'] else '；'.join(v['why'])} |")
    lines += ["", "## 逐年", "",
              "| id | 年份 | 区间 | 累计 | 最大回撤 | 出手日 | 赚钱笔数 | 最好 5 天 | 同期上证 |",
              "|---|---|---|---|---|---|---|---|---|"]
    for r in data["rows"]:
        for y in [r["full"], *r["years"]]:
            lines.append(f"| `{r['key']}` | {y['year']} | {y['first']} 至 {y['last']} | {_p(y['total_pct'])} | "
                         f"{_p(y['max_dd_pct'], sign=False)} | {y['days']} | {_p(y['win_rate'], 1, sign=False)} | "
                         f"{_p(y['best5'], 0, sign=False)} | {_p(y['bench'])} |")
    passed = [r["key"] for r in data["rows"] if r["verdict"]["pass"]]
    lines += ["", f"过关：{('、'.join(f'`{k}`' for k in passed)) if passed else '没有一个过关'}。", ""]
    return "\n".join(lines)


def filter_markdown(cat: dict) -> str:
    """「再挑一挑」各组合按原规则卖法逐笔统计（不带仓位、不复利，每笔扣 catalog.COST_PCT 成本），只列平均每笔为正的。"""
    import itertools

    groups = cat["filters"]
    lines = ["## 再挑一挑：各组合逐笔统计", "",
             "每个打法按原规则（每天前 top 只、原卖法），先按筛选过滤再取前 top 只，逐笔等额、不复利、每笔扣 "
             f"{cat['cost_pct']}% 成本。组合共 {math.prod(len(g['options']) for g in groups)} 种（含全部不限）。"
             "下表只列平均每笔为正的组合；笔数少于 100 的标「样本少」。"
             "注意：从几十种组合里挑出为正的，本身就带挑选偏差，不能当成「这样筛就能赚钱」。", "",
             "| 打法 | 盘子大小 | 位置 | 换手 | 笔数 | 出手日 | 平均每笔 | 赚钱笔数 | 备注 |", "|---|---|---|---|---|---|---|---|---|"]
    for arch in cat["archetypes"]:
        base = catalog.combo_stats(arch["picks"], arch["top"], [0, 0, 0])
        lines.append(f"| {arch['label']} | 不限 | 不限 | 不限 | {base['trades']} | {base['days']} | {_p(base['avg_pct'], 2)} | "
                     f"{_p(base['win_rate'], 1, sign=False)} | 原规则 |")
        found = 0
        for combo in itertools.product(*[range(len(g["options"])) for g in groups]):
            if not any(combo):
                continue
            st = catalog.combo_stats(arch["picks"], arch["top"], combo)
            if st["avg_pct"] is None or st["avg_pct"] <= 0:
                continue
            found += 1
            labels = [g["options"][i]["label"] for g, i in zip(groups, combo)]
            lines.append(f"| {arch['label']} | {' | '.join(labels)} | {st['trades']} | {st['days']} | {_p(st['avg_pct'], 2)} | "
                         f"{_p(st['win_rate'], 1, sign=False)} | {'样本少' if st['trades'] < 100 else ''} |")
        if not found:
            lines.append(f"| {arch['label']} | — | — | — | — | — | — | — | 没有一种组合平均每笔为正 |")
    return "\n".join(lines) + "\n"
