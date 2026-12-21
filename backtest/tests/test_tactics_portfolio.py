"""模式（组合）回测与模拟账本：名额、单票 / 同题材上限、档位、预留、风控、取票顺序、判重、额度、挤掉、资金曲线与回撤、
无前视、去向自检、账本增量与重算一致、次日计划。全部用合成面板，不联网、不读 .local。"""
from __future__ import annotations

import copy
import json
from datetime import date
from typing import Any

import pytest

from backtest.tests.test_tactics_support import business_days, make_days, tactic
from backtest.tactics import columnar
from backtest.tactics import cli, panel
from backtest.tactics.ast import catalog
from backtest.tactics.engine import Config
from backtest.tactics.portfolio import (STATEMENT, book_days, mode_book, normalize_mode, render_mode_text, run_mode,
                                        run_mode_days, validate_mode)
from backtest.tactics.report import Refused

D = business_days(40)
FREE = Config(commission=0.0, slippage=0.0)
FILLERS: dict[str, dict] = {f"6009{i:02d}": {} for i in range(12)}
ZT = {"ind": "zt", "op": "is", "value": True}
ZB = {"ind": "zb", "op": "is", "value": True}


def days_of(n: int, stocks: dict[str, dict[int, Any]], **kw: Any) -> list[dict]:
    return make_days(n, {**FILLERS, **stocks}, **kw)


def hold(n: int = 3, **over: Any) -> dict:
    """涨停次日开盘买、持有 n 天到期卖的战法。"""
    return tactic(hold_days=[n], default_hold=n, **over)


def mode(*strategies: dict, **over: Any) -> dict:
    base: dict[str, Any] = {"name": "测试模式", "strategies": list(strategies) or [{"tactic": hold(), "lot": 2}],
                            "default_tier": 10, "max_holdings": 5, "max_per_stock": 10, "pick_cap": 10}
    base.update(over)
    return base


def run(days: list[dict], m: dict, start: int = 0, end: int = -1, **kw: Any) -> dict:
    kw.setdefault("config", FREE)
    kw.setdefault("capital", 100_000)
    report = run_mode_days(m, days, D[start], days[end]["date"], **kw)
    assert report["funnel"]["sum_matches"], report["funnel"]
    assert report["capital"]["pnl_matches"]
    for point in report["curve"]:
        assert point["equity"] == pytest.approx(point["cash"] + point["market_value"], abs=0.02)
    return report


def funnel(report: dict) -> dict[str, int]:
    return {item["id"]: item["count"] for item in report["funnel"]["items"]}


def statuses(report: dict) -> dict[str, str]:
    return {f"{s['code']}@{s['event_date'][-5:]}#{s['strategy']}": s["status"] for s in report["samples"]}


def by_code(report: dict, code: str, strategy: int = 0) -> dict:
    return next(s for s in report["samples"] if s["code"] == code and s["strategy"] == strategy)


# ── 校验与规则文字 ──

def test_validate_mode_reports_paths_and_renders_rules():
    assert validate_mode(mode()) == []
    bad = mode({"tactic": tactic(name=""), "lot": 11, "reserve": 6, "pick_cap": 0,
                "gate": {"mode": "all", "items": [ZT]}},
               {"preset": "nope", "reserve": 6},
               tiers=[{"weight": 12, "conditions": []}], max_holdings=0, max_per_theme=0, take_order="random",
               risk=[{"when": "open", "conditions": [{"ind": "acct_drawdown_pct", "op": ">=", "value": 5, "offset": -1}],
                      "action": "reduce_to"},
                     {"conditions": [{"ind": "hold_days", "op": ">=", "value": 3}], "action": "sell_half"}])
    paths = {e["path"] for e in validate_mode(bad)}
    assert {"strategies[0].tactic.name", "strategies[0].lot", "strategies[0].pick_cap", "strategies[0].gate.items[0].ind",
            "strategies[1].preset", "strategies", "tiers[0].weight", "tiers[0].conditions", "max_holdings", "max_per_theme",
            "take_order", "risk[0].when", "risk[0].value", "risk[0].conditions[0].offset", "risk[1].action"} <= paths
    assert validate_mode([1])[0]["message"] == "模式必须是一个 JSON 对象"
    # 账户层指标不能放进战法
    msg = [e["message"] for e in validate_mode(mode({"tactic": tactic(timing={"mode": "all", "items": [
        {"ind": "acct_holdings", "op": ">=", "value": 1}]})}))]
    assert any("账户层" in m for m in msg)
    full = mode({"preset": "first_board", "version": 3, "lot": 2, "reserve": 1,
                 "gate": {"mode": "all", "items": [{"ind": "zt_count", "op": ">=", "value": 30}]}},
                {"tactic": hold(), "enabled": False},
                tiers=[{"weight": 8, "conditions": [{"ind": "zt_count", "op": ">=", "value": 50}]}], default_tier=5,
                max_per_theme=2, take_order="round_robin",
                risk=[{"when": "close", "conditions": [{"ind": "acct_drawdown_pct", "op": ">=", "value": 10}],
                       "action": "clear_all"}])
    assert validate_mode(full) == []
    n = normalize_mode(full)
    assert n["strategies"][0]["id"] == "preset:first_board" and n["strategies"][0]["tactic"]["name"] == "首板"
    assert normalize_mode(n) == n
    text = "\n".join(render_mode_text(full))
    for piece in ("【战法 1】首板（v3）", "每只 2 成", "涨停家数 ≥ 50 家 → 8 成", "都不满足 → 5 成", "最多同时持有 5 只",
                  "同题材最多 2 只", "各战法轮流各取一只", "账户自峰值回撤 ≥ 10%", "开盘全部卖出", "（已停用，不参与）"):
        assert piece in text, piece


def test_account_and_holding_indicators_are_in_the_catalog():
    cat = catalog()
    assert [cat[i]["layer"] for i in ("acct_holdings", "acct_position_pct", "acct_day_pnl_pct", "acct_drawdown_pct")] == ["account"] * 4
    assert [cat[i]["layer"] for i in ("hold_float_pct", "hold_days")] == ["holding"] * 2
    assert all(cat[i]["group"] == "sim" and not cat[i]["offsets"] and not cat[i]["rankable"]
               for i in cat if cat[i]["layer"] in ("account", "holding"))


# ── 名额、单票上限、挤掉 ──

def test_slots_per_stock_cap_crowded_and_slot_full():
    stocks = {"600001": {1: "zt"}, "600002": {1: "zt"}, "600003": {1: "zt"}, "600004": {1: "zt"}, "600005": {2: "zt"}}
    amounts = {"600001": 4e8, "600002": 3e8, "600003": 2e8, "600004": 1e8}
    days = days_of(8, stocks, amounts=amounts)
    report = run(days, mode({"tactic": hold(3), "lot": 5}, max_holdings=2, max_per_stock=2))
    st = statuses(report)
    # 同一时刻 4 只候选、2 个名额：按成交额排在前面的两只买进，后两只被挤掉
    assert [st[f"60000{i}@{D[1][-5:]}#0"] for i in (1, 2, 3, 4)] == ["counted", "counted", "crowded", "crowded"]
    # 第二天的信号来时名额已经满了
    assert st[f"600005@{D[2][-5:]}#0"] == "slot_full"
    f = funnel(report)
    assert (f["crowded"], f["slot_full"], f["counted"]) == (2, 1, 2)
    assert report["position_impact"]["slot_full"] == 1 and report["position_impact"]["crowded"] == 2
    a = by_code(report, "600001")
    # 每只想买 5 成，单票上限 2 成 = 20000 元；买入价 11，整手
    assert a["shares"] == 1800 and a["amount"] == pytest.approx(1800 * 11 * 1.00001, rel=1e-4)
    assert a["position_pct"] <= 20.0 and (a["buy_date"], a["sell_date"]) == (D[2], D[5])
    assert a["strategy_name"] == "测试战法" and a["exit_reason"] == "到期卖出"


