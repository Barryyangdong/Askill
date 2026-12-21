"""打法目录（modeCatalog.json）与三步向导的估算。合成行情，不联网、不读本机账户。"""
import json
from pathlib import Path

import pytest

from backtest.tactics import catalog, gate, panel
from backtest.tests.test_tactics_support import make_days, tactic

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = ROOT / "desktop/test/fixtures/modeEstimateGolden.json"
KEEP = 1 - catalog.COST_PCT / 100
N = ["normal"] * 5


def choice(**over):
    base = {"regimes": N, "max_hold": 5, "weight": 0.2, "stop": None, "max_days": 10}
    return {**base, **over}


def pick(sig, rank, buy, path, exit_k, exit_pct, stock, buckets=(1, 1, 1)):
    return [sig, rank, buy, path, exit_k, exit_pct, stock, list(buckets)]


def est(picks, regimes, ch, **kw):
    """原规则每天取的只数放宽到 50（不在这里测名次截断）。"""
    return catalog.estimate(picks, [50] * len(picks), regimes, ch, **kw)


def one(path, exit_k=-1, exit_pct=None, *, n=None, regimes=None, **over):
    """一笔：第 0 天信号、第 1 天买。→ 估算结果。"""
    n = n or len(path) + 2
    return est([[pick(0, 1, 1, path, exit_k, exit_pct, 0)]], regimes or [2] * n, choice(**over))


def sold_at(price):
    """单笔 2 成仓位按 price（相对买价 %）卖出后的总资产。"""
    return 0.8 + 0.2 * ((1 + price / 100) * KEEP)


def test_round_half_is_symmetric_and_never_negative_zero():
    assert catalog.round_half(12.25, 1) == 12.3
    assert catalog.round_half(-12.25, 1) == -12.3
    assert catalog.round_half(-0.00004, 4) == 0.0
    assert str(catalog.round_half(-0.00004, 4)) == "0.0"


def test_regime_tiers_follow_open_gate_bands():
    assert gate.DEFAULT["emotion"]["tiers"] == [20, 40, 60, 80]
    assert [catalog.regime_index(v) for v in (None, 0, 19.9, 20, 39.9, 40, 60, 79.9, 80, 100)] == [-1, 0, 0, 1, 1, 2, 3, 3, 4, 4]
    assert [r["key"] for r in catalog.regimes_meta()] == ["ice", "low", "mid", "warm", "hot"]


def test_natural_exit_and_mark_to_market():
    out = one([[-0.1, -1.0, 2.0], [1.0, -3.0, 4.0], [2.0, 0.0, 5.0]], 2, 5.0)
    assert out["trades"] == out["closed"] == out["wins"] == 1 and out["days_traded"] == 1
    assert out["curve"][1] == catalog.round_half(0.8 + 0.2 * 1.02, 4)      # 买入当天按收盘估值
    assert out["curve"][3] == catalog.round_half(sold_at(5.0), 4)


def test_stop_on_the_day_it_triggers_and_on_gap_down():
    path = [[0.0, -1.0, 0.0], [-4.0, -8.0, -6.0], [-6.0, -7.0, -7.0]]
    assert one(path, 2, -7.0, stop=5)["curve"][2] == catalog.round_half(sold_at(-5.0), 4)
    gap = [[0.0, -1.0, 0.0], [-6.0, -8.0, -6.0], [-6.0, -7.0, -7.0]]
    assert one(gap, 2, -7.0, stop=5)["curve"][2] == catalog.round_half(sold_at(-6.0), 4)
    # 低点没到止损线：不卖，按原规则
    assert one(path, 2, -7.0, stop=10)["curve"][3] == catalog.round_half(sold_at(-7.0), 4)


def test_stop_and_natural_exit_on_the_same_day_take_the_worse():
    path = [[0.0, -1.0, 0.0], [2.0, -6.0, 14.0]]
    assert one(path, 1, 14.0, stop=5)["curve"][2] == catalog.round_half(sold_at(-5.0), 4)


