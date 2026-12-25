"""逐日与逐分钟的可用性反例。全部行情和截面均在隔离环境内构造。"""
from __future__ import annotations

import pytest

from backtest.tactics.columnar import as_light
from backtest.tactics import ast, cli, extras, gate, intraday, panel, report
from backtest.tactics.engine import Engine
from backtest.tactics.portfolio import run_mode
from backtest.tactics.sources import store, themes, valuation
from backtest.tactics.today import today_picks
from backtest.tests.test_tactics_phase3 import D, FILL, FREE, bars, build, members, mode
from backtest.tests.test_tactics_support import make_days, tactic
from backtest.tests.test_tactics_today import TODAY, on_disk

A, B, C = "600001", "600002", "600003"


def run(rule, days, start=1, end=1, ratio=0):
    assert not ast.validate(rule)
    return report.run_days(rule, days, D[start], D[end], config=FREE, oos_ratio=ratio)


def test_morning_theme_rank_does_not_see_1455_and_no_intraday_benchmark():
    rule = tactic(buy_groups=[{"items": [{"ind": "i_theme_rank", "op": "<=", "value": 1}]}])
    for late in (B, C):
        b, c = (12.1, 10.8) if late == B else (11.5, 12.1)
        minute = {A: bars([(931, 11.1), (932, 11.1), (1455, 11.1)]),
                  B: bars([(931, 11.5), (932, 11.5), (1455, b)]),
                  C: bars([(931, 10.8), (932, 10.8), (1455, c)])}
        days = build(5, {**FILL, A: {1: "zt", 2: (11.1, 11.1, 11.1, 11.1)},
                         B: {0: "zt", 2: (11.5, b, 11.5, b)}, C: {0: "zt", 2: (10.8, c, 10.8, c)}},
                     member=members(甲=[A, B], 乙=[A, C]), minute={2: minute})
        s = run(rule, days)["samples"][0]
        assert (s["theme"], s["signal_time"], s["buy_time"], s["excess_pct"]) == ("乙", 931, 932, None)
        del minute[C]
        assert run(rule, days)["samples"][0]["status"] == "no_minute"


def test_missing_peer_is_unknown_and_flat_rank_is_not_missing():
    mine = intraday.Minute(bars([(931, 9.9)]), 10, 11)
    flat = intraday.Minute(bars([(931, 10)]), 10, 11)
    assert intraday.rank_at(mine, 0, [flat, mine]) == 2
    assert intraday.rank_at(mine, 0, []) is None
    rule = tactic(buy_groups=[{"items": [{"ind": "i_mkt_rank", "op": "<=", "value": 1}]}])
    for late in (10.6, 11):
        days = build(5, {**FILL, A: {1: "zt"}, B: {2: (10.6, late, 10.6, late)}},
                     minute={2: {A: bars([(931, 11.1), (932, 11.1)]), B: bars([(931, 10.6), (1455, late)])}})
        assert run(rule, days)["samples"][0]["status"] == "no_minute"


@pytest.mark.parametrize("early,price,stamp", [(True, 10.45, 932), (False, 11.1, 936)])
def test_first_executable_exit_is_not_hardcoded(early, price, stamp):
    tape = [(931, 11), (932, 11, 11, 10.4 if early else 11, 10.4 if early else 11),
            (934, 11.5), (935, 10.9), (936, 11.1), (1455, 11.1, 11.1, 10.9 if early else 10.4, 10.9)]
    days = build(5, {**FILL, A: {1: "zt", 3: (11, 11.5, 10.4, 10.9)}}, minute={3: {A: bars(tape)}})
    rule = tactic(hold_days=[5], default_hold=5,
                  exits=[{"type": "stop_loss", "pct": 5}, {"type": "below_vwap", "pct": 0, "after": 935}])
    s = run(rule, days)["samples"][0]
    assert (s["sell_price"], s["sell_time"], s["excess_pct"]) == (price, stamp, None)