def test_theme_cap_only_on_days_with_reason_snapshot():
    stocks = {"600001": {1: "zt", 4: "zt"}, "600002": {1: "zt", 4: "zt"}, "600003": {1: "zt"}}
    tag = lambda *t: {"tags": list(t)}  # noqa: E731
    pools = {1: {"600001": tag("机器人", "液冷"), "600002": tag("机器人"), "600003": tag("芯片")}}
    days = days_of(9, stocks, pools=pools, amounts={"600001": 3e8, "600002": 2e8, "600003": 1e8})
    report = run(days, mode({"tactic": hold(1), "lot": 1}, max_per_theme=1))
    st = statuses(report)
    assert [st[f"60000{i}@{D[1][-5:]}#0"] for i in (1, 2, 3)] == ["counted", "theme_full", "counted"]
    # 第 4 天没有涨停原因快照：同题材上限不生效，两只都买进
    assert [st[f"60000{i}@{D[4][-5:]}#0"] for i in (1, 2)] == ["counted", "counted"]
    assert by_code(report, "600001")["themes"] == ["机器人", "液冷"]
    note = report["position_impact"]["theme_note"]
    assert report["position_impact"]["theme_limit_days"] == 1 and "有 1 个有，" in note and "不生效" in note
    assert run(days, mode({"tactic": hold(1), "lot": 1}))["position_impact"]["theme_note"] is None


# ── 仓位档位 ──

def test_position_tier_switches_by_market_condition():
    # 第 1 天 3 家涨停 → 次日 0 成（空仓未买）；第 4 天 1 家涨停 → 次日 4 成，每只按 2 只等分 = 2 成
    stocks = {"600001": {1: "zt", 4: "zt"}, "600002": {1: "zt"}, "600003": {1: "zt"}}
    days = days_of(9, stocks)
    m = mode({"tactic": hold(1), "lot": "equal"}, max_holdings=2, default_tier=4,
             tiers=[{"weight": 0, "conditions": [{"ind": "zt_count", "op": ">=", "value": 3}]}])
    report = run(days, m)
    st = statuses(report)
    assert [st[f"60000{i}@{D[1][-5:]}#0"] for i in (1, 2, 3)] == ["no_open"] * 3
    assert st[f"600001@{D[4][-5:]}#0"] == "counted"
    bought = next(s for s in report["samples"] if s["status"] == "counted")
    assert bought["shares"] == 1600 and bought["position_pct"] == pytest.approx(19.36, abs=0.1)   # 4 成 ÷ 2 只 = 2 成，买入价 12.1
    caps = {p["date"]: p["cap"] for p in report["curve"]}
    assert caps[D[2]] == 0 and caps[D[5]] == 4 and caps[D[1]] == 4
    assert funnel(report)["no_open"] == 3 and report["position_impact"]["no_open"] == 3


# ── 预留 ──

def test_reserve_keeps_room_for_the_other_strategy():
    # 甲（涨停）每只 3 成，乙（炸板）预留 5 成：甲最多只能用到 5 成 —— 第一只 3 成，第二只只剩 2 成，第三只额度不足
    stocks = {"600001": {1: "zt"}, "600002": {1: "zt"}, "600003": {1: "zt"}, "600004": {3: "zb"}}
    days = days_of(9, stocks, amounts={"600001": 3e8, "600002": 2e8, "600003": 1e8})
    a = {"tactic": hold(5, name="甲"), "lot": 3}
    b = {"tactic": hold(2, name="乙", stock={"mode": "all", "items": [ZB]}), "lot": 4, "reserve": 5}
    report = run(days, mode(a, b))
    st = statuses(report)
    assert [st[f"60000{i}@{D[1][-5:]}#0"] for i in (1, 2, 3)] == ["counted", "counted", "no_quota"]
    assert [by_code(report, c)["shares"] for c in ("600001", "600002")] == [2700, 1800]
    # 乙用自己预留的额度买得进
    z = by_code(report, "600004", 1)
    assert z["status"] == "counted" and z["shares"] == 3800 and z["strategy_name"] == "乙"
    # 不预留时甲三只都买得进
    free = run(days, mode(a, {**b, "reserve": 0}))
    assert [by_code(free, c)["status"] for c in ("600001", "600002", "600003")] == ["counted"] * 3
    # 乙的启用条件不满足的日子，它的预留不占额度
    gated = {**b, "gate": {"mode": "all", "items": [{"ind": "zt_count", "op": ">=", "value": 99}]}}
    off = run(days, mode(a, gated))
    assert [by_code(off, c)["status"] for c in ("600001", "600002", "600003")] == ["counted"] * 3
    assert by_code(off, "600004", 1)["status"] == "gate_off" and funnel(off)["gate_off"] == 1


# ── 风控 ──

def test_risk_no_new_blocks_new_buys_for_n_days():
    stocks = {"600001": {1: "zt"}, "600002": {3: "zt"}, "600003": {4: "zt"}, "600004": {6: "zt"}}
    days = days_of(10, stocks)
    rule = {"when": "close", "conditions": [{"ind": "acct_holdings", "op": ">=", "value": 1}], "action": "no_new", "value": 1}
    report = run(days, mode({"tactic": hold(2), "lot": 2}, risk=[rule]))
    st = statuses(report)
    # 600001 第 2 天买进，第 2、3 天收盘都持有 → 第 3、4 天不开新仓；第 4 天收盘已卖出（持有 2 天），第 5 天可以买
    assert st[f"600001@{D[1][-5:]}#0"] == "counted" and st[f"600002@{D[3][-5:]}#0"] == "no_open"
    assert st[f"600003@{D[4][-5:]}#0"] == "counted" and by_code(report, "600001")["sell_date"] == D[4]
    assert [r["date"] for r in report["risk_log"]][:2] == [D[2], D[3]] and report["position_impact"]["risk_triggered"] >= 2
    flags = {p["date"]: p["no_new"] for p in report["curve"]}
    assert flags[D[3]] and flags[D[4]] and not flags[D[5]] and not flags[D[2]]