def test_locked_limit_down_defers_to_next_open():
    path = [[0.0, -1.0, 1.0], [-9.0, -10.0, -10.0, 1], [-12.0, -14.0, -11.0], [-11.0, -12.0, -10.0]]
    out = one(path, 3, -11.0, stop=5)
    assert out["curve"][2] == catalog.round_half(0.8 + 0.2 * 0.9, 4)       # 卖不掉，按收盘估值
    assert out["curve"][3] == catalog.round_half(sold_at(-12.0), 4)
    # 到期那天卖不掉也顺延
    held = one(path, 3, -11.0, max_days=1)
    assert held["curve"][2] == catalog.round_half(0.8 + 0.2 * 0.9, 4)
    assert held["curve"][3] == catalog.round_half(sold_at(-12.0), 4)


def test_opened_at_limit_down_sells_at_close():
    path = [[0.0, -1.0, 1.0], [-10.0, -10.0, -6.0, 2]]
    assert one(path, -1, None, stop=5)["curve"][2] == catalog.round_half(sold_at(-6.0), 4)


def test_max_days_sells_at_close():
    path = [[0.0, -1.0, 1.0], [1.0, 0.0, 3.0], [3.0, 2.0, 4.0]]
    assert one(path, 2, 4.0, max_days=1)["curve"][2] == catalog.round_half(sold_at(3.0), 4)


def test_open_position_at_end_is_marked_not_closed():
    out = one([[0.0, -1.0, 1.0], [1.0, 0.0, 3.0]], -1, None, n=4)
    assert (out["trades"], out["closed"], out["win_rate"]) == (1, 0, None)
    assert out["curve"][-1] == catalog.round_half(0.8 + 0.2 * 1.03, 4)


def test_light_off_unknown_regime_and_rest_days():
    path = [[0.0, 0.0, 10.0], [10.0, 10.0, 10.0]]
    light = est([[pick(0, 1, 1, path, 1, 10.0, 0)]], [2, 2, 2], choice(regimes=["normal", "normal", "light", "normal", "normal"]))
    assert light["curve"][1] == catalog.round_half(0.9 + 0.1 * 1.1, 4)
    off = est([[pick(0, 1, 1, path, 1, 10.0, 0)]], [2, 2, 2], choice(regimes=["normal", "normal", "off", "normal", "normal"]))
    unknown = est([[pick(0, 1, 1, path, 1, 10.0, 0)]], [-1, 2, 2], choice())
    for out in (off, unknown):
        assert (out["trades"], out["days_traded"], out["total_pct"]) == (0, 0, 0.0)
        assert out["curve"] == [1.0, 1.0, 1.0]


def test_slots_cash_duplicates_and_round_robin():
    flat = [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]
    a = [pick(0, 1, 1, flat, 1, 0.0, 0), pick(0, 2, 1, flat, 1, 0.0, 1), pick(0, 3, 1, flat, 1, 0.0, 2)]
    b = [pick(0, 1, 1, flat, 1, 0.0, 0), pick(0, 2, 1, flat, 1, 0.0, 3)]
    detail = est([a, b], [2, 2, 2], choice(max_hold=3), detail=True)
    # A1、B1（同一只票，跳过）、A2、B2 → 名额满
    assert [(x["arch"], x["signal"]) for x in detail["trade_log"]] == [(0, 0), (0, 0), (1, 0)]
    assert detail["trades"] == 3
    rich = est([a], [2, 2, 2], choice(weight=0.6))
    assert rich["trades"] == 2                                              # 第三只时现金已经花完
    assert est([a, b], [2, 2, 2], choice(max_hold=1))["trades"] == 1


def test_bad_choice_is_rejected():
    with pytest.raises(ValueError):
        est([], [2], choice(regimes=["normal"] * 4))
    with pytest.raises(ValueError):
        est([], [2], choice(weight=0))
    with pytest.raises(ValueError):
        est([], [2], choice(stop=0))


def test_golden_fixture_matches_reference():
    data = json.loads(GOLDEN.read_text(encoding="utf-8"))
    assert data["cost_pct"] == catalog.COST_PCT and data["light"] == catalog.LIGHT
    assert len(data["cases"]) >= 10
    for case in data["cases"]:
        got = catalog.estimate([data["picks"][k] for k in case["archetypes"]], [data["tops"][k] for k in case["archetypes"]],
                               data["regime_of_day"], case["choice"])
        assert got == case["expect"], case["name"]
        assert len(got["curve"]) == len(data["regime_of_day"])