def test_same_bar_conflict_and_unambiguous_open():
    rule = tactic(exits=[{"type": "take_profit", "pct": 5}, {"type": "stop_loss", "pct": 5}])
    days = build(5, {**FILL, A: {1: "zt", 3: (11, 11.6, 10.4, 11)}})
    out = run(rule, days)
    assert out["audit"]["ambiguous"] == 1 and out["samples"][0]["sell_price"] == 10.45
    days[3]["minute"] = {A: bars([(931, 11, 11.6, 10.4, 11)])}
    assert run(rule, days)["audit"]["ambiguous"] == 1
    days[3]["minute"] = {A: bars([(931, 11, 11.6, 11, 11.6), (945, 11.6, 11.6, 10.4, 11)])}
    out = run(rule, days)
    assert out["audit"]["ambiguous"] == 0 and out["samples"][0]["sell_price"] == 11.55


def test_dedupe_and_any_code_explanation_use_same_rank_as_report(tmp_path):
    on_disk(tmp_path, 6, {A: {2: "zt", 3: "zt"}, B: {2: "zt", 3: "zt"}, C: {3: "zt"}},
            amounts={A: 5e8, B: 4e8, C: 3e8})
    for dedupe, chosen in (("passed", C), ("ranked", B), ("none", A)):
        t = tactic(rank={"by": "amount", "top": 1, "dir": "desc", "dedupe": dedupe})
        actual = today_picks({"tactic": t, "date": D[3], "explain_code": B}, root=tmp_path, today=TODAY)
        assert actual["picks"][0]["code"] == chosen
        assert actual["rank"]["dedupe"] == dedupe
        assert actual["explain"]["status"] == {"none": "排名落选", "ranked": "入选", "passed": "去重"}[dedupe]
        assert all(a["passed"] == b["input"] for a, b in zip(actual["stages"], actual["stages"][1:]))
        result = report.run_backtest({"tactic": t, "range": {"start": D[3], "end": D[3]}}, root=tmp_path, today=TODAY)
        assert [(s["code"], s["rank"]) for s in result["samples"]] == [(chosen, 1)]
    missing = today_picks({"tactic": t, "date": D[3], "explain_code": "123456"}, root=tmp_path, today=TODAY)
    assert missing["explain"]["status"] == "无行情"
    with pytest.raises(report.Refused):
        today_picks({"tactic": t, "explain_code": "bad"}, root=tmp_path, today=TODAY)


def test_missing_rank_never_falls_back_to_code(tmp_path):
    on_disk(tmp_path, 5, {A: {2: "zt"}, B: {2: "zt"}})
    t = tactic(rank={"by": "seal_fund", "top": 1, "dir": "desc", "dedupe": "none"})
    result = report.run_backtest({"tactic": t, "range": {"start": D[2], "end": D[2]}}, root=tmp_path, today=TODAY)
    assert result["samples"] == [] and result["funnel"]["sum_matches"]
    assert result["audit"]["rank_missing"] == 2
    assert any("数据缺口" in n for n in result["header"]["notes"])
    actual = today_picks({"tactic": t, "date": D[2], "explain_code": A}, root=tmp_path, today=TODAY)
    assert actual["picks"] == [] and actual["counts"]["missing"] == 2
    assert actual["explain"]["status"] == "排序缺数据"
    assert actual["missing"][0]["conditions"][0]["section"] == "排序"


def test_unknown_gate_never_gives_low_risk():
    result = gate.evaluate(dict(sh_index_pct=1, up_ratio=40, zt_premium=-2, zb_rate=41, promote_rate=None))
    assert result["long_short"]["verdict"] is None
    result = gate.evaluate(dict(sh_index_pct=1, up_ratio=90, zt_premium=5, zb_rate=5,
                                promote_rate=70, zt_count=120, dt_count=1, main_zt_count=12, sh_ma20_dist=5))
    assert result["unknown"] and result["risk"] is None and result["score"]["value"] is None