def test_risk_clear_all_sells_everything_next_open():
    # 第 3 天 600001 跌 8%：账户当日盈亏 ≤ -1% → 第 4 天开盘清仓，且当天不开新仓
    stocks = {"600001": {1: "zt", 3: (11.0, 11.0, 10.1, 10.12), 4: (10.3, 10.6, 10.2, 10.5)},
              "600002": {1: "zt", 4: (11.2, 11.3, 11.1, 11.2)}, "600003": {3: "zt"}}
    days = days_of(10, stocks)
    rule = {"when": "close", "conditions": [{"ind": "acct_day_pnl_pct", "op": "<=", "value": -1}], "action": "clear_all"}
    report = run(days, mode({"tactic": hold(8), "lot": 2}, risk=[rule]))
    a, b = by_code(report, "600001"), by_code(report, "600002")
    assert (a["sell_date"], a["sell_price"], a["exit_reason"]) == (D[4], 10.3, "风控清仓")
    assert (b["sell_date"], b["sell_price"], b["exit_reason"]) == (D[4], 11.2, "风控清仓")
    assert by_code(report, "600003")["status"] == "no_open"
    assert report["risk_log"] == [{"date": D[3], "rule": 0, "action": "clear_all", "sell": ["600001", "600002"]}]
    assert report["curve"][4]["holdings"] == 0 and report["curve"][3]["holdings"] == 2


def test_risk_reduce_to_sells_worst_first_and_caps_position():
    # 三只各 3 成；第 3 天 600002 跌 4.5%，账户当日亏 1% 以上 → 次日开盘减到 6.1 成以内：只卖浮亏最多的 600002
    stocks = {"600001": {1: "zt"}, "600002": {1: "zt", 3: (11.0, 11.0, 10.4, 10.5)}, "600003": {1: "zt"},
              "600004": {3: "zt"}}
    days = days_of(10, stocks, amounts={"600001": 3e8, "600002": 2e8, "600003": 1e8})
    rule = {"when": "close", "conditions": [{"ind": "acct_day_pnl_pct", "op": "<=", "value": -1}], "action": "reduce_to",
            "value": 6.1}
    report = run(days, mode({"tactic": hold(8), "lot": 3}, risk=[rule]))
    sold = by_code(report, "600002")
    assert (sold["sell_date"], sold["sell_price"], sold["exit_reason"]) == (D[4], 10.5, "风控减仓")
    assert report["risk_log"] == [{"date": D[3], "rule": 0, "action": "reduce_to", "sell": ["600002"]}]
    assert by_code(report, "600001")["sell_date"] == D[10 - 1] or by_code(report, "600001")["status"] == "holding"
    curve = {p["date"]: p for p in report["curve"]}
    assert curve[D[4]]["cap"] == 6.1 and curve[D[4]]["position_pct"] <= 61 and curve[D[4]]["holdings"] == 2
    assert curve[D[3]]["cap"] == 10 and curve[D[5]]["cap"] == 10
    # 减仓当天仓位上限 6.1 成、已占约 6 成：新信号额度不足
    assert by_code(report, "600004")["status"] == "no_quota"


# ── 取票顺序、轮流、每天候选上限、判重 ──

def two_strategies(order: str, **over: Any) -> dict:
    a = {"tactic": hold(1, name="甲", rank={"by": "amount", "dir": "desc", "top": 5, "skip_prev_selected": True}), "lot": 1}
    b = {"tactic": hold(1, name="乙", stock={"mode": "all", "items": [ZB]},
                        rank={"by": "amount", "dir": "desc", "top": 5, "skip_prev_selected": True}), "lot": 1}
    return mode(a, b, take_order=order, **over)


TWO = {"600001": {1: "zt"}, "600002": {1: "zt"}, "600003": {1: "zt"}, "600011": {1: "zb"}, "600012": {1: "zb"}}
TWO_AMT = {"600001": 5e8, "600002": 4e8, "600003": 3e8, "600011": 2e8, "600012": 1e8}


def plan_order(days: list[dict], m: dict, upto: int) -> list[tuple[str, str]]:
    out = book_days(m, days[:upto + 1], D[0], config=FREE, capital=100_000)
    return [(c["code"], c["strategy_name"]) for c in out["sim"]["plan"]["candidates"]]


def test_take_order_by_order_round_robin_and_caps():
    days = days_of(6, TWO, amounts=TWO_AMT)
    assert plan_order(days, two_strategies("by_order"), 1) == [("600001", "甲"), ("600002", "甲"), ("600003", "甲"),
                                                               ("600011", "乙"), ("600012", "乙")]
    assert plan_order(days, two_strategies("round_robin"), 1) == [("600001", "甲"), ("600011", "乙"), ("600002", "甲"),
                                                                  ("600012", "乙"), ("600003", "甲")]
    # 模式每天候选上限 3：按顺序取时乙一只都轮不到，轮流时各有份
    capped = run(days, two_strategies("by_order", pick_cap=3))
    assert [s["status"] for s in capped["samples"]] == ["counted"] * 3 + ["mode_cap"] * 2
    robin = run(days, two_strategies("round_robin", pick_cap=3))
    assert {s["code"]: s["status"] for s in robin["samples"]} == {
        "600001": "counted", "600002": "counted", "600003": "mode_cap", "600011": "counted", "600012": "mode_cap"}
    # 战法自己的每天候选上限
    m = two_strategies("by_order")
    m["strategies"][0]["pick_cap"] = 1
    own = run(days, m)
    assert [by_code(own, c)["status"] for c in ("600001", "600002", "600003")] == ["counted", "strategy_cap", "strategy_cap"]
    assert funnel(own)["strategy_cap"] == 2
    rows = {s["name"]: s for s in own["strategies"]}
    assert (rows["甲"]["n"], rows["甲"]["top_ranked"], rows["乙"]["n"]) == (1, 3, 2)


def test_same_stock_picked_by_two_strategies_is_deduplicated():
    days = days_of(6, {"600001": {1: "zt"}, "600002": {1: "zt"}}, amounts={"600001": 2e8, "600002": 1e8})
    a = {"tactic": hold(1, name="甲"), "lot": 1}
    b = {"tactic": hold(1, name="乙", rank={"by": "amount", "dir": "asc", "top": 1, "skip_prev_selected": True}), "lot": 1}
    report = run(days, mode(a, b))
    assert statuses(report) == {f"600001@{D[1][-5:]}#0": "counted", f"600002@{D[1][-5:]}#0": "counted",
                                f"600002@{D[1][-5:]}#1": "duplicate"}
    f = funnel(report)
    assert (f["duplicate"], f["rank_cut"], f["counted"], report["funnel"]["selected"]) == (1, 1, 2, 4)
    rows = {s["name"]: s for s in report["strategies"]}
    assert rows["乙"]["duplicates_removed"] == 1 and rows["乙"]["n"] == 0 and rows["甲"]["duplicates_removed"] == 0
    # 轮流取时 600002 先被乙取到，就记在乙名下
    robin = run(days, mode(a, b, take_order="round_robin"))
    assert by_code(robin, "600002", 1)["status"] == "counted" and by_code(robin, "600002", 0)["status"] == "duplicate"


def test_already_held_stock_is_not_bought_twice():
    days = days_of(8, {"600001": {1: "zt", 3: "zt"}})
    report = run(days, mode({"tactic": hold(5), "lot": 1}))
    assert [s["status"] for s in report["samples"]] == ["counted", "already_held"]


# ── 额度、整手、买不进 ──