def test_year_groups_merge_short_first_year():
    dates = [f"2024-12-{d:02d}" for d in range(2, 22)] + [f"2025-01-{d:02d}" for d in range(2, 30)]
    assert catalog.year_groups(dates) == [("2025", 0, len(dates) - 1)]
    long_first = [f"2024-{m:02d}-01" for m in range(1, 13)] * 6
    assert catalog.year_groups(sorted(long_first) + ["2025-01-02"])[0][0] == "2024"


def build_panel(root):
    # 600001 第 3 天涨停、第 4 天开盘买、第 5 天跌停、第 6 天被引擎按止损顺延卖出；600002 第 3 天一字涨停（规则排除一字）
    stocks = {
        "600001": {3: "zt", 4: (11.0, 11.5, 10.8, 11.2), 5: "ydt", 6: (9.9, 10.2, 9.5, 10.0)},
        "600002": {3: "yz"},
        "600003": {},
    }
    days = make_days(12, stocks, amounts={"600001": 5e8, "600002": 4e8, "600003": 1e8}, first_day="2025-03-03")
    for day in days:
        for row in day["rows"]:
            row[day["cols"].index("ld")] = 100
        panel.write_day(day, root)
    panel.rederive(root=root)
    return days


def test_catalog_build_on_a_tiny_panel(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    days = build_panel(tmp_path)
    rule = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True},
                                                  {"ind": "yz", "op": "is", "value": False}]},
                  exits=[{"type": "stop_loss", "pct": 7}], hold_days=[5], default_hold=5)
    arch = [{"key": "t", "label": "测试", "blurb": "", "tactic": "t", "rule": ""}]
    data = catalog.build(tmp_path, archetypes=arch, showcase_ids=(), tactics={"t": rule})
    assert data["dates"] == [d["date"] for d in days]
    assert len(data["regime_of_day"]) == len(data["benchmark"]["close"]) == len(days)
    assert all(-1 <= r <= 4 for r in data["regime_of_day"])
    assert data["benchmark"]["close"][0] == 3000.0 and data["benchmark"]["prev_close"] == 3000.0
    picks = data["archetypes"][0]["picks"]
    assert len(picks) == 1
    sig, rank, buy, path, exit_k, exit_pct, stock, buckets = picks[0]
    assert len(buckets) == 3 and buckets[1] == -1               # 面板只有 12 天，近 20 日涨幅缺数据
    assert (sig, rank, buy, data["stocks"][stock]) == (3, 1, 4, "600001")
    buy_px = 11.0 * (1 + catalog.SLIPPAGE)
    assert path[0] == [catalog.round_half((11.0 / buy_px - 1) * 100, 2), catalog.round_half((10.8 / buy_px - 1) * 100, 2),
                       catalog.round_half((11.2 / buy_px - 1) * 100, 2)]
    assert path[1][3] == 1                                     # 一字跌停：卖不掉
    assert exit_k == 2 and len(path) == 3                       # 引擎第二天开盘卖
    assert exit_pct == path[2][0]
    base = data["archetypes"][0]["baseline"]
    assert base["all"]["trades"] == 1 and base["all"]["closed"] == 1
    assert sum(r["trades"] for r in base["by_regime"]) == 1
    assert data["archetypes"][0]["suggested"]["regimes"].count("normal") <= 1
    assert data["filters"] == catalog.FILTERS and data["archetypes"][0]["top"] == 5
    json.dumps(data, allow_nan=False)


def test_showcase_threshold_verdict_names_every_failed_rule():
    from backtest.tactics import evaluate

    full = {"total_pct": 30.0, "bench": 8.0, "max_dd_pct": 12.0, "days": 80, "best5": 40.0}
    years = [{"total_pct": v} for v in (5.0, 3.0, -1.0, 4.0, 2.0)]
    ok = evaluate.verdict(full, years, "mode", 28.0)
    assert ok["pass"] and ok["need_years"] == 4
    bad = evaluate.verdict({**full, "total_pct": 5.0, "max_dd_pct": 25.0, "days": 20, "best5": None},
                           [{"total_pct": -1.0}] * 2 + years[:3], "mode", 4.0)
    assert not bad["pass"] and len(bad["why"]) == 6
    assert evaluate.verdict(full, years, "tactic", None)["checks"]["cap"] is None


