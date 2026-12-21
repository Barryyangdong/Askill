#!/usr/bin/env python3
"""招牌模式候选的组合回测（只读面板，不联网、不经模型，不改 mode_presets.json）。

    VRA_DATA_ROOT=<数据根> .venv/bin/python scripts/eval_showcase_candidates.py \
        --out docs/handoff/worklog/modes-redo-showcase-candidates.md [--json <路径>]

候选只组合内置预设战法、原样引用，不改战法内部的条件和数值；口径同 backtest/tactics/evaluate.py 里的模式：
20 万本金、佣金万一、滑点 0.1%、严格执行、成交额上限 2%（另跑一遍不设上限，给第 ⑥ 条门槛用）。
区间 = 面板已算好的全部交易日，不挑区间。

各腿写法（不另调）：
- 一条腿的模式照「冰点首板模式」：战法 pick_cap auto、每只 3 成、最多持有 3 只、每只票最多 3 成、模式每天 3 只候选。
- 多条腿的模式照「情绪轮动模式」：每只 2 成、最多持有 5 只、每只票最多 2 成、模式每天 5 只候选；
  除冰点换手首板（原模式里是 auto）外，每条腿每天最多 2 只（原模式里普跌、分歧两条腿就是 2）。
- 腿的先后 = 下面列出的顺序（take_order by_order）；启用条件都是 always（判市场的条件在战法自己的 timing 里）。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

NAMES = {
    "ice_turnover_first": "冰点换手首板",
    "breadth_decline_narrow": "普跌日小振幅",
    "breadth_divergence_narrow": "分歧日缩量窄幅",
    "breadth_strong_close_broken": "普涨炸板收强",
    "split_high_open_broken": "分歧日高开炸板",
    "wujiang_dip": "恐慌低吸",
    "decline_narrow_resilient": "普跌日窄幅抗跌",
    "split_low_turnover": "分歧日低换手",
}

# (key, 名字, 腿, 说明)。腿是预设战法 id；冰点换手首板沿用原模式的 auto。
CANDIDATES: list[tuple[str, str, list[str], str]] = [
    # 评估时的两个现有模式（冰点首板 v2、情绪轮动 v2），按当时的写法原样写在这里，不读 mode_presets.json（那里已换阵容）
    ("ice_relay", "冰点首板模式（现有）", ["ice_turnover_first"], "现有招牌，对照"),
    ("rotation", "情绪轮动模式（现有）", ["ice_turnover_first", "breadth_decline_narrow", "breadth_divergence_narrow"], "现有招牌，对照"),
    ("C1", "普涨炸板收强（单腿）", ["breadth_strong_close_broken"], "协调要求"),
    ("C1r", "普涨炸板收强（单腿，按情绪轮动的写法）", ["breadth_strong_close_broken"],
     "C1 的另一种读法：单腿也用每只 2 成、最多 5 只、战法自己的每天 5 只；不是新组合"),
    ("C2", "情绪轮动去掉冰点首板", ["breadth_decline_narrow", "breadth_divergence_narrow"], "协调要求"),
    ("C3", "普涨炸板收强 + 分歧缩量窄幅 + 普跌小振幅",
     ["breadth_strong_close_broken", "breadth_divergence_narrow", "breadth_decline_narrow"], "协调要求"),
    ("C4a", "C3 的分歧腿换成分歧日高开炸板",
     ["breadth_strong_close_broken", "split_high_open_broken", "breadth_decline_narrow"], "协调要求（换成）"),
    ("C4b", "C3 再加分歧日高开炸板",
     ["breadth_strong_close_broken", "split_high_open_broken", "breadth_divergence_narrow", "breadth_decline_narrow"],
     "协调要求（加上）"),
    ("C5", "C3 再加恐慌低吸",
     ["breadth_strong_close_broken", "breadth_divergence_narrow", "breadth_decline_narrow", "wujiang_dip"], "协调要求"),
    ("C6", "两条炸板腿：普涨炸板收强 + 分歧日高开炸板",
     ["breadth_strong_close_broken", "split_high_open_broken"], "自加：只留单战法里最赚钱的两条"),
    ("C7", "六条站得住的战法全上",
     ["breadth_strong_close_broken", "split_high_open_broken", "breadth_divergence_narrow", "breadth_decline_narrow",
      "decline_narrow_resilient", "split_low_turnover"], "自加：单战法长历史为正的六条全放进来，看分散后的效果"),
]

SEGMENTS = [("2022–2024（定规则时没用过）", "2022", "2024"), ("2025–2026（定规则用过）", "2025", "2026")]


def mode_spec(name: str, legs: list[str], key: str = "") -> dict:
    single = len(legs) == 1 and key != "C1r"
    lot = 3 if single else 2
    strategies = [{"preset": t, "enabled": True,
                   "pick_cap": "auto" if (single or t == "ice_turnover_first" or key == "C1r") else 2,
                   "lot": lot, "gate": {"mode": "always", "items": []}, "reserve": 0} for t in legs]
    return {"name": name, "strategies": strategies, "tiers": [], "default_tier": 10,
            "max_holdings": 3 if single else 5, "max_per_stock": 3 if single else 2, "max_per_theme": None,
            "max_turnover_pct": 2, "pick_cap": 3 if single else 5, "take_order": "by_order", "risk": [], "open_gate": None}


_DAY_ROWS: dict[str, dict] = {}


def _opened_at_limit(code: str, day: str, root: Optional[Path]) -> bool:
    """买入日开盘价是否已在涨停价（直接读面板当天的行，不经引擎）。"""
    from backtest.tactics import panel

    if day not in _DAY_ROWS:
        _DAY_ROWS[day] = panel.rows_as_dicts(panel.read_day(day, root))
    row = _DAY_ROWS[day].get(code) or {}
    return bool(row) and row.get("up") is not None and not row.get("nolimit") and row["o"] >= row["up"] - 1e-6


def run(root: Optional[Path]) -> dict:
    from backtest.tactics import catalog, columnar, evaluate, portfolio, report
    from backtest.tactics.mode_probe import DEFINITIONS

    defs = json.loads(DEFINITIONS.read_text(encoding="utf-8"))
    today = datetime.now(catalog.BEIJING).date()
    status, days, _ = report.usable_days(root)
    prep = report.prepare({"start": days[0], "end": days[-1]}, root, today)
    dates = prep.in_range
    store = columnar.ready(prep.days, root)
    _regime, bench, _notes = catalog.market_series(store, dates)
    pos = {d: i for i, d in enumerate(dates)}
    rows = []
    for key, name, legs, why in CANDIDATES:
        mode = mode_spec(name, legs, key)
        runs: dict[Any, dict] = {}
        for cap in (2, None):
            req = {**defs["settings"], "range": {"start": dates[0], "end": dates[-1]}, "execution": "strict",
                   "mode": {**mode, "max_turnover_pct": cap}}
            runs[cap] = portfolio.run_mode(req, root=root, today=today)
        res = runs[2]
        initial = res["capital"]["initial"]
        curve = [c["equity"] / initial for c in res["curve"]]
        bought = [s for s in res["samples"] if s.get("buy_date")]
        trades: list[dict[str, Any]] = [{"buy": pos[s["buy_date"]], "ret": None if s.get("holding") else s["return_pct"] / 100}
                                        for s in bought]
        row = evaluate._row("mode", key, name, dates, curve, trades, bench, capped=res["capital"]["total_return_pct"])
        row["legs"] = legs
        row["why"] = why
        row["mode"] = mode
        row["trades"] = len(bought)
        row["closed"] = sum(1 for t in trades if t["ret"] is not None)
        row["uncapped_total_pct"] = runs[None]["capital"]["total_return_pct"]
        row["segments"] = []
        for label, y0, y1 in SEGMENTS:
            idx = [i for i, d in enumerate(dates) if y0 <= d[:4] <= y1]
            lo, hi = idx[0], idx[-1]
            base = curve[lo - 1] if lo > 0 else 1.0
            sub = [t for t in trades if lo <= int(t["buy"]) <= hi]
            done = [t["ret"] for t in sub if t["ret"] is not None]
            row["segments"].append({"label": label, "first": dates[lo], "last": dates[hi],
                                    "total_pct": (curve[hi] / base - 1) * 100,
                                    "bench": catalog._bench_pct(bench, lo, hi), "trades": len(sub),
                                    "win_rate": sum(1 for v in done if v > 0) / len(done) * 100 if done else None})
        # 成交额上限 2% 的影响：实际买进金额 ÷ 本来想买的预算
        fills = [s["amount"] / s["budget"] for s in bought if s.get("budget")]
        limited_bought = sum(1 for s in bought if s.get("capacity_limited"))
        dropped = sum(1 for s in res["samples"] if s.get("constraint") == "成交额上限")
        share = sorted(s["budget"] / s["prior_amount"] * 100 for s in bought if s.get("budget") and s.get("prior_amount"))
        # 时序核对：买入日必须晚于信号日；开盘就在涨停价的不许买（strict）
        row["integrity"] = {
            "buy_not_after_signal": sum(1 for s in bought if s["buy_date"] <= s["event_date"]),
            "bought_at_limit_open": sum(1 for s in bought if _opened_at_limit(s["code"], s["buy_date"], root)),
            "skipped_limit_open": sum(1 for s in res["samples"] if s.get("status") == "limit_open"),
            "signals": len(res["samples"]),
        }
        row["capacity"] = {"bought": len(bought), "limited_bought": limited_bought, "dropped_by_cap": dropped,
                           "budget_share_of_prior_amount_median": share[len(share) // 2] if share else None,
                           "budget_share_of_prior_amount_max": share[-1] if share else None,
                           "fill_ratio_mean": sum(fills) / len(fills) * 100 if fills else None,
                           "fill_ratio_min": min(fills) * 100 if fills else None,
                           "funnel": res["funnel"].get("counts") if isinstance(res.get("funnel"), dict) else None}
        rows.append(row)
        print(f"{key}: {row['full']['total_pct']:+.1f}%", file=sys.stderr, flush=True)
    return {"panel": {"first": dates[0], "last": dates[-1], "days": len(dates), "snapshot_id": status.get("snapshot")},
            "rows": rows}


def _p(v: Optional[float], digits: int = 1, sign: bool = True) -> str:
    if v is None:
        return "—"
    return f"{v:+.{digits}f}%" if sign else f"{v:.{digits}f}%"


CHECKS = [("beat", "①跑赢上证"), ("years", "②年度八成为正"), ("dd", "③回撤≤20%"), ("days", "④出手≥60天"),
          ("best5", "⑤最好5天<50%"), ("cap", "⑥2%上限后仍跑赢")]


def markdown(data: dict, extra: str = "") -> str:
    p = data["panel"]
    out = [
        "# 模式重做 · 招牌模式候选的组合回测",
        "",
        f"面板 {p['first']} 至 {p['last']}，{p['days']} 个交易日，快照 `{(p['snapshot_id'] or '')[:12]}`。"
        "由 `scripts/eval_showcase_candidates.py` 生成，全部候选照实列出（含不好看的），没有挑区间、没有改任何战法的条件和数值。",
        "",
        "- 口径同 `modes-redo-catalog.md` 的模式行：20 万本金、佣金万一、滑点 0.1%、严格执行、成交额上限 2%，组合回测（`portfolio.run_mode`）。",
        "- 一条腿的候选照「冰点首板模式」的写法（每只 3 成、最多 3 只）；多条腿的照「情绪轮动模式」（每只 2 成、最多 5 只、"
        "每条腿每天最多 2 只，冰点换手首板沿用 auto）。腿的先后按表里列的顺序。",
        "- 「最好 5 天」= 最好的 5 个交易日赚的钱 ÷ 整段盈利；整段没赚钱写 —。开头不足 60 个交易日的年份并进下一年。",
        "- 两段合计按净值曲线算（2022–2024 = 2024 最后一天 ÷ 2022 开头；2025–2026 = 2026-12-21 ÷ 2024 最后一天）。",
        "",
        "## 总表",
        "",
        "| 候选 | 腿 | 全区间 | 上证 | 回撤 | 2022 | 2023 | 2024 | 2025 | 2026 | 出手日 | 笔数 | 赚钱笔数 | 最好 5 天 | 2022–24 合计 | 2025–26 合计 | 门槛 |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for r in data["rows"]:
        f, v = r["full"], r["verdict"]
        years = {y["year"]: y["total_pct"] for y in r["years"]}
        passed = sum(1 for k, _ in CHECKS if v["checks"][k])
        out.append(
            f"| {r['key']} {r['name']} | {'、'.join(NAMES[t] for t in r['legs'])} | {_p(f['total_pct'])} | {_p(f['bench'])} | "
            f"{_p(f['max_dd_pct'], sign=False)} | " + " | ".join(_p(years.get(y)) for y in ("2022", "2023", "2024", "2025", "2026"))
            + f" | {f['days']} | {r['trades']} | {_p(f['win_rate'], 1, sign=False)} | {_p(f['best5'], 0, sign=False)} | "
            f"{_p(r['segments'][0]['total_pct'])} | {_p(r['segments'][1]['total_pct'])} | {passed}/6 |")
    out += ["", "## 门槛逐条", "", "| 候选 | " + " | ".join(lbl for _, lbl in CHECKS) + " | 没过的原因 |",
            "|---|" + "---|" * (len(CHECKS) + 1)]
    for r in data["rows"]:
        v = r["verdict"]
        out.append(f"| {r['key']} | " + " | ".join("过" if v["checks"][k] else "没过" for k, _ in CHECKS)
                   + f" | {'；'.join(v['why']) or '全过'} |")
    out += ["", "## 两段合计", "", "| 候选 | 段 | 区间 | 累计 | 同期上证 | 笔数 | 赚钱笔数 |", "|---|---|---|---|---|---|---|"]
    for r in data["rows"]:
        for s in r["segments"]:
            out.append(f"| {r['key']} | {s['label']} | {s['first']} 至 {s['last']} | {_p(s['total_pct'])} | {_p(s['bench'])} | "
                       f"{s['trades']} | {_p(s['win_rate'], 1, sign=False)} |")
    out += ["", "## 逐年", "", "| 候选 | 年份 | 区间 | 累计 | 最大回撤 | 出手日 | 赚钱笔数 | 最好 5 天 | 同期上证 |",
            "|---|---|---|---|---|---|---|---|---|"]
    for r in data["rows"]:
        for y in [r["full"], *r["years"]]:
            out.append(f"| {r['key']} | {y['year']} | {y['first']} 至 {y['last']} | {_p(y['total_pct'])} | "
                       f"{_p(y['max_dd_pct'], sign=False)} | {y['days']} | {_p(y['win_rate'], 1, sign=False)} | "
                       f"{_p(y['best5'], 0, sign=False)} | {_p(y['bench'])} |")
    out += ["", "## 成交额上限 2% 的影响", "",
            "实际买进金额 ÷ 本来按仓位要买的预算（含费用），只算买进了的；「因上限没买」= 上限后连一手都买不起。",
            "买足比例不到 100% 是按 100 股整手取整造成的（上限一笔都没卡到）；「单笔预算 ÷ 前日成交额」看离 2% 的上限还有多远。",
            "", "| 候选 | 买进笔数 | 其中被上限缩量 | 因上限没买 | 平均买足比例 | 最低买足比例 | 单笔预算 ÷ 前日成交额（中位 / 最大） | 不设上限时全区间 |",
            "|---|---|---|---|---|---|---|---|"]
    for r in data["rows"]:
        c = r["capacity"]
        out.append(f"| {r['key']} | {c['bought']} | {c['limited_bought']} | {c['dropped_by_cap']} | "
                   f"{_p(c['fill_ratio_mean'], 1, sign=False)} | {_p(c['fill_ratio_min'], 1, sign=False)} | "
                   f"{_p(c['budget_share_of_prior_amount_median'], 4, sign=False)} / {_p(c['budget_share_of_prior_amount_max'], 3, sign=False)} | "
                   f"{_p(r['uncapped_total_pct'])} |")
    out += ["", "## 时序核对（组合回测里逐笔数）", "",
            "| 候选 | 候选信号 | 买入日不晚于信号日的笔数 | 买进的票里买入日开盘已在涨停价的 | 因开盘涨停没买 |", "|---|---|---|---|---|"]
    for r in data["rows"]:
        i = r["integrity"]
        out.append(f"| {r['key']} | {i['signals']} | {i['buy_not_after_signal']} | {i['bought_at_limit_open']} | {i['skipped_limit_open']} |")
    out += ["", "## 各候选的模式写法", "", "```json"]
    out.append(json.dumps({r["key"]: r["mode"] for r in data["rows"]}, ensure_ascii=False, indent=1))
    out += ["```", ""]
    if extra:
        out += [extra, ""]
    return "\n".join(out)


MARK = "<!-- 以下是手写部分，重跑脚本时原样保留 -->"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-root")
    ap.add_argument("--out", required=True)
    ap.add_argument("--json")
    args = ap.parse_args()
    if args.data_root:
        os.environ["VRA_DATA_ROOT"] = args.data_root
    data = run(None)
    if args.json:
        Path(args.json).write_text(json.dumps(data, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    out = Path(args.out)
    # 文末「数据口径核对」等手写部分（MARK 之后）重跑时原样保留
    old = out.read_text(encoding="utf-8") if out.exists() else ""
    extra = MARK + old.split(MARK, 1)[1] if MARK in old else ""
    out.write_text(markdown(data, extra.rstrip("\n")), encoding="utf-8")


if __name__ == "__main__":
    main()