def test_no_quota_when_one_lot_does_not_fit_and_market_blocks_come_first():
    stocks = {"600001": {1: "zt"}, "688001": {1: (10, 12, 10, 12)}, "600003": {1: "zt", 2: "halt"},
              "600004": {1: "zt", 2: "yz"}}
    days = days_of(6, stocks, start_price=10.0)
    small = run(days, mode({"tactic": hold(1), "lot": 2}), capital=10_000)
    st = {s["code"]: s["status"] for s in small["samples"]}
    # 1 万元的 2 成 = 2000 元：主板 11 元买得起 100 股；科创板 12 元最少 200 股要 2400 元，额度不足
    assert st == {"600001": "counted", "688001": "no_quota", "600003": "halted", "600004": "limit_open"}
    assert by_code(small, "600001")["shares"] == 100
    f = funnel(small)
    assert (f["no_quota"], f["halted"], f["limit_open"]) == (1, 1, 1)
    # 现金不够也是额度不足：每只 6 成，第二只只剩 4 成现金，仍然买得进 4 成；第三只没钱了
    three = days_of(6, {"600001": {1: "zt"}, "600002": {1: "zt"}, "600003": {1: "zt"}},
                    amounts={"600001": 3e8, "600002": 2e8, "600003": 1e8})
    cash = run(three, mode({"tactic": hold(1), "lot": 6}))
    assert [by_code(cash, c)["status"] for c in ("600001", "600002", "600003")] == ["counted", "counted", "no_quota"]
    assert [by_code(cash, c)["shares"] for c in ("600001", "600002")] == [5400, 3600]


# ── 资金曲线、回撤、按月、统计 ──

def test_equity_curve_drawdown_dates_and_money_accounting():
    path = {1: "zt", 2: (11.0, 11.0, 11.0, 11.0), 3: (11.0, 11.0, 9.9, 9.9), 4: (9.9, 10.0, 9.0, 9.0),
            5: (9.0, 11.5, 9.0, 11.5), 6: (11.5, 12.5, 11.5, 12.5), 7: (12.5, 12.5, 12.0, 12.0)}
    days = days_of(10, {"600001": path})
    report = run(days, mode({"tactic": hold(5), "lot": 5}))
    s = by_code(report, "600001")
    assert (s["buy_date"], s["sell_date"], s["shares"], s["sell_price"]) == (D[2], D[7], 4500, 12.0)
    curve = {p["date"]: p for p in report["curve"]}
    assert curve[D[1]]["equity"] == 100_000 and curve[D[1]]["holdings"] == 0
    assert curve[D[4]]["market_value"] == 4500 * 9.0 and curve[D[4]]["position_pct"] == pytest.approx(40500 / curve[D[4]]["equity"] * 100, abs=0.01)
    dd = report["capital"]["max_drawdown"]
    # 买入当天平盘、扣了过户费，总资产比前一天略低：高点记在买入前一天
    assert (dd["peak_date"], dd["trough_date"], dd["recovered_date"]) == (D[1], D[4], D[5])
    assert dd["pct"] == pytest.approx((100_000 - curve[D[4]]["equity"]) / 100_000 * 100, abs=0.01)
    assert dd["amount"] == pytest.approx(4500 * 2.0, abs=1) and dd["peak_equity"] == 100_000
    cap = report["capital"]
    assert cap["final"] == pytest.approx(100_000 + s["pnl"], abs=0.02) and cap["realized_pnl"] == s["pnl"]
    assert cap["total_return_pct"] == pytest.approx(s["pnl"] / 1000, abs=0.01) and cap["float_pnl"] == 0
    # 持有 6 个收盘（第 2 到第 6 天，共 5 天），其余无持仓
    assert cap["flat_days"] == 10 - 5 and cap["flat_days_pct"] == 50.0
    assert s["return_pct"] == pytest.approx((12.0 / 11.0 - 1) * 100 - 0.06, abs=0.03)
    assert report["stats"]["n"] == 1 and report["stats"]["holding"] == 0
    months = report["monthly_equity"]
    assert sum(m["pnl"] for m in months) == pytest.approx(s["pnl"], abs=0.05)
    assert report["strategies"][0]["pnl"] == s["pnl"]
    # 没回到高点时 recovered_date 是 None，并说明
    down = days_of(8, {"600001": {1: "zt", 3: (11.0, 11.0, 10.0, 10.0)}})
    dd = run(down, mode({"tactic": hold(9), "lot": 5}))["capital"]["max_drawdown"]
    assert dd["recovered_date"] is None and "还没有回到" in dd["note"]
    flat = run(days_of(4, {"600001": {}}), mode())
    assert flat["capital"]["max_drawdown"]["trough_date"] is None and flat["capital"]["flat_days_pct"] == 100.0


def test_open_positions_at_range_end_are_holding_with_float_pnl():
    days = days_of(5, {"600001": {1: "zt", 3: (11.0, 11.6, 11.0, 11.5)}, "600002": {4: "zt"}})
    report = run(days, mode({"tactic": hold(9), "lot": 5}))
    s = by_code(report, "600001")
    assert s["status"] == "holding" and s["holding"] and s["float_return_pct"] == pytest.approx(4.5, abs=0.1)
    assert report["stats"]["holding"] == 1 and report["stats"]["holding_float_pnl"] == s["float_pnl"] > 0
    assert report["capital"]["float_pnl"] == s["float_pnl"] and report["capital"]["realized_pnl"] == 0
    # 区间最后一天选中的，买入日还没有行情
    assert by_code(report, "600002")["status"] == "no_buy_data"
    f = funnel(report)
    assert (f["holding"], f["no_buy_data"], f["counted"]) == (1, 1, 0)
    # 逐笔成交表：只列买进的；还没卖的卖出日、卖价、盈亏%、卖出原因是 null
    assert report["trade_columns"][0] == "买入日" and len(report["trade_columns"]) == 9
    assert report["trade_rows"] == [[D[2], "600001", s["name"], s["buy_price"], None, None, None,
                                     "测试战法：按「成交额」从大到小排在该战法当天第 1 名", None]]
    done = run(days_of(8, {"600001": {1: "zt"}}), mode({"tactic": hold(2), "lot": 5}))
    row = done["trade_rows"][0]
    sold = by_code(done, "600001")
    assert row[4:7] == [sold["sell_date"], sold["sell_price"], sold["return_pct"]] and row[8] == "到期卖出"


def test_report_sections_split_and_strategy_breakdown():
    stocks = {f"60001{i}": {1 + 2 * i: "zt", 2 + 2 * i: (11.0, 11.5, 10.8, 11.0 + 0.1 * (i - 2))} for i in range(6)}
    days = days_of(16, stocks)
    report = run(days, mode({"tactic": hold(1), "lot": 1, "version": 2, "id": "t1"}), oos_ratio=0.5)
    assert set(report) >= {"stats", "capital", "position_impact", "curve", "monthly_equity", "monthly", "strategies",
                           "distribution", "split", "funnel", "samples", "risk_log", "event_days",
                           "condition_missing_days"}
    assert report["stats"]["n"] == 6 and sum(b["count"] for b in report["distribution"]) == 6
    split = report["split"]
    assert (split["in_sample"]["stats"]["n"], split["out_of_sample"]["stats"]["n"], split["cross_boundary"]) == (3, 2, 1)
    assert split["split_date"] == D[8] and split["in_sample"]["equity_return_pct"] is not None
    row = report["strategies"][0]
    assert (row["label"], row["id"], row["version"], row["n"], row["bought"]) == ("测试战法（v2）", "t1", 2, 6, 6)
    assert row["stats"]["low_sample"] and row["stats"]["profit_loss_ratio_reason"]
    assert all(s["strategy_version"] == 2 for s in report["samples"])