def test_historical_reference_cannot_come_from_future(monkeypatch):
    before = valuation.Valuation(days=[D[1], D[6]])
    assert before.basis(D[0]) is None and before.basis(D[4]) == D[1]
    monkeypatch.setattr(themes, "snapshot_days", lambda root: [D[6]])
    assert themes.membership(D[4]) is None
    raw = {"hs300": {"as_of": D[1], "fetched_at": D[4], "codes": {A}}}
    ref = extras.Extra(indexes=raw)
    assert ref.value("index_member", A, D[3], {}, ["hs300"]) is None
    assert ref.value("index_member", A, D[5], {}, ["hs300"]) == ["hs300"]


def test_training_does_not_depend_on_post_boundary_exit():
    training = []
    for final in (10.45, 11.55):
        stocks = {f"6000{i:02d}": {1: "zt", 3: (11, max(final, 11), min(final, 11), final)} for i in range(1, 21)}
        rule = tactic(rank={"by": "amount", "dir": "desc", "top": 20, "skip_prev_selected": True})
        out = run(rule, build(4, {**FILL, **stocks}), 0, 3, 0.5)
        training.append(out["split"]["in_sample"])
        assert out["audit"]["cross_boundary"] == 20
    assert training[0] == training[1] and training[0]["stats"]["n"] == 0


def test_stress_and_paired_controls_are_deterministic():
    stocks = {f"6000{i:02d}": {1: "zt", 3: (11, 11.5, 10.5, 11.5 if i <= 20 else 10.5)} for i in range(1, 41)}
    days = build(6, stocks)
    for row in days[1]["rows"]:
        row[days[1]["cols"].index("fs")] = 20000
    rule = tactic(rank={"by": "amount", "dir": "desc", "top": 20, "skip_prev_selected": True})
    out = run(rule, days)
    audit = out["audit"]
    assert audit == run(rule, days)["audit"]
    assert audit["fill_pct"] == 100
    assert audit["execution"] == "strict" and audit["stock_count"] == 20
    assert len(audit["stress"]) == 5 and audit["stress"][0]["avg_pct"] > audit["stress"][1]["avg_pct"]
    assert all(x["n"] == 20 and x["diff_pct"] > 0 for x in audit["controls"])
    peers = [s["controls"]["matched"]["code"] for s in out["samples"]]
    assert len(set(peers)) == 20 and not set(peers).intersection(s["code"] for s in out["samples"])


def test_overlapping_theme_uses_qualifying_tag():
    days = build(5, {**FILL, A: {1: "zt"}, B: {1: "zt"}, C: {}}, member=members(甲=[A, B], 乙=[A, C]))
    rule = tactic(scope="theme", theme={"mode": "all", "items": [{"ind": "theme_zt_count", "op": "<=", "value": 1}]})
    e = Engine(ast.normalize(rule), FREE)
    for day in as_light(days[:2]):
        e.feed(day, "select")
    assert e.primary(e.recent[-1], A) == "甲"
    assert [(s.code, s.theme) for s in e.samples] == [(A, "乙")]


def test_as_of_blocks_post_window_fills_controls_and_future_dates(tmp_path):
    on_disk(tmp_path, 6, {A: {1: "zt", 3: (11, 11.5, 10.8, 11.5)}})
    req = {"tactic": tactic(), "range": {"start": D[0], "end": D[1]}}
    full = report.run_backtest(req, root=tmp_path, today=TODAY)
    assert full["samples"][0]["status"] == "counted"
    frozen = report.run_backtest({**req, "as_of": D[1]}, root=tmp_path, today=TODAY)
    assert frozen["header"]["data_as_of"] == D[1]
    assert frozen["samples"][0]["status"] == "no_buy_data" and frozen["audit"]["fill_pct"] is None
    assert all(not item["n"] for item in frozen["audit"]["stress"])
    partial = report.run_backtest({**req, "as_of": D[2]}, root=tmp_path, today=TODAY)
    assert partial["samples"][0]["status"] == "holding"
    assert partial["samples"][0]["float_as_of"] == D[2]
    assert today_picks({"tactic": tactic(), "as_of": D[1]}, root=tmp_path, today=TODAY)["date"] == D[1]
    for bad in ("2099-01-01", "2026-13-01", "20260304", 42):
        with pytest.raises(report.Refused):
            report.run_backtest({**req, "as_of": bad}, root=tmp_path, today=TODAY)