def test_filters_drop_missing_data_and_let_lower_ranks_fill_the_rule_top():
    flat = [[0.0, 0.0, 0.0], [0.0, 0.0, 1.0]]
    day = [pick(0, 1, 1, flat, 1, 1.0, 0, (1, 1, 1)), pick(0, 2, 1, flat, 1, 1.0, 1, (-1, 1, 1)),
           pick(0, 3, -1, [], -1, None, 2, (2, 1, 1)), pick(0, 4, 1, flat, 1, 1.0, 3, (2, 1, 1)),
           pick(0, 5, 1, flat, 1, 1.0, 4, (2, 1, 1))]
    plain = catalog.estimate([day], [2], [2, 2, 2], choice(), detail=True)
    assert plain["trades"] == 2                                  # 原规则只取前 2 名
    big = catalog.estimate([day], [2], [2, 2, 2], choice(filters={"cap": 2}), detail=True)
    assert big["trades"] == 1                                    # 第 3 名买不进也占名次，第 4 名补上，第 5 名在名次外
    assert catalog.estimate([day], [2], [2, 2, 2], choice(filters={"cap": 1}))["trades"] == 1   # 缺数据的不入选
    assert catalog.estimate([day], [2], [2, 2, 2], choice(filters={"cap": 0, "pos": 0})) == catalog.estimate([day], [2], [2, 2, 2], choice())
    with pytest.raises(ValueError):
        catalog.estimate([day], [2], [2, 2, 2], choice(filters={"turnover": 4}))


def test_filter_definitions_are_valid_engine_conditions():
    keys = [g["key"] for g in catalog.FILTERS]
    assert keys == ["cap", "pos", "turnover"]
    for group in catalog.FILTERS:
        assert group["options"][0] == {"label": "不限", "conditions": []}
        assert all(opt["conditions"] for opt in group["options"][1:])
    for rule in (tactic(), *[p["tactic"] for p in __import__("backtest.tactics.cli", fromlist=["x"]).presets()["presets"]]):
        catalog.check_filters(rule)


def test_regime_is_taken_from_the_signal_day_not_the_buy_day():
    path = [[0.0, 0.0, 0.0], [0.0, 0.0, 5.0]]
    # 信号日（第 0 天）冰点、买入日（第 1 天）高潮：只做冰点时买，只做高潮时不买
    regimes = [0, 4, 4]
    ice_only = choice(regimes=["normal", "off", "off", "off", "off"])
    hot_only = choice(regimes=["off", "off", "off", "off", "normal"])
    detail = est([[pick(0, 1, 1, path, 1, 5.0, 0)]], regimes, ice_only, detail=True)
    assert detail["trades"] == 1 and detail["trade_log"][0]["regime"] == 0
    assert est([[pick(0, 1, 1, path, 1, 5.0, 0)]], regimes, hot_only)["trades"] == 0


def test_shipped_catalog_copies_match_and_every_picks_file_exists():
    """后端和前端各一份主文件，必须逐字节相同；主文件点名的逐笔文件（打法的入选记录、内置模式的逐笔成交）都在前端目录里、快照号一致。"""
    import json
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    server = root / "orchestrator/src/finance/tactic_catalog/modeCatalog.json"
    web_dir = root / "desktop/src/verticals/finance/tactics/catalog"
    assert server.read_bytes() == (web_dir / "modeCatalog.json").read_bytes()
    assert not list(server.parent.glob("modeCatalog.*.json"))          # 逐笔文件只放前端
    main = json.loads(server.read_text(encoding="utf-8"))
    for arch in main["archetypes"]:
        assert "picks" not in arch
        part = json.loads((web_dir / arch["picks_file"]).read_text(encoding="utf-8"))
        assert part["key"] == arch["key"]
        assert part["snapshot_id"] == main["panel"]["snapshot_id"]
        assert len(part["picks"]) == arch["picks_count"]

    for show in main["showcase"]:
        assert "trades" not in show
        part = json.loads((web_dir / show["trades_file"]).read_text(encoding="utf-8"))
        assert show["trades_file"] == f"modeCatalog.showcase.{show['id']}.json"
        assert part["id"] == show["id"] and part["snapshot_id"] == main["panel"]["snapshot_id"]
        assert len(part["trades"]) == show["trades_count"]
        for row in part["trades"]:
            assert len(row) == 9 and row[0] and row[1] and row[7]
            if row[4] is None:                                   # 还没卖：卖价、盈亏%、卖出原因都是 null
                assert row[5] is None and row[6] is None and row[8] is None