# ── 无前视 ──

def test_no_lookahead_plan_and_buys_do_not_depend_on_later_data():
    stocks = {"600001": {1: "zt"}, "600002": {1: "zt"}, "600003": {1: "zb"}, "600004": {2: "zt"}}
    m = mode({"tactic": hold(2), "lot": 2}, max_holdings=3,
             tiers=[{"weight": 6, "conditions": [{"ind": "zt_count", "op": ">=", "value": 2}]}])
    base = days_of(9, stocks)
    wild = copy.deepcopy(stocks)
    for code in wild:
        wild[code].update({3: "zt", 4: "dt", 5: "zt", 6: "zb"})          # T+1（第 3 天）及之后全部改掉
    changed = days_of(9, wild)
    assert base[2] == changed[2] and base[3] != changed[3]
    cut = lambda r: [s for s in r["samples"] if s["event_date"] <= D[2]]  # noqa: E731
    a, b = run(base, m), run(changed, m)
    key = lambda r: [(s["event_date"], s["code"], s["buy_date"], s["shares"]) for s in cut(r) if s["buy_date"] is None or s["buy_date"] <= D[2]]  # noqa: E731
    assert key(a) == key(b) and len(key(a)) >= 2
    assert [p for p in a["curve"] if p["date"] <= D[2]] == [p for p in b["curve"] if p["date"] <= D[2]]
    # T 日的账本和 T+1 计划：只给到 T 日的面板，和给了被改过的未来再截到 T 日，结果一样
    one = book_days(m, base[:3], D[0], config=FREE, capital=100_000)
    two = book_days(m, changed[:3], D[0], config=FREE, capital=100_000)
    assert one == two
    plan = one["sim"]["plan"]
    assert [c["code"] for c in plan["candidates"]] == ["600004"] and plan["cap_tenths"] == 10
    # 计划里的候选，正是完整回测里那天选中的那一只
    assert [s["code"] for s in a["samples"] if s["event_date"] == D[2]] == ["600004"]


# ── 账本：逐日推进与重算一致 ──

def busy_panel() -> tuple[list[dict], dict]:
    stocks = {
        "600001": {1: "zt", 2: (11.2, 11.4, 10.9, 11.0), 6: "zt", 7: "zt", 8: (13.0, 13.0, 12.0, 12.2)},
        "600002": {1: "zt", 3: (11.0, 11.0, 9.95, 10.0), 9: "zb"},
        "600003": {2: "zt", 3: "yz", 4: (12.5, 13.0, 12.4, 12.9), 10: "zt"},
        "600004": {3: "zb", 5: "zt", 6: "halt", 7: (11.5, 11.6, 11.0, 11.1)},
        "600005": {4: "zt", 5: "ydt", 6: "ydt", 7: (9.0, 9.4, 8.9, 9.3), 11: "zt"},
        "300001": {5: (10, 12, 10, 12), 6: (12.5, 13.0, 12.0, 12.2, 12.0), 12: "zb"},
    }
    days = days_of(16, stocks, pools={1: {"600001": {"tags": ["机器人"]}, "600002": {"tags": ["机器人"]}}})
    a = {"tactic": hold(3, name="甲", exits=[{"type": "stop_loss", "pct": 6}, {"type": "trailing", "pct": 8}],
                        fill={"at": "open", "skip_limit_open": True, "defer_days": 1}), "lot": 2, "version": 4}
    b = {"tactic": hold(2, name="乙", stock={"mode": "all", "items": [ZB]}, fill={"at": "close", "skip_limit_open": True,
                                                                               "defer_days": 0}),
         "lot": "equal", "reserve": 2, "gate": {"mode": "all", "items": [{"ind": "zt_count", "op": "<=", "value": 5}]}}
    m = mode(a, b, max_holdings=3, max_per_theme=1, take_order="round_robin",
             tiers=[{"weight": 6, "conditions": [{"ind": "zt_count", "op": ">=", "value": 2}]}], default_tier=8,
             risk=[{"when": "close", "conditions": [{"ind": "acct_day_pnl_pct", "op": "<=", "value": -1.5}],
                    "action": "no_new", "value": 2},
                   {"when": "close", "conditions": [{"ind": "acct_drawdown_pct", "op": ">=", "value": 3}],
                    "action": "reduce_to", "value": 2}])
    return days, m


def test_book_incremental_equals_recompute_from_scratch():
    days, m = busy_panel()
    kw: dict[str, Any] = {"config": Config(commission=0.00025, slippage=0.001), "capital": 200_000}
    state = None
    seen_buy = seen_sell = False
    for k in range(2, len(days)):
        step = book_days(m, days[:k + 1], D[2], state=state, **kw)
        fresh = book_days(m, days[:k + 1], D[2], **kw)
        assert step["sim"] == fresh["sim"], f"第 {k} 天的账本对不上"
        assert step["state"] == fresh["state"], f"第 {k} 天的状态对不上"
        json.dumps(step["state"])                                 # 状态是纯 JSON
        state = step["state"]
        seen_buy |= bool(step["sim"]["buys_today"])
        seen_sell |= bool(step["sim"]["sells_today"])
        sim = step["sim"]
        assert sim["as_of"] == D[k] and sim["start"] == D[2] and sim["days"] == k - 1
        assert sim["equity"] == pytest.approx(sim["cash"] + sim["market_value"], abs=0.02)
        assert sim["total_pnl"] == pytest.approx(sim["equity"] - 200_000, abs=0.02)
    assert seen_buy and seen_sell
    # 隔几天再续也一样（状态里不存行情，引擎靠面板重新预热）
    early = book_days(m, days[:7], D[2], **kw)["state"]
    jump = book_days(m, days, D[2], state=early, **kw)
    assert jump["sim"] == book_days(m, days, D[2], **kw)["sim"]
    # 账本的资金曲线和同一区间的回测一致
    report = run_mode_days(m, days, D[2], D[15], **kw)
    assert report["curve"][-1]["equity"] == jump["sim"]["equity"] and report["funnel"]["sum_matches"]
    assert report["curve"] == jump["state"]["curve"]
    # 模式或设置变了，旧状态不能接着用
    with pytest.raises(Refused, match="对不上"):
        book_days({**m, "max_holdings": 4}, days, D[2], state=early, **kw)
    with pytest.raises(Refused, match="对不上"):
        book_days(m, days, D[2], state=early, config=kw["config"], capital=100_000)
    with pytest.raises(Refused, match="没有这一天"):
        book_days(m, days[:5], D[2], state=early, **kw)