def test_lunch_break_is_not_one_timestamp():
    mine = intraday.Minute(bars([(1130, 10.1), (1300, 10.1)]), 10, 11)
    other = intraday.Minute(bars([(1130, 10), (1300, 10.5)]), 10, 11)
    assert intraday.rank_at(mine, 0, [mine, other]) == 1
    assert intraday.rank_at(mine, 1, [mine, other]) == 2


def test_offline_probe_shares_daily_load_and_redacts_details(tmp_path, monkeypatch):
    import json
    from backtest.tactics import probe
    # 保护阈值由单独 CLI 执行时监控，测试进程可能已跑过其他大型用例。
    monkeypatch.setattr(probe, "_rss", lambda: 90.0)
    assert not probe.probe(tmp_path)["ok"]
    on_disk(tmp_path, 8, {A: {5: "zt"}, B: {7: "zt"}})
    seen = []
    source = report.stream_days

    def capture(*args, **kwargs):
        for d in source(*args, **kwargs):
            seen.append(d["date"])
            yield d

    monkeypatch.setattr(report, "stream_days", capture)
    result = probe.probe(tmp_path)
    assert seen == D[:8] and result["loaded_days"] == len(seen)
    assert result["execution"] == "strict_daily" and result["minute_paths"] is False
    minute = {"wujiang_breakout", "wujiang_halfway_v2"}
    assert set(result["skipped"]) == minute
    assert "分钟" in result["skipped"]["wujiang_breakout"]
    daily = {p["id"] for p in cli.presets()["presets"]} - minute
    assert set(result["presets"]) == daily
    assert result["ordered_matches"] == len(daily)
    text = json.dumps(result, ensure_ascii=False)
    assert "股票001" not in text and str(tmp_path) not in text
    monkeypatch.setattr(probe, "_rss", lambda: 340.0)
    guarded = probe.probe(tmp_path)
    assert not guarded["ok"] and "内存" in guarded["reason"]


def test_daily_probe_never_counts_a_minute_exit_as_verified(tmp_path, monkeypatch):
    import json
    from backtest.tactics import probe
    monkeypatch.setattr(probe, "_rss", lambda: 90.0)
    monkeypatch.setattr(probe, "__file__", str(tmp_path / "probe.py"))
    on_disk(tmp_path, 8, {A: {5: "zt"}})
    daily = {"id": "daily", "tactic": tactic()}
    minute = {"id": "exit", "tactic": tactic(exits=[{"type": "below_vwap", "pct": 0, "after": 935}])}
    for rules in ([daily, minute], [minute]):
        (tmp_path / "presets.json").write_text(json.dumps({"presets": rules}), encoding="utf-8")
        result = probe.probe(tmp_path)
        assert result["ok"] is (daily in rules)
        assert set(result["skipped"]) == {"exit"}
        assert "exit" not in result["presets"]
        assert result["ordered_matches"] == int(daily in rules)


def _method_notes(result):
    return [n for n in result["header"]["notes"] if any(k in n for k in ("分钟线只覆盖", "仍持有", "按触发价成交"))]


