"""涨停分档排序。全部使用合成交易日，覆盖向量、少量候选、按日反查和历史回测。"""
from __future__ import annotations

from datetime import date

from backtest.tactics import ast, columnar, panel
from backtest.tactics.engine import Engine
from backtest.tactics.portfolio import book_days
from backtest.tactics.report import run_days
from backtest.tactics.today import today_picks
from backtest.tests.test_tactics_support import business_days, make_days, tactic

RANK = {"by": "amount", "dir": "desc", "top": 6, "skip_prev_selected": False, "limit_tiers": True}
STOCK = {"mode": "all", "items": [{"ind": "pct", "op": ">", "value": -50}]}
DAYS = business_days(8)
PICKS = ["688001", "300001", "300002", "600002", "600001", "920001"]


def mixed_days():
    stocks = {
        "688001": {2: (10, 12, 10, 12)}, "300001": {2: (10, 12, 10, 12)},
        "300002": {2: (10, 12, 10, 12)}, "600001": {2: "zt"}, "600002": {2: "zt"},
        "920001": {2: (10, 13, 10, 13)}, "300004": {2: (10, 12, 10, 11.9)},
        "600003": {2: (10, 10.5, 10, 10.5)}, "600004": {}, "600005": {},
    }
    amounts = {"688001": 2e8, "600002": 6e8, "600001": 5e8, "300004": 30e8, "600003": 40e8}
    return make_days(6, stocks, amounts=amounts, names={"600003": "ST样例"})


def test_tier_validation_and_rendering():
    assert ast.validate(tactic(rank=RANK)) == []
    line = next(s for s in ast.render_text(tactic(rank=RANK)) if "每天取前几只" in s)
    assert "先 20% 涨停，再 10% 涨停" in line and "档内按成交额降序，其他按涨幅降序" in line
    assert "limit_tiers" not in ast.normalize(tactic())["rank"]
    assert ast.rank_label(ast.normalize(tactic())["rank"]) == "按「成交额」从大到小"
    for override in [{"limit_tiers": 1}, {"limit_tiers": "true"}, {"dir": "asc"}, {"by": "pct"}]:
        assert any(e["path"] == "rank.limit_tiers" for e in ast.validate(tactic(rank={**RANK, **override})))


def test_tier_vector_scalar_ties_and_other_limits():
    engine = Engine(ast.normalize(tactic(stock=STOCK, rank=RANK)))
    for day in columnar.as_light(mixed_days()[:3]):
        ctx = engine._ingest(day)
    expected = PICKS + ["300004", "600003", "600004", "600005"]
    combined, missing = engine.rank_candidates(reversed(list(ctx.rows)))
    assert not missing and [code for code, _ in combined] == expected
    assert engine.ranked(reversed(expected[:8])) == combined[:8]
    assert engine.rank_reading("688001") == ("amount", 2.0, "20%涨停")
    assert engine.rank_reading("600002") == ("amount", 6.0, "10%涨停")
    assert engine.rank_reading("920001")[::2] == ("pct", "其他")
    assert engine.rank_reading("300004")[::2] == ("pct", "其他")  # 盘中触板，未封住
    assert engine.rank_reading("600003")[::2] == ("pct", "其他")  # 5% 涨停
    # 旧规则按单指标升降序，不会随新开关改变。
    generic = Engine(ast.normalize(tactic(stock=STOCK, rank={**RANK, "limit_tiers": False, "dir": "asc"})))
    for day in columnar.as_light(mixed_days()[:3]):
        ctx = generic._ingest(day)
    assert generic.ranked(ctx.rows)[-1] == ("600003", 40.0)
    assert generic.rank_reading("600003") == ("amount", 40.0, "")


def test_tier_screen_report_and_reverse_lookup(tmp_path):
    days = mixed_days()
    for day in days:
        panel.write_day(day, tmp_path)
    panel.rederive(root=tmp_path)
    t = tactic(stock=STOCK, rank=RANK)
    today = today_picks({"tactic": t, "date": DAYS[2], "explain_code": "300004"}, root=tmp_path, today=date.fromisoformat(DAYS[-1]))
    assert [p["code"] for p in today["picks"]] == PICKS
    assert today["picks"][0]["rank_shown"] == "20%涨停 · 2 亿元"
    assert today["picks"][0]["rank_text"] == "分档第 1 名"
    assert "涨停分档" in today["rank"]["text"]
    assert today["picks"][-1]["rank_shown"] == "其他 · 30%"
    assert today["rank_cut"][0]["rank_shown"] == today["explain"]["rank_shown"] == "其他 · 19%"
    assert today["explain"]["rank"] == 7 and "涨停分档" in today["explain"]["reason"]
    report = run_days(t, days, DAYS[2], DAYS[2])
    assert [s["code"] for s in sorted(report["samples"], key=lambda r: r["rank"])] == PICKS


def test_mode_plan_preserves_actual_tier_units():
    mode = {"name": "分档验证", "strategies": [{"tactic": tactic(rank=RANK, stock=STOCK), "lot": 1}],
            "default_tier": 10, "max_holdings": 6, "max_per_stock": 10, "pick_cap": 10}
    plan = book_days(mode, mixed_days()[:3], DAYS[2], capital=100_000)["sim"]["plan"]
    rows = plan["candidates"]
    assert [r["code"] for r in rows] == PICKS
    assert rows[0]["rank_by"] == "amount" and rows[0]["rank_value"] == 2.0 and "20%涨停" in rows[0]["rank_text"]
    assert rows[-1]["rank_by"] == "pct" and rows[-1]["rank_value"] == 30.0


def test_ranked_dedup_uses_tiers_and_historical_limit_price():
    # 低价股涨停按分取整，收盘涨幅不必刚好等于 20%。
    rows = {"300001": {1: (1.02, 1.22, 1.02, 1.22, 1.02)}, "600001": {1: "zt"}}
    days = make_days(3, rows, amounts={"600001": 20e8})
    engine = Engine(ast.normalize(tactic(stock=STOCK, rank={**RANK, "dedupe": "ranked", "top": 1})))
    for i, day in enumerate(columnar.as_light(days)):
        engine.feed(day, ["warm", "seed", "select"][i])
        if i == 1:
            assert engine.prev_passed == {"300001"}
    assert [s.code for s in engine.samples] == ["600001"]
    assert engine.funnel["consecutive"] == 1


def test_unknown_tier_readings_never_fill_quota():
    # 两档成交额及兜底涨幅都受行情起点约束，缺失时不能借股票代码或 0 补足名额。
    engine = Engine(ast.normalize(tactic(rank=RANK)), starts={"daily": None})
    for day in columnar.as_light(mixed_days()[:3]):
        ctx = engine._ingest(day)
    for codes in [list(ctx.rows), ["688001", "600001", "600004"]]:
        valid, missing = engine.rank_candidates(codes)
        assert valid == [] and set(missing) == set(codes)