def test_book_fields_and_next_day_plan_sell_conditions():
    path = {1: "zt", 2: (11.0, 11.8, 11.0, 11.5), 3: (11.5, 12.0, 11.4, 11.6)}
    days = days_of(8, {"600001": path, "600002": {3: "zt"}, "600003": {2: "zt", 3: "yz"}})
    t = hold(5, name="甲", exits=[{"type": "stop_loss", "pct": 5}, {"type": "take_profit", "pct": 20},
                                  {"type": "trailing", "pct": 10}, {"type": "limit_broken"}],
             fill={"at": "open", "skip_limit_open": True, "defer_days": 1}, expire_at="open")
    m = mode({"tactic": t, "lot": 2, "version": 7, "id": "abc"}, max_holdings=4)
    out = book_days(m, days[:4], D[0], config=FREE, capital=100_000)
    sim = out["sim"]
    assert sim["statement"] == STATEMENT == "历史统计不代表未来收益，不构成投资建议"
    assert (sim["as_of"], sim["start"], sim["days"], sim["initial_capital"]) == (D[3], D[0], 4, 100_000)
    h = sim["holdings"][0]
    assert (h["code"], h["buy_date"], h["buy_price"], h["shares"], h["hold_days"], h["last_price"]) == \
        ("600001", D[2], 11.0, 1800, 1, 11.6)
    assert (h["strategy_name"], h["strategy_version"], h["strategy_id"]) == ("甲（v7）", 7, "abc")
    assert h["hold_float_pct"] == pytest.approx((11.6 / 11.0 - 1) * 100, abs=0.05) and h["market_value"] == 1800 * 11.6
    assert sim["market_value"] == h["market_value"] and sim["position_pct"] == pytest.approx(h["weight_pct"])
    assert sim["day_pnl"] == pytest.approx(1800 * 0.1, abs=0.01) and sim["account"]["acct_holdings"] == 1
    assert sim["buys_today"] == [] and sim["sells_today"] == []
    # 前一天的账本里有当天的买入
    prev = book_days(m, days[:3], D[0], config=FREE, capital=100_000)["sim"]
    assert [(b["code"], b["shares"], b["price"], b["at"]) for b in prev["buys_today"]] == [("600001", 1800, 11.0, "开盘")]
    plan = sim["plan"]
    assert plan["open"] and plan["cap_tenths"] == 10 and plan["free_slots"] == 3 and plan["based_on"] == D[3]
    assert plan["cap_amount"] == sim["equity"]
    # 候选：当天新选中的 600002；600003 昨天选中、今天一字板没买进，按顺延规则排在前面再试
    cands = plan["candidates"]
    assert [(c["code"], c["deferred"], c["order"]) for c in cands] == [("600003", True, 1), ("600002", False, 2)]
    assert cands[1]["rank_by"] == "amount" and "成交额" in cands[1]["rank_text"] and cands[1]["buy_at"] == "开盘"
    assert cands[1]["planned_amount"] == pytest.approx(sim["equity"] * 0.2, abs=0.01) and cands[1]["strategy_version"] == 7
    ph = plan["holdings"][0]
    kinds = {c["type"]: c for c in ph["sell_conditions"]}
    assert ph["code"] == "600001" and ph["max_hold_days"] == 5 and ph["days_left"] == 4
    assert kinds["stop_loss"]["price"] == 10.45 and kinds["take_profit"]["price"] == 13.2
    assert kinds["trailing"]["price"] == pytest.approx(12.0 * 0.9) and "炸板卖出" in kinds["limit_broken"]["text"]
    assert ph["latest_sell_date"] == D[7] and ph["latest_sell_date_estimated"] and "开盘价" in ph["latest_sell_text"]
    # 触发价写给人看时取到真正触发的那一分：止损、移动止损向下取，止盈向上取（四舍五入会比引擎触发的价差一分）
    from backtest.tactics.portfolio import _tick_down, _tick_up
    assert _tick_down(6.91 * 0.94) == 6.49 and _tick_down(11.0 * 0.95) == 10.45 and _tick_down(10.8) == 10.8
    assert _tick_up(12.34 * 1.07) == 13.21 and _tick_up(11.0 * 1.2) == 13.2
    # 断板卖出的战法：买入当天封住涨停才留得下来，计划里写明断板怎么卖；到期日当天写「已到最长持有期」
    board = days_of(6, {"600001": {1: "zt", 2: "zt", 3: "zt"}})
    bm = mode({"tactic": hold(1, exits=[{"type": "board_break", "when": "observe"}]), "lot": 2})
    bp = book_days(bm, board[:3], D[0], config=FREE, capital=100_000)["sim"]["plan"]["holdings"][0]
    assert [c["text"] for c in bp["sell_conditions"]] == ["断板卖出：收盘没涨停，次日开盘卖"]
    assert bp["days_left"] == 1 and bp["latest_sell_date"] == D[3]
    gone = book_days(bm, board[:4], D[0], config=FREE, capital=100_000)["sim"]
    assert gone["holdings"] == [] and gone["sells_today"][0]["reason"] == "到期卖出"


def test_plan_candidates_carry_signal_day_facts_and_checks():
    # 600003 在 D[2] 首板入选、D[3] 一字买不进顺延：读数仍是 D[2] 的（首板、+10%），不是 D[3] 的 2 连板
    days = days_of(8, {"600002": {3: "zt"}, "600003": {2: "zt", 3: "yz"}})
    t = hold(5, name="甲", stock={"mode": "any", "items": [ZT, {"ind": "turnover", "op": "<", "value": 5},
                                                         {"ind": "ret_n", "param": 20, "op": "<=", "value": 30}]},
             fill={"at": "open", "skip_limit_open": True, "defer_days": 1})
    m = mode({"tactic": t, "lot": 2})
    out = book_days(m, days[:4], D[0], config=FREE, capital=100_000)
    cands = {c["code"]: c for c in out["sim"]["plan"]["candidates"]}
    old, new = cands["600003"], cands["600002"]
    assert old["deferred"] and old["event_date"] == D[2] and new["event_date"] == D[3]
    for c in (old, new):
        facts = dict((f["label"], f["text"]) for f in c["facts"])
        # 测试面板没有换手、流通市值，也只有 4 天（没有 20 天前的收盘）：取不到的项不列，不写成 0
        assert list(facts) == ["连板", "当天涨幅", "成交额"]
        assert facts["连板"] == "首板" and facts["当天涨幅"] == "+10.00%" and facts["成交额"].endswith(" 亿")
        assert [x["text"] for x in c["checks"]] == ["收盘涨停：是", "换手率 < 5%", "近 20 日涨幅 ≤ 30%"]
        assert [x["reading"] for x in c["checks"]] == ["是", "缺数据", "缺数据"]
    # 样本记录里的读数不进报告，账本状态里只留还在等的候选的读数
    state = json.dumps(out["state"], ensure_ascii=False)
    assert state.count('"_facts"') == len(out["sim"]["plan"]["candidates"])


def test_plan_says_why_not_opening_and_marks_forced_sells():
    stocks = {"600001": {1: "zt", 3: (11.0, 11.0, 10.0, 10.0)}, "600002": {3: "zt"}}
    days = days_of(7, stocks)
    rule = {"when": "close", "conditions": [{"ind": "acct_day_pnl_pct", "op": "<=", "value": -1}], "action": "clear_all"}
    m = mode({"tactic": hold(8), "lot": 5}, risk=[rule])
    sim = book_days(m, days[:4], D[0], config=FREE, capital=100_000)["sim"]
    plan = sim["plan"]
    assert not plan["open"] and "风控 1 触发" in plan["open_reason"] and plan["risk_triggered"][0]["sell"] == ["600001"]
    assert plan["slots_freed_if_planned_sells_fill"] == 1
    first = plan["holdings"][0]["sell_conditions"][0]
    assert first["type"] == "pending" and "风控清仓" in first["text"]
    assert [c["planned_amount"] for c in plan["candidates"]] == [0.0]
    after = book_days(m, days[:5], D[0], config=FREE, capital=100_000)["sim"]
    assert [(s["code"], s["reason"], s["at"]) for s in after["sells_today"]] == [("600001", "风控清仓", "开盘")]
    assert [(s["code"], s["status"]) for s in after["skipped_today"]] == [("600002", "no_open")]
    assert after["holdings"] == [] and after["plan"]["open"]
    zero = book_days(mode(default_tier=0), days[:3], D[0], config=FREE, capital=100_000)["sim"]["plan"]
    assert not zero["open"] and "0 成" in zero["open_reason"]