def test_method_notes_only_when_the_run_actually_hit_them(tmp_path):
    bought = {2: (11.1, 11.1, 11.1, 11.1)}
    on_disk(tmp_path, 8, {A: {1: "zt", **bought}, B: {1: "zt", **bought}})
    # 只有 A 有分钟线：A 买进后一直持有到面板最后一天，B 记缺分钟数据
    minute = bars([(931, 11.1), (932, 11.1), (1455, 11.1)])
    for day in D[2:8]:
        store.write_json(store.day_file("minute", day, tmp_path), {"date": day, "codes": {A: minute}, "facts": {}, "bad": {}})
    panel.rederive(root=tmp_path)
    base = {"hold_days": [10], "default_hold": 10}
    group = [{"items": [{"ind": "rt_pct", "op": ">=", "value": 0}]}]
    stop = [{"type": "stop_loss", "pct": 5}]
    no_minute = ("有 1 笔买入因分钟数据不够被剔除：分钟线只覆盖当日或前两日触及涨停的沪深股票，没触板的买入日没有分钟线；"
                 "有分钟线、但盘中条件要用的读数算不出来的也在内。已计入的样本偏强，结果偏乐观。")
    still = f"截至 {D[7]} 仍持有 1 笔（含停牌），它们的浮动盈亏计入累计收益，不计入胜率和单笔平均。"
    touch = "盘中止损、移动止损、止盈按触发价成交，实盘触线后的成交价可能更差。"
    rng = {"start": D[1], "end": D[5]}

    def both(t, span):
        single = report.run_backtest({"tactic": t, "range": span}, root=tmp_path, today=TODAY)
        whole = run_mode({"mode": mode({"tactic": t, "lot": 1}), "range": span}, root=tmp_path, today=TODAY)
        return _method_notes(single), _method_notes(whole)

    assert both(tactic(buy_groups=group, exits=stop, **base), rng) == ([no_minute, still, touch],) * 2
    # 都没碰到：一条也不写
    assert both(tactic(hold_days=[2], default_hold=2), rng) == ([], [])
    # 区间只到选股那天：之后买进的不在累计收益里，不能说计入
    outside = f"截至 {D[7]} 仍持有 2 笔（含停牌），它们的浮动盈亏不计入胜率和单笔平均。"
    assert both(tactic(**base), {"start": D[1], "end": D[1]}) == ([outside], [outside])


def test_holdings_are_not_called_valued_when_the_cumulative_return_is_void():
    """累计收益算不出来（净值遇到缺口作废）时，仍持有的那几笔不能写成「浮动盈亏计入累计收益」。"""
    days = make_days(8, {**FILL, A: {1: "zt"}, B: {1: "zt"}})
    rule = tactic(default_hold=10, hold_days=[10])
    ok = report.run_days(rule, days, D[1], D[5])
    assert ok["nav"]["available"] and report.valued_holdings(ok) == 2
    assert "它们的浮动盈亏计入累计收益，" in report.method_notes([], ok["samples"], D[7], report.valued_holdings(ok))[0]
    days[4]["gap_before"] = True
    void = report.run_days(rule, days, D[1], D[5])
    assert not void["nav"]["available"] and [s["status"] for s in void["samples"]] == ["holding", "holding"]
    assert report.valued_holdings(void) == 0
    assert report.method_notes([], void["samples"], D[7], report.valued_holdings(void)) == [
        f"截至 {D[7]} 仍持有 2 笔（含停牌），它们的浮动盈亏不计入胜率和单笔平均。"]


def test_method_notes_without_any_filled_sample_do_not_claim_bias():
    rows = [{"status": "no_minute", "buy_date": None}]
    assert report.method_notes([], rows, D[7], 0) == [
        "有 1 笔买入因分钟数据不够被剔除：分钟线只覆盖当日或前两日触及涨停的沪深股票，没触板的买入日没有分钟线；有分钟线、但盘中条件要用的读数算不出来的也在内。"]
    rows = [{"status": "holding", "buy_date": D[2]}] * 3
    assert "其中 2 笔的浮动盈亏计入累计收益，不计入胜率" in report.method_notes([], rows, D[7], 2)[0]