def test_gates_split_and_drawdown_span():
    years = [{"year": "2022", "total_pct": 14.1}, {"year": "2023", "total_pct": -18.4}, {"year": "2024", "total_pct": 13.9},
             {"year": "2025", "total_pct": 30.1}, {"year": "2026", "total_pct": 22.3}]
    g = catalog.gates(total=68.8, bench=-0.4, years=years, dd=27.8, dd_days=("2023-02-14", "2024-01-31"), days=357,
                      best5=42.7, capped_total=68.8, capped_binding=False)
    assert [x["key"] for x in g] == ["beat", "years", "dd", "days", "best5", "cap"]
    assert [x["pass"] for x in g] == [True, True, False, True, True, True]
    assert g[2] == {"key": "dd", "label": "最大回撤不超过 20%", "pass": False, "detail": "27.8%，从 2023 年 2 月到 2024 年 1 月"}
    assert g[1]["label"] == "5 年里至少 4 年赚钱" and "2023 年 −18.4%" in g[1]["detail"]
    assert "一笔都没卡到" in g[5]["detail"]
    same = catalog.gates(total=-1, bench=2, years=years[:1], dd=5, dd_days=("2022-03-01", "2022-03-20"), days=10,
                         best5=None, capped_total=-1, capped_binding=True)
    assert [x["pass"] for x in same] == [False, True, True, False, False, False]
    assert same[2]["detail"] == "5.0%，在 2022 年 3 月" and same[4]["detail"] == "整段没赚钱"
    # 最大回撤那一段：高点在下标 1，最低点在下标 3
    assert catalog.dd_span([1.1, 1.2, 1.0, 0.9, 1.3]) == (1, 3)
    dates = ["2024-12-30", "2024-12-31", "2025-01-02", "2025-01-03"]
    bench = {"prev_close": 100.0, "close": [101.0, 102.0, 100.98, 103.02]}
    sp = catalog.split_of([1.0, 1.1, 1.1, 1.21], dates, bench)
    assert sp["unseen"] == {"first": "2024-12-30", "last": "2024-12-31", "return_pct": 10.0, "index_pct": 2.0}
    assert sp["seen"] == {"first": "2025-01-02", "last": "2025-01-03", "return_pct": 10.0, "index_pct": 1.0}


def test_shipped_showcase_matches_presets_and_gates():
    """随包目录的内置模式条目：只放日线能算的内置模式，status 和门槛一致，说明随 mode_presets.json 走。"""
    main = json.loads((ROOT / "orchestrator/src/finance/tactic_catalog/modeCatalog.json").read_text(encoding="utf-8"))
    presets = {p["id"]: p for p in json.loads((ROOT / "backtest/tactics/mode_presets.json").read_text(encoding="utf-8"))["presets"]}
    assert [s["id"] for s in main["showcase"]] == list(catalog.SHOWCASE)
    for show in main["showcase"]:
        item = presets[show["id"]]
        assert show["version"] == item["version"] and show["name"] == item["spec"]["name"]
        assert show["disclosure"] == item.get("disclosure")
        assert [x["key"] for x in show["gates"]] == ["beat", "years", "dd", "days", "best5", "cap"]
        assert show["status"] == ("passed" if all(x["pass"] for x in show["gates"]) else "watching")
        assert all(x["label"] and x["detail"] for x in show["gates"])
        worst = min(show["by_year"], key=lambda y: y["total_pct"])
        assert show["worst_year"] == {"year": worst["year"], "return_pct": worst["total_pct"], "index_pct": worst["benchmark_pct"]}
        assert set(show["split"]) == {"unseen", "seen"}