# ── 落盘的面板 + CLI ──

def install(root: Any, days: list[dict]) -> None:
    for day in days:
        panel.write_day(day, root)
    panel.rederive(root=root)


def test_cli_mode_actions_on_disk_panel(tmp_path, monkeypatch):
    days, m = busy_panel()
    install(tmp_path, days)
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    today = date.fromisoformat(D[20])
    ok = cli.handle({"action": "mode_validate", "mode": m})["result"]
    assert ok["valid"] and ok["rules_text"][0].startswith("【战法 1】甲（v4）") and ok["mode"]["strategies"][1]["lot"] == "equal"
    assert ok["statement"] == STATEMENT
    bad = cli.handle({"action": "mode_validate", "mode": {**m, "max_holdings": 0}})["result"]
    assert not bad["valid"] and bad["errors"][0]["path"] == "max_holdings"
    report = run_mode({"mode": m, "range": {"start": D[2], "end": D[15]}}, root=tmp_path, today=today)
    assert report["header"]["range"]["start"] == D[2] and report["header"]["costs"]["capital"] == 200_000
    assert report["header"]["ran_at"][-6] in "+-" and report["statement"] == STATEMENT and report["disclosures"][0].startswith(STATEMENT)
    assert report["funnel"]["sum_matches"] and report["capital"]["pnl_matches"] and report["mode"]["name"] == "测试模式"
    out = cli.handle({"action": "mode_run", "mode": m, "range": {"start": D[2], "end": D[15]}, "capital": 50_000})
    assert out["ok"] and out["result"]["capital"]["initial"] == 50_000
    refused = cli.handle({"action": "mode_run", "mode": {"name": "x"}, "range": {"months": 3}})
    assert refused["ok"] is False and "至少要有一条战法" in refused["refused"]["reason"]
    book = cli.handle({"action": "mode_book", "mode": m, "start": D[2]})
    assert book["ok"], book
    res = book["result"]
    assert res["statement"] == STATEMENT and res["sim"]["as_of"] == D[15] and res["sim"]["statement"] == STATEMENT
    assert res["sim"]["equity"] == report["curve"][-1]["equity"] and res["state"]["as_of"] == D[15]
    # 接着算：先算到第 9 天，带着状态算到最后，和一次算到底一样
    part = mode_book({"mode": m, "start": D[2], "as_of": D[9]}, root=tmp_path, today=today)
    assert part["sim"]["as_of"] == D[9]
    rest = mode_book({"mode": m, "start": D[2], "state": part["state"]}, root=tmp_path, today=today)
    for key in ("computed_at",):
        rest["sim"].pop(key), res["sim"].pop(key)
    assert rest["sim"] == res["sim"]
    # 开始记账日早于面板：从面板第一天记起并说明；周末截至日落到前一个交易日
    early = mode_book({"mode": m, "start": "2026-01-05", "as_of": "2026-03-08"}, root=tmp_path, today=today)
    assert early["sim"]["start"] == D[0] and early["sim"]["as_of"] == D[4] and len(early["sim"]["notes"]) == 2
    again = mode_book({"mode": m, "start": "2026-01-05", "state": early["state"]}, root=tmp_path, today=today)
    assert again["sim"]["as_of"] == D[15] and again["sim"]["start"] == D[0]
    for req, word in (({"start": "2027-01-01"}, "未来"), ({"start": "bad"}, "YYYY-MM-DD"), ({"start": D[2], "state": 1}, "state")):
        got = cli.handle({"action": "mode_book", "mode": m, **req})
        assert got["ok"] is False and word in got["refused"]["reason"]
    with pytest.raises(Refused, match="还没有算好的行情"):
        mode_book({"mode": m, "start": D[18]}, root=tmp_path, today=today)


def test_portfolio_risk_timeline():
    """同一配置、同一日线，仅改变当天 14:00 的一分钟线。11:01 的买入不应变化。"""
    from backtest.tests.test_tactics_phase3 import FILL, bars, build, buy_group_tactic, cond, mode, run
    a, b = "600001", "600002"
    stocks = {**FILL, a: {1: "zt", 3: (11., 11., 10., 11.)}, b: {2: "zt"}}
    risk = [
        {"when": "intraday", "at": 1000, "conditions": [cond("acct_holdings", ">=", 1)],
         "action": "reduce_to", "value": 8},
        {"when": "intraday", "at": 1400, "conditions": [cond("acct_day_pnl_pct", "<=", -1)],
         "action": "no_new", "value": 1},
    ]
    t = buy_group_tactic([[cond("i_time", ">=", 1100)]], fill={"at": "intraday", "skip_limit_open": True, "defer_days": 0})
    m = mode({"tactic": t, "lot": 2}, risk=risk)
    assert not validate_mode(m), validate_mode(m)

    def day_bars(price_at_1400=11., low_at_1430=11.):
        minutes = [*range(571, 691), *range(781, 901)]
        points = [(n // 60 * 100 + n % 60, 11.) for n in minutes]
        return bars([(k, {1400: price_at_1400, 1430: low_at_1430}.get(k, value)) for k, value in points])

    variants = []
    for px in (11., 10.):
        minute = {2: {a: day_bars()}, 3: {a: day_bars(px, 10.), b: day_bars()}}
        out = run(build(7, stocks, minute=minute), m)
        sample = next(row for row in out["samples"] if row["code"] == b)
        variants.append({"A在14点的价格": px, "B成交时刻": sample.get("buy_time"),
                         "B状态": sample["status"], "风控触发": [r["at"] for r in out["risk_log"]]})
    assert [r["B成交时刻"] for r in variants] == [1101, 1101]
    assert variants[0]["风控触发"] != variants[1]["风控触发"]


def test_rolling_portfolio_peak_preserves_sell_date():
    """按 mode_book 的滚动预热窗口推进。全量重算的结算与逐日续算应完全一致。"""
    from backtest.tactics.engine import WARMUP_DAYS
    from backtest.tests.test_tactics_phase3 import cond
    signal = WARMUP_DAYS + 10
    buy = signal + 1
    days = days_of(buy + 4, {"600001": {signal: "zt"}})
    start = days[0]["date"]
    exit_rule = {"type": "custom", "items": [cond("hold_no_high_days", ">=", 2)], "when": "observe"}
    m = mode({"tactic": hold(7, exits=[exit_rule]), "lot": 2})
    assert not validate_mode(m), validate_mode(m)
    state = book_days(m, days[:buy + 1], start)["state"]

    def snapshot(out):
        sim = out["sim"]
        return {"未创新高天数": [s["hold_no_high_days"] for s in sim["holdings"]],
                "卖出": [s["reason"] for s in sim["sells_today"]],
                "现金": sim["cash"], "总资产": sim["equity"]}

    rows = []
    for n in range(buy + 1, buy + 4):
        restart = max(0, (n - 1) - WARMUP_DAYS)
        inc = book_days(m, days[restart:n + 1], start, state=state)
        state = inc["state"]
        fresh = book_days(m, days[:n + 1], start)
        rows.append({"交易日索引": n, "续算": snapshot(inc), "重算": snapshot(fresh)})
    expected = bool(rows[-1]["重算"]["卖出"])
    assert expected and all(r["续算"] == r["重算"] for r in rows)


def test_liquidity_uses_prior_turnover_and_cost_stress_excludes_tail():
    assert validate_mode(mode(max_turnover_pct=0))
    assert validate_mode(mode(max_turnover_pct=101))
    days = days_of(8, {"600001": {1: "zt"}})
    def set_amount(index, amt):
        row = next(r for r in days[index]["rows"] if r[0] == "600001")
        row[days[index]["cols"].index("amt")] = amt
    set_amount(1, 1_000_000)
    set_amount(2, 99)
    r = run(days, mode(max_turnover_pct=1), end=3)
    row = r["samples"][0]
    assert row["capacity_limited"] and row["shares"] == 900
    assert row["prior_amount"] == 1_000_000
    stress = r["execution_stress"]
    assert stress["gross"] == 9900 and stress["fees"] == row["buy_tax"]
    assert stress["slippage"][1]["drag"] == 9.9
    assert [b["over"] for b in stress["scale"]] == [0, 1, 1]
    assert stress["max_ratio"] == .99 and stress["limited"] == 1
    set_amount(1, 0)
    missing = run(days, mode(max_turnover_pct=1))
    assert missing["samples"][0]["status"] == "no_quota"
    assert "成交额" in missing["samples"][0]["status_label"]
    assert missing["execution_stress"]["max_ratio"] is None
    assert run(days, mode())["samples"][0]["shares"] == 1800


def test_250_daily_restores_match_uninterrupted_simulator_and_duplicate_batch():
    from backtest.tactics.engine import WARMUP_DAYS
    from backtest.tactics.portfolio import Simulator, checked_mode
    stocks: dict[str, dict[int, Any]] = {"600001": {n: "zt" for n in range(1, 250, 17)},
              "600002": {n: "zt" for n in range(3, 250, 19)}}
    for n in range(4, 250, 17):
        stocks["600001"][n] = "halt"
    stocks["600001"][3] = (5.25, 5.25, 5.25, 5.25, 5.25)
    days = days_of(250, stocks)
    days[3]["xdiv"] = {"600001": [5.0, 10.0, 0.0, 0.0]}
    m = mode({"tactic": hold(5), "lot": 1}, max_turnover_pct=0.3)
    baseline = Simulator(checked_mode(m), Config(), None, 100_000)
    state = None
    start = days[0]["date"]
    for i, day in enumerate(columnar.as_light(days)):
        baseline.step(day)
        window = days[max(0, i - WARMUP_DAYS - 1):i + 1]
        out = book_days(m, window, start, state=state, capital=100_000)
        assert out["sim"] == baseline.book(), i
        assert out["steps"] == [baseline.day_summary()], i
        if i in (4, 151, 249):
            assert book_days(m, window, start, state=state, capital=100_000) == out
            duplicate = book_days(m, window, start, state=out["state"], capital=100_000)
            assert duplicate["steps"] == []
            assert duplicate["sim"] == out["sim"]
        state = out["state"]
    assert baseline.book()["dividends_total"] > 0


def test_intraday_missing_minutes_block_new_at_close_and_appear_in_daily_step():
    from backtest.tests.test_tactics_phase3 import cond
    days = days_of(4, {"600001": {1: "zt"}, "600002": {2: "zt"}})
    m = mode({"tactic": hold(3, fill={"at": "close", "skip_limit_open": True, "defer_days": 0}), "lot": 1},
             risk=[{"when": "intraday", "at": at, "conditions": [cond("acct_day_pnl_pct", "<=", -5)],
                    "action": "no_new", "value": 1} for at in (1000, 1400)])
    out = book_days(m, days, D[0])
    assert [event["action"] for event in out["steps"][-1]["risk_triggered"]] == ["unverified", "unverified"]
    assert out["state"]["missing_days"]["risk"] == 1
    assert out["sim"]["skipped_today"][0]["status"] == "no_open"


def test_unknown_gate_and_close_risk_cannot_clear_a_new_position():
    days = days_of(7, {"600001": {1: "zt"}})
    days[1]["market"]["zt_count"] = None
    condition = {"ind": "zt_count", "op": ">=", "value": 1000}
    enforce = mode(open_gate={"rules": [condition], "enforce": True})
    sim = book_days(enforce, days[:2], D[0])["sim"]
    assert sim["plan"]["open_gate"]["unknown"] and not sim["plan"]["open"]
    assert sim["plan"]["risk_triggered"][0]["action"] == "unverified"
    assert run(days, enforce)["samples"][0]["status"] == "no_open"
    assert run(days, mode(open_gate={"rules": [condition], "enforce": False}))["samples"][0]["status"] == "counted"
    risk = mode(risk=[{"when": "close", "conditions": [condition], "action": "no_new", "value": 1}])
    result = run(days, risk)
    assert result["samples"][0]["status"] == "no_open"
    assert result["risk_log"][0]["action"] == "unverified"
    assert result["position_impact"]["risk_triggered"] == 0

def test_isolated_contrast_retains_original(tmp_path, monkeypatch):
    days, mode = busy_panel()
    install(tmp_path, days)
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    req = {"mode": {**mode, "max_turnover_pct": 0.00001}, "range": {"start": D[2], "end": D[15]}}
    base = run_mode(req, root=tmp_path, today=date.fromisoformat(D[20]))
    for axis in ("slots", "theme", "picks", "liquidity"):
        out = run_mode(dict(req, contrast=axis), root=tmp_path, today=date.fromisoformat(D[20]))
        assert base["curve"] == out["curve"] and out["capital"] == base["capital"]
        assert out["contrast"]["changed"] == sum("alternate" in r for r in out["samples"])
    assert out["contrast"]["first"] and out["contrast"]["changed"] > 0
    reference = run_mode(dict(req, mode=mode), root=tmp_path, today=date.fromisoformat(D[20]))
    assert out["contrast"]["total"] == reference["capital"]["total_return_pct"]


def test_recent_plan_snapshots_are_as_of_that_day_and_explain_empty_signals():
    stock = {"600011": {1: "zt", 3: "zt"}}
    days = days_of(6, stock)
    timing = {"mode": "all", "items": [{"ind": "zt_count", "op": ">=", "value": 1}]}
    m = mode({"tactic": hold(timing=timing)})
    batch = book_days(m, days, D[0], recent=4)
    assert len(batch["recent"]) == 3
    for i, snapshot in enumerate(batch["recent"], 2):
        assert book_days(m, days[:i + 1], D[0])["sim"] == snapshot
        row = snapshot["plan"]["screening"][0]
        if i == 3:
            assert row["taken"] == 1 and not row["reason"]
        else:
            assert "择时未通过" in row["reason"] and "实际 0" in row["reason"] and row["taken"] == 0
