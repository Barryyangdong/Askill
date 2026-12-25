"""对标补齐的这一批：旁路数据解析、新增指标口径、开仓读数、盘中撮合（无前视）、买点组、新卖点、
最低佣金与手数、现金分红、区间后跟踪、多日账本、盘中风控。全部用合成面板，不联网、不读 .local。"""
from __future__ import annotations

import copy
from typing import Any, Optional

import pytest

from backtest.tests.test_tactics_support import bar, business_days, row_of, tactic
from backtest.tactics.columnar import as_light
from backtest.tactics import cli, gate, intraday, readings
from backtest.tactics.ast import catalog, render_text, validate
from backtest.tactics.engine import Config, Engine
from backtest.tactics.limits import NameHistory
from backtest.tactics.panel import INDEX_KEY, RAW_COLS, derive_day
from backtest.tactics.portfolio import book_days, run_mode_days, validate_mode
from backtest.tactics.ast import normalize
from backtest.tactics.sources import calendar as calendar_src
from backtest.tactics.sources import capital as capital_src
from backtest.tactics.sources import minute as minute_src
from backtest.tactics.sources import store

D = business_days(200)
FREE = Config(commission=0.0, slippage=0.0)
ZT = {"ind": "zt", "op": "is", "value": True}
FILL = {f"6009{i:02d}": {} for i in range(8)}


def build(n: int, stocks: dict[str, dict[int, Any]], *, vols: Optional[dict[str, dict[int, float]]] = None,
          amounts: Optional[dict[str, float]] = None, cap: Any = None, lhb: Optional[dict[int, dict]] = None,
          member: Optional[dict] = None, minute: Optional[dict[int, dict]] = None, facts: Optional[dict[int, dict]] = None,
          index: Optional[dict[int, tuple[float, float]]] = None, start_price: float = 10.0) -> list[dict]:
    """像 make_days，但带旁路数据：cap（股本）、lhb（第几天 → {代码: 上榜信息}）、member（题材成分）、
    minute（第几天 → {代码: 分钟线}，没写的日子 = 那天没有分钟数据）。"""
    last = {code: start_price for code in stocks}
    idx_close = 3000.0
    hist = readings.History()
    prev: Optional[dict] = None
    out: list[dict] = []
    for i, day in enumerate(D[:n]):
        rows = []
        for code in sorted(stocks):
            pc, o, h, low, c, vol = bar(stocks[code].get(i), last[code])
            vol = (vols or {}).get(code, {}).get(i, vol) if vol else vol
            last[code] = c
            market = "sh" if code.startswith(("60", "68")) else "bj" if code.startswith("92") else "sz"
            rows.append([code, f"股票{code[-3:]}", market, pc, o, h, low, c, vol, 0.0 if vol == 0 else (amounts or {}).get(code, 1e8)])
        io, ic = (index or {}).get(i, (idx_close, idx_close))
        raw = {"date": day, "source": "synthetic", "cols": RAW_COLS, "rows": rows,
               "index": {INDEX_KEY: {"pc": idx_close, "o": io, "h": max(io, ic), "l": min(io, ic), "c": ic, "amt": 1e11}}}
        idx_close = ic
        mday = (minute or {}).get(i)
        mside = None if mday is None else {"facts": (facts or {}).get(i, {}), "codes": list(mday),
                                           "auc": {c: b["auc"] for c, b in mday.items() if b.get("auc")}}
        side = {"capital": cap, "lhb": None if lhb is None else lhb.get(i, {}), "minute": mside, "member": member}
        prev = derive_day(raw, prev, NameHistory({}), None, side, hist)
        hist.push(prev)
        if member is not None:
            prev["membership"] = member
        prev["minute"] = mday
        out.append(prev)
    return out


def members(**themes: list[str]) -> dict:
    by_code: dict[str, list[str]] = {}
    for name, codes in themes.items():
        for code in codes:
            by_code.setdefault(code, []).append(name)
    return {"ref": D[0], "approx": False, "themes": {n: {"kind": "concept", "members": c} for n, c in themes.items()},
            "by_code": by_code}


def bars(points: list[tuple[int, float]], *, auc: Optional[tuple[float, float]] = None, vol: float = 100.0) -> dict:
    """points：[(HHMM, 这一分钟的价)]，每根线开高低收都是这个价（要不一样就传 (HHMM, 开, 高, 低, 收)）。"""
    out: dict[str, Any] = {"auc": list(auc) if auc else None, "t": [], "o": [], "h": [], "l": [], "c": [], "v": [], "a": []}
    for p in points:
        t, o, h, low, c = (p[0], p[1], p[1], p[1], p[1]) if len(p) == 2 else p     # type: ignore[misc]
        for key, value in (("t", t), ("o", o), ("h", h), ("l", low), ("c", c), ("v", vol), ("a", c * vol)):
            out[key].append(value)
    return out


def engine_on(days: list[dict], t: dict, upto: Optional[int] = None) -> Engine:
    eng = Engine(normalize(t), FREE)
    for day in as_light(days[:upto]):
        eng.feed(day, "select")
    eng.finish()
    return eng


def cond(ind: str, op: str = ">=", value: Any = 0, **kw: Any) -> dict:
    return {"ind": ind, "op": op, "value": value, **kw}


def value_of(eng: Engine, ind: str, code: Optional[str], *, param: Optional[int] = None, tag: Optional[str] = None) -> Any:
    c = eng._compile({"ind": ind, "op": "is", "value": True, "offset": 0, **({"param": param} if param is not None else {})})
    return eng.value(c, code, tag)


# ── 目录 ──

def test_catalog_covers_every_layer_and_engine_knows_every_indicator():
    cat = catalog()
    layers: dict[str, int] = {}
    for spec in cat.values():
        layers[spec["layer"]] = layers.get(spec["layer"], 0) + 1
        assert isinstance(spec["algo"], bool) and isinstance(spec["approx"], bool) and spec["source"] and spec["note"]
    assert layers == {"market": 40, "theme": 27, "stock": 47, "intraday": 19, "holding": 5, "account": 7}
    assert cat["i_seal_fund"]["group"] == "live" and cat["i_seal_fund"]["data_start"] is None
    # 每个大盘层指标在派生后的面板里都有这个键（值可以是缺数据）；每个盘中指标 Minute 都认识
    days = build(3, {**FILL, "600001": {1: "zt"}}, member=members(题材甲=["600001", "600900"]))
    market = days[-1]["market"]
    assert not [i for i, s in cat.items() if s["layer"] == "market" and i not in market]
    me = intraday.Minute(bars([(931, 10.0), (932, 10.2)], auc=(10.1, 50)), 10.0, 11.0, prev_vol=1e6, avg5_vol=1e6, float_shares=1e4)
    known = {"i_theme_rank", "i_mkt_rank", "i_seal_fund"}
    for ind, spec in cat.items():
        if spec["layer"] == "intraday" and ind not in known:
            assert me.value(ind, 1, 5 if spec["param"] else None) is not None, ind
    eng = engine_on(days, tactic())
    for ind, spec in cat.items():
        if spec["layer"] in ("stock", "theme"):
            value_of(eng, ind, "600001", param=(spec["param"] or {}).get("default"), tag="题材甲")    # 不抛异常


def test_indicators_action_reports_effective_start_per_group(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    out = cli.handle({"action": "indicators"})["result"]
    assert len(out["indicators"]) == 145 and all("effective_start" in i for i in out["indicators"])
    assert all(item["reason"] and item["tried"] for item in out["not_in_phase1"])
    assert cli.handle({"action": "side_status"})["result"]["lhb"]["days"] == 0


# ── 旁路数据解析 ──

def test_capital_parse_shares_by_date_and_dividends():
    parsed = capital_src.parse_xdxr([
        {"year": 2025, "month": 6, "day": 10, "category": 1, "fenhong": 2.5, "songzhuangu": 3, "peigu": 0, "peigujia": 0},
        {"year": 2025, "month": 6, "day": 10, "category": 5, "panqianliutong": 1000, "qianzongguben": 2000,
         "panhouliutong": 1300, "houzongguben": 2600},
        {"year": 2026, "month": 1, "day": 5, "category": 2, "panqianliutong": 1300, "qianzongguben": 2600,
         "panhouliutong": 1800, "houzongguben": 2600},
    ])
    cap = capital_src.Capital({"600001": parsed})
    assert cap.shares("600001", "2025-01-02") == (1000, 2000)          # 早于第一条记录：用它的「变动前」
    assert cap.shares("600001", "2025-06-10") == (1300, 2600)
    assert cap.shares("600001", "2026-03-01") == (1800, 2600)
    assert cap.shares("920001", "2026-03-01") == (None, None)
    assert cap.dividend("600001", "2025-06-10") == [2.5, 3, 0, 0] and cap.dividend("600001", "2025-06-11") is None


def test_minute_bars_from_ticks_and_seal_facts():
    ticks = [(925, 10.5, 300), (930, 10.5, 10), (930, 10.8, 20), (931, 11.0, 5), (931, 11.0, 5), (933, 10.9, 7), (934, 11.0, 1)]
    b = minute_src.bars_from_ticks(ticks)
    assert b is not None and b["auc"] == [10.5, 300] and b["t"] == [930, 931, 933, 934]          # 没成交的 09:32 没有线
    assert (b["o"][0], b["h"][0], b["l"][0], b["c"][0], b["v"][0]) == (10.5, 10.8, 10.5, 10.8, 30)
    assert b["a"][0] == pytest.approx(10.5 * 10 + 10.8 * 20)
    facts = minute_src.seal_facts(ticks, 11.0)
    assert facts == {"first_seal": 931, "open_times": 1, "last_seal": 934, "sealed_close": True}
    assert minute_src.seal_facts(ticks, 12.0) == {} and minute_src.seal_facts(ticks, None) == {}
    assert minute_src.bars_from_ticks([(925, 10.5, 300)]) is None


def test_calendar_next_open_days_prefers_panel_then_official_then_weekdays(tmp_path):
    store.write_json(store.side_dir(tmp_path) / calendar_src.FILE,
                     {"days": {"2026-10-01": False, "2026-10-02": False, "2026-10-05": False, "2026-10-06": True, "2026-10-07": True}})
    got, official = calendar_src.next_open_days("2026-09-30", 2, tmp_path)
    assert (got, official) == (["2026-10-06", "2026-10-07"], True)          # 国庆休市跳过
    got, official = calendar_src.next_open_days("2026-09-30", 3, tmp_path)
    assert got[-1] == "2026-10-08" and official is False                      # 日历没覆盖到的按工作日估
    got, official = calendar_src.next_open_days("2026-09-29", 2, tmp_path, ["2026-09-29", "2026-09-30"])
    assert got == ["2026-09-30", "2026-10-06"] and official is True


# ── 个股盘后：股本、量比、龙虎榜、排名、近一年 ──

def test_turnover_caps_vol_ratio_lhb_and_market_rank():
    cap = capital_src.Capital({"600001": {"cap": [[D[0], 1000.0, 2000.0]], "div": [], "before": None}})
    stocks = {**FILL, "600001": {6: (10.0, 10.6, 10.0, 10.5)}, "600002": {6: (10.0, 10.3, 10.0, 10.2)}}
    lhb = {6: {"600001": {"seats": ["hot", "inst"], "hot": ["章盟主"]}}}
    days = build(7, stocks, vols={"600001": {6: 3000}}, cap=cap, lhb=lhb)
    eng = engine_on(days, tactic())
    assert value_of(eng, "turnover", "600001") == pytest.approx(3000 / (1000 * 1e4) * 100)
    assert value_of(eng, "float_cap", "600001") == pytest.approx(1000 * 10.5 / 1e4)
    assert value_of(eng, "total_cap", "600001") == pytest.approx(2000 * 10.5 / 1e4)
    assert value_of(eng, "turnover", "600002") is None                      # 没有股本记录、也没有涨停池快照
    assert value_of(eng, "vol_ratio", "600001") == pytest.approx(3.0)      # 前 5 日都是 1000
    assert value_of(eng, "lhb", "600001") is True and value_of(eng, "lhb", "600002") is False
    assert value_of(eng, "lhb_seat_type", "600001") == ["hot", "inst"] and value_of(eng, "lhb_hot_money", "600001") == ["章盟主"]
    assert value_of(eng, "mkt_pct_rank", "600001") == 1 and value_of(eng, "mkt_pct_rank", "600002") == 2
    # 没回补龙虎榜的日子是缺数据，不是「没上榜」
    assert value_of(engine_on(build(7, stocks), tactic()), "lhb", "600001") is None
    # 条件可以直接用：席位类型属于、游资名为
    picked = engine_on(days, tactic(stock={"mode": "all", "items": [cond("lhb_seat_type", "in", ["inst"]),
                                                                    cond("lhb_hot_money", "is", "章盟主")]}))
    assert [s.code for s in picked.samples] == ["600001"]


def test_vol_ratio_needs_five_trading_days_and_roll_needs_120_days():
    stocks = {**FILL, "600001": {3: "halt", 6: "zt", 130: "zt", 131: "zb"}}
    days = build(132, stocks)
    eng = engine_on(days, tactic(), upto=7)
    assert value_of(eng, "vol_ratio", "600001") is None                    # 前 5 日里有停牌
    assert value_of(eng, "zt_count_1y", "600001") is None                  # 面板里不足 120 日
    eng = engine_on(days, tactic())
    assert value_of(eng, "zt_count_1y", "600001") == 2
    assert value_of(eng, "seal_rate_1y", "600001") == pytest.approx(2 / 3 * 100)     # 3 次触板、2 次封住
    assert value_of(eng, "seal_rate_1y", "600900") == 0.0
    assert value_of(eng, "mkt_ztn_top", "600001", param=5) is True and value_of(eng, "mkt_ztn_top", "600900", param=5) is False


# ── 大盘层 ──

def test_market_readings_counts_streak_premium_and_gate_summary():
    stocks = {**FILL, "600001": {1: "zt", 2: (11.0, 11.3, 10.8, 11.22)}, "600002": {1: "zb", 2: (10.5, 10.6, 10.2, 10.29)},
              "600003": {1: "zt", 2: "zt", 3: "dt"}, "600004": {2: (10.0, 10.0, 9.7, 9.8)}}
    days = build(4, stocks, index={1: (3000, 3010), 2: (3010, 3030), 3: (3030, 3000)})
    m1, m2, m3 = (days[i]["market"] for i in (1, 2, 3))
    assert (m2["up_count"], m2["down_count"]) == (2, 2)                     # 600001、600003 涨；600002、600004 跌
    assert m2["bull_bear_strength"] == 0.0
    assert (m1["sh_streak"], m2["sh_streak"], m3["sh_streak"]) == (1, 2, -1)
    assert m2["sh_index_pts"] == 20.0
    assert m2["zb_premium"] == pytest.approx(-2.0)                          # 昨日炸板的 600002：10.29 / 10.5 − 1
    assert m3["prev_top_dt"] is True and m2["prev_top_dt"] is False        # 昨日最高板 600003 今日跌停
    assert m3["top_leader_fading"] is False                                # 它只到 2 板，不算高位
    assert m2["day_type"] == "broad_down"                                   # 12 只里只有 2 只上涨（平盘的不算涨）
    s = gate.summary(m2)
    assert (m2["emotion_index"], m2["market_mood"], m2["long_short_day"], m2["open_risk"]) == \
        (s["emotion_index"], s["market_mood"], s["long_short_day"], s["open_risk"])
    assert days[0]["market"]["zb_premium"] is None and days[0]["market"]["market_cycle"] is None


def test_gate_scores_tiers_verdict_rules_and_config():
    strong = {"zt_count": 100, "zb_rate": 15, "promote_rate": 50, "zt_premium": 4, "up_ratio": 75, "dt_count": 2,
              "sh_index_pct": 1.0, "main_zt_count": 10, "sh_ma20_dist": 3, "main_dt_count": 0, "leader_dt_count": 0, "prev_top_dt": False}
    out = gate.evaluate(strong)
    assert out["emotion"]["index"] == 100 and out["emotion"]["tier"] == "hot" and out["long_short"]["verdict"] == "long"
    assert out["score"]["value"] == 100 and out["risk"] == "low" and not out["blocked"] and "不构成投资建议" in out["statement"]
    weak = {**strong, "zt_count": 20, "zb_rate": 50, "promote_rate": 10, "zt_premium": -3, "up_ratio": 20, "dt_count": 30, "sh_index_pct": -1}
    out = gate.evaluate(weak)
    assert out["emotion"]["index"] == 0 and out["emotion"]["tier"] == "ice" and out["long_short"]["verdict"] == "short"
    # 一半分：每项都落在锚点正中间
    mid = {"zt_count": 60, "zb_rate": 32.5, "promote_rate": 30, "zt_premium": 0.5, "up_ratio": 47.5, "dt_count": 16}
    out = gate.evaluate(mid)
    assert out["emotion"]["index"] == pytest.approx(50) and out["emotion"]["tier"] == "neutral"
    assert out["long_short"]["verdict"] is None or out["long_short"]["unknown"] >= 1     # 缺上证涨跌幅
    # 绝对规则：一条触发就是高风险，不管打分
    out = gate.evaluate({**strong, "prev_top_dt": True})
    assert out["blocked"] and out["risk"] == "high" and "昨日最高板今日跌停" in out["blocked_text"]
    # 有数的分项权重不到一半：不出分
    assert gate.evaluate({"zt_count": 60})["emotion"]["index"] is None
    # 权重、阈值可配
    custom = {"emotion": {"items": [{"ind": "zt_count", "lo": 0, "hi": 200, "weight": 1}], "tiers": [10, 20, 30, 40]},
              "risk": {"low_min": 90, "high_max": 80}, "rules": []}
    out = gate.evaluate(strong, custom)
    assert out["emotion"]["index"] == 50 and out["emotion"]["tier"] == "hot" and out["rules"] == []
    assert gate.validate_config(custom) == []
    paths = {e["path"] for e in gate.validate_config({"emotion": {"items": []}, "risk": {"low_min": 1, "high_max": 5}, "x": 1})}
    assert paths == {"open_gate.emotion.items", "open_gate.risk", "open_gate.x"}


def test_cli_open_gate_with_readings_and_refusals(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    out = cli.handle({"action": "open_gate", "session": "early", "readings": {"zt_count": 100, "zb_rate": 15, "promote_rate": 50,
                                                                          "zt_premium": 4, "up_ratio": 75, "dt_count": 2}})
    assert out["ok"] and out["result"]["session"] == "early" and out["result"]["emotion"]["tier"] == "hot"
    assert out["result"]["source"] == "request" and "早盘" in out["result"]["session_label"]
    assert "面板里只有收盘后的读数" in cli.handle({"action": "open_gate", "session": "late"})["refused"]["reason"]
    assert "没有通过校验" in cli.handle({"action": "open_gate", "readings": {}, "config": {"risk": {}}})["refused"]["reason"]
    assert "还没有算好的面板" in cli.handle({"action": "open_gate"})["refused"]["reason"]


# ── 题材层 ──

def theme_days(n: int = 8) -> list[dict]:
    """题材甲：第 2 天 3 只涨停（入池），第 3 天 600001 二连板、另两只断板，第 4 天全灭。题材乙一直没涨停。"""
    stocks = {**FILL, "600001": {2: "zt", 3: "zt", 4: (12.1, 12.1, 11.0, 11.2)}, "600002": {2: "zt", 3: (11.0, 11.2, 10.8, 10.9)},
              "600003": {2: "zt", 3: (11.0, 11.1, 10.5, 10.6)}, "600004": {2: (10.0, 10.5, 10.0, 10.4)}, "600005": {}}
    member = members(题材甲=["600001", "600002", "600003", "600004"], 题材乙=["600005", "600900", "600901"])
    facts = {2: {"600001": {"first_seal": 935, "open_times": 0}, "600002": {"first_seal": 1001, "open_times": 1},
                 "600003": {"first_seal": 1400, "open_times": 0}}}
    minute = {2: {c: bars([(931, 10.5), (932, 11.0)]) for c in ("600001", "600002", "600003")}}
    return build(n, stocks, member=member, minute=minute, facts=facts)


def test_theme_table_pool_level_stage_and_roles():
    days = theme_days()
    eng = engine_on(days, tactic(), upto=3)
    v = lambda ind, code="600001", **kw: value_of(eng, ind, code, tag="题材甲", **kw)     # noqa: E731
    assert (v("theme_zt_count"), v("theme_size"), v("theme_zt_ratio")) == (3, 4, 75.0)
    assert v("theme_pct") == pytest.approx((10 + 10 + 10 + 4) / 4, abs=0.01) and v("theme_up_ratio") == 100.0
    assert v("theme_in_pool") is True and v("theme_pool_day") == 1 and v("theme_pool_new") is True
    assert v("theme_pool_intraday") is False                                # 11:30 前封板的只有两家，不到 3 家
    assert (v("theme_level"), v("theme_strength"), v("theme_outlook")) == (2, "mid", "new")
    assert v("theme_max_lb") == 1 and v("theme_top_tie") == 3 and v("theme_second_lb") == 0 and v("theme_kind") == "concept"
    assert v("theme_lb_ge_n", param=1) == 3 and v("theme_lb_ge_n", param=2) == 0
    assert value_of(eng, "theme_zt_count", "600005", tag="题材乙") == 0 and value_of(eng, "theme_in_pool", "600005", tag="题材乙") is False
    # 题材内排名：同是 1 板，先封的在前
    assert [value_of(eng, "theme_rank", c, tag="题材甲") for c in ("600001", "600002", "600003")] == [1, 2, 3]
    assert [value_of(eng, "theme_role", c) for c in ("600001", "600002", "600003", "600004")] == ["l1", "l2", "follow", "none"]
    assert [value_of(eng, "theme_seal_rank", c) for c in ("600001", "600002", "600003")] == [1, 2, 3]
    assert value_of(eng, "theme_pct_rank", "600004") == 4 and value_of(eng, "status_tag", "600002") == "theme_second"
    assert value_of(eng, "first_seal", "600002") == 1001 and value_of(eng, "broken_times", "600002") == 1     # 逐笔推算的回落到这里
    # 第 3 天：只剩龙一，还在不在池里看涨停数（1 家，不够 3 家 → 退下）
    eng = engine_on(days, tactic(), upto=4)
    assert v("theme_in_pool") is False and v("theme_outlook") == "fading" and v("theme_level_chg") == -1
    assert v("theme_hot_days_n", param=2) == 1 and v("theme_max_lb") == 2
    assert value_of(eng, "status_tag", "600001") == "mkt_leader"
    assert days[3]["market"]["theme_direction"] == "scattered" and days[2]["market"]["main_theme"] == "题材甲"
    # 第 4 天：昨日龙一断板收跌
    eng = engine_on(days, tactic(), upto=5)
    assert v("theme_leader_fading") is True and v("theme_zt_count") == 0
    assert v("theme_ret_n", param=2) is not None


def test_theme_scope_tactic_uses_membership_including_non_limit_up_members():
    days = theme_days()
    t = tactic(scope="theme", theme={"mode": "all", "items": [cond("theme_in_pool", "is", True), cond("theme_zt_count", ">=", 3)]},
               stock={"mode": "all", "items": [cond("zt", "is", False), cond("pct", ">=", 3)]})
    assert validate(t) == []
    eng = engine_on(days, t)
    # 题材在池里的那天，没涨停但跟涨的成分股也选得到（旧口径只看得到涨停股）
    assert [(s.code, s.event_date, s.theme) for s in eng.samples] == [("600004", D[2], "题材甲")]


# ── 盘中 ──

def test_minute_readings_use_only_bars_up_to_k():
    b = bars([(930, 10.0), (931, 10.2), (932, 10.4, 10.6, 10.3, 10.5), (935, 11.0), (936, 10.8, 11.0, 10.7, 10.9), (937, 11.0)],
             auc=(10.1, 200), vol=100)
    me = intraday.Minute(b, 10.0, 11.0, prev_vol=1_000_000, avg5_vol=2_400_000, float_shares=1000)
    k = me.t.index(932)
    assert me.value("i_time", 0) == 925 and me.value("auction_pct", k) == pytest.approx(1.0)
    assert me.value("auction_vol_ratio", k) == pytest.approx(200 * 100 / 1_000_000 * 100)
    assert me.value("auction_amt", k) == pytest.approx(10.1 * 200 * 100 / 1e8)
    assert me.value("rt_pct", k) == pytest.approx(5.0) and me.value("day_high_pct", k) == pytest.approx(6.0)
    assert me.value("day_low_pct", k) == pytest.approx(0.0) and me.value("off_high", k) == pytest.approx(1.0)
    assert me.value("window_pct", k, 2) == pytest.approx((10.5 / 10.0 - 1) * 100)         # 2 分钟前是 09:30 那根
    assert me.value("speed", me.t.index(935)) == pytest.approx((11.0 / 10.0 - 1) * 100)   # 5 分钟前是 09:30
    vwap = (10.1 * 200 + (10.0 + 10.2 + 10.5) * 100) / 500
    assert me.value("vs_vwap", k) == pytest.approx((10.5 / vwap - 1) * 100)
    assert me.value("i_sealed", me.t.index(935)) is True and me.value("i_zb", me.t.index(936)) is True
    assert [me.value("i_open_times", me.t.index(t)) for t in (935, 936, 937)] == [0, 1, 1]
    assert me.value("i_vol_ratio", k) == pytest.approx((500 * 100 / 3) / (2_400_000 / 240))
    assert me.value("i_turnover", k) == pytest.approx(500 * 100 / (1000 * 1e4) * 100)
    assert me.value("i_seal_fund", k) is None
    # 无前视：把 k 之后的线全改掉，k 及之前的读数不变
    later = copy.deepcopy(b)
    for key in ("o", "h", "l", "c"):
        later[key][3:] = [5.0] * 3
    other = intraday.Minute(later, 10.0, 11.0, prev_vol=1_000_000, avg5_vol=2_400_000, float_shares=1000)
    for ind in ("rt_pct", "day_high_pct", "off_high", "vs_vwap", "i_vol_ratio", "i_open_times", "speed"):
        assert me.value(ind, k) == other.value(ind, k), ind


def scan(b: dict, groups: list[list[dict]], up: float = 11.0, **kw: Any) -> dict:
    me = intraday.Minute(b, 10.0, up, prev_vol=1e6)
    return intraday.scan_buy(me, groups, lambda c, k: _cmp(me.value(c["ind"], k, c.get("param")), c), slippage=kw.get("slippage", 0.0),
                             skip_limit=kw.get("skip_limit", True))


def _cmp(value: Any, c: dict) -> Optional[bool]:
    from backtest.tactics.engine import compare
    return compare(value, c["op"], c["value"])


def test_scan_buy_fills_at_next_bar_open_groups_any_items_all_same_minute():
    b = bars([(930, 10.0), (931, 10.3), (932, 10.35, 10.5, 10.3, 10.45), (933, 10.2), (934, 10.6), (935, 10.7)])
    g_pct = [cond("rt_pct", ">=", 3)]
    out = scan(b, [g_pct])
    # 09:31 那根收盘才满足（3%），成交在 09:32 的开盘价 10.35，不是 09:31 的收盘价
    assert (out["status"], out["signal_time"], out["time"], out["price"], out["group"]) == ("filled", 931, 932, 10.35, 0)
    assert out["peak"] == 10.7
    # 组内要同一分钟全部满足：涨幅 ≥ 3% 且时间 ≥ 09:33 → 09:33 那根只有 2%，要等到 09:34（6%），成交在 09:35
    out = scan(b, [[cond("rt_pct", ">=", 3), cond("i_time", ">=", 933)]])
    assert (out["signal_time"], out["time"], out["price"]) == (934, 935, 10.7)
    # 组间任一：第二组先满足就按第二组
    out = scan(b, [[cond("rt_pct", ">=", 50)], [cond("i_time", ">=", 930)]])
    assert (out["group"], out["signal_time"], out["time"], out["price"]) == (1, 930, 931, 10.3)
    assert scan(b, [[cond("rt_pct", ">=", 50)]])["status"] == "no_trigger"
    # 最后一根线上才满足：没有下一分钟可成交
    assert scan(b, [[cond("i_time", ">=", 935)]])["status"] == "no_trigger"
    # 无前视：成交那一根之后的线怎么变，成交价和时刻都不变
    changed = copy.deepcopy(b)
    for key in ("o", "h", "l", "c"):
        changed[key][3:] = [9.0, 9.0, 9.0]
    again = scan(changed, [g_pct])
    assert (again["time"], again["price"]) == (932, 10.35)


def test_scan_buy_limit_up_blocks_then_waits_and_auction_trigger_and_cutoff():
    # 触发后下一分钟开在涨停价：买不进，等下一次触发
    b = bars([(930, 10.5), (931, 11.0), (932, 11.0), (933, 10.8), (934, 10.9)])
    out = scan(b, [[cond("rt_pct", ">=", 5)]])
    assert (out["status"], out["signal_time"], out["time"], out["price"]) == ("filled", 932, 933, 10.8)
    sealed = bars([(930, 10.5), (931, 11.0), (932, 11.0), (933, 11.0)])
    assert scan(sealed, [[cond("rt_pct", ">=", 5)]])["status"] == "limit_open"
    assert scan(sealed, [[cond("rt_pct", ">=", 5)]], skip_limit=False)["status"] == "filled"
    # 竞价弱转强模板：09:25 撮合完触发，按 09:30 第一根的开盘价买
    b = bars([(930, 10.25, 10.4, 10.2, 10.3), (931, 10.4)], auc=(10.2, 500))
    group = [cond("auction_pct", "between", [1, 7]), cond("auction_vol_ratio", ">=", 3), cond("i_time", "<=", 925)]
    out = scan(b, [group])
    assert (out["status"], out["signal_time"], out["time"], out["price"]) == ("filled", 925, 930, 10.25)
    assert scan(bars([(930, 10.25), (931, 10.4)]), [group])["status"] == "no_trigger"      # 没有竞价成交
    # 14:57 起不成交
    late = bars([(1455, 10.0), (1456, 10.5), (1457, 10.6), (1500, 10.6)])
    out = scan(late, [[cond("rt_pct", ">=", 5)]])
    assert out["status"] == "no_trigger"
    assert scan(late, [[cond("i_time", ">=", 1455)]])["time"] == 1456
    # 滑点：买入加价，不超过涨停价
    out = scan(bars([(930, 10.0), (931, 10.3), (932, 10.99)]), [[cond("rt_pct", ">=", 3)]], slippage=0.01, skip_limit=False)
    assert out["price"] == 11.0


def buy_group_tactic(groups: list[list[dict]], **over: Any) -> dict:
    return tactic(buy_groups=[{"name": f"组{i + 1}", "items": g} for i, g in enumerate(groups)], hold_days=[2], default_hold=2, **over)


def test_buy_groups_validation_and_rule_text():
    t = buy_group_tactic([[cond("rt_pct", ">=", 3), cond("vs_vwap", ">=", 0)], [cond("window_pct", ">=", 2, param=10)]])
    assert validate(t) == []
    n = normalize(t)
    assert n["fill"]["at"] == "intraday" and n["buy_groups"][0]["items"][0]["offset"] == 0
    text = "\n".join(render_text(t))
    assert "【盘中买点】第 1 组「组1」（同一分钟全部满足）实时涨幅 ≥ 3%；相对分时均价 ≥ 0%" in text
    assert "时段内涨幅（近 10 分钟） ≥ 2%" in text and "按触发后下一分钟的开盘价买入" in text and "缺分钟数据" in text
    msgs = lambda x: [e["message"] for e in validate(x)]            # noqa: E731
    assert any("最多 5 组" in m for m in msgs(buy_group_tactic([[cond("rt_pct")]] * 6)))
    assert any("至少要有一条盘中条件" in m for m in msgs(tactic(buy_groups=[{"items": []}])))
    assert any("只能放在盘中买点组里" in m for m in msgs(tactic(stock={"mode": "all", "items": [cond("rt_pct")]})))
    assert any("个股层（盘后）" in m for m in msgs(buy_group_tactic([[cond("pct")]])))
    assert any("不支持日偏移" in m for m in msgs(buy_group_tactic([[cond("rt_pct", offset=-1)]])))
    assert any("要先填盘中买点组" in m for m in msgs(tactic(fill={"at": "intraday"})))


def test_engine_intraday_buy_no_minute_no_trigger_and_fields():
    stocks = {**FILL, "600001": {1: "zt", 2: (11.0, 11.6, 10.9, 11.5)}, "600002": {1: "zt", 2: (11.0, 11.2, 10.9, 11.0)},
              "600003": {1: "zt", 2: (11.0, 11.5, 11.0, 11.4)}, "600004": {4: "zt"}}
    minute = {2: {"600001": bars([(930, 11.0), (931, 11.4), (932, 11.45, 11.6, 11.4, 11.5), (1500, 11.5)]),
                  "600002": bars([(930, 11.0), (931, 11.1), (1500, 11.0)])},
              5: {}}
    days = build(8, stocks, amounts={"600001": 4e8, "600002": 3e8, "600003": 2e8}, minute=minute)
    eng = engine_on(days, buy_group_tactic([[cond("rt_pct", ">=", 3)]]))
    got = {s.code: s for s in eng.samples}
    a = got["600001"]
    assert (a.status, a.buy_date, a.buy_px, a.buy_time, a.buy_group) == ("filled", D[2], 11.45, 932, 0)
    assert a.legs[2].peak == 11.6                                           # 买入后的最高价只算成交之后的线
    assert got["600002"].status == "no_trigger"                             # 有分钟线，买点没触发
    assert got["600003"].status == "no_minute"                              # 那天有分钟数据，但这只不在分钟池
    assert got["600004"].status == "no_minute"                              # 买入日的分钟池是空的
    # 报告里的漏斗能对上
    from backtest.tactics import report
    body = report.build(eng, normalize(buy_group_tactic([[cond("rt_pct", ">=", 3)]])), 0.0)
    f = {i["id"]: i["count"] for i in body["funnel"]["items"]}
    assert (f["no_minute"], f["no_trigger"], f["counted"]) == (2, 1, 1) and body["funnel"]["sum_matches"]
    sample = next(s for s in body["samples"] if s["code"] == "600001")
    assert sample["buy_time"] == 932 and sample["buy_group"] == 0


def test_engine_without_minute_data_at_all_marks_no_minute():
    days = build(5, {**FILL, "600001": {1: "zt"}})                          # 一天分钟数据都没挂
    eng = engine_on(days, buy_group_tactic([[cond("rt_pct", ">=", 0)]]))
    assert [s.status for s in eng.samples] == ["no_minute"]


# ── 新卖点 ──

def hold_tactic(exits: list[dict], hold: int = 6, **over: Any) -> dict:
    return tactic(exits=exits, hold_days=[hold], default_hold=hold, **over)


def test_exit_below_vwap_sells_at_next_minute_open_and_skips_days_without_minute():
    stocks = {**FILL, "600001": {1: "zt", 3: (11.0, 11.2, 10.5, 10.6)}}
    # 买入次日（第 3 天）：09:40 收盘价跌到均价下方 1% 以上，按 09:41 的开盘价 10.7 卖
    m = bars([(931, 11.0), (935, 11.2), (940, 10.8), (941, 10.7, 10.7, 10.5, 10.6), (1500, 10.6)])
    days = build(10, stocks, minute={3: {"600001": m}})
    t = hold_tactic([{"type": "below_vwap", "pct": 1, "after": 935}])
    assert validate(t) == [] and "跌破分时均价（09:35 起" in "\n".join(render_text(t))
    eng = engine_on(days, t)
    leg = eng.samples[0].legs[6]
    assert (leg.reason, leg.sell_date, leg.sell_px) == ("below_vwap", D[3], 10.7)
    # after 之前的跌破不算
    eng = engine_on(days, hold_tactic([{"type": "below_vwap", "pct": 1, "after": 1000}]))
    assert eng.samples[0].legs[6].reason == "expire"
    # 那天没有分钟数据：不判，记一个「持仓·日」
    eng = engine_on(build(10, stocks), t)
    assert eng.samples[0].legs[6].reason == "expire" and eng.minute_missing_days == 6
    errs = [e["path"] for e in validate(hold_tactic([{"type": "below_vwap", "pct": 9, "after": 1200}]))]
    assert errs == ["exits[0].pct", "exits[0].after"]


def test_exit_board_break_watch_waits_for_reseal():
    # 第 1 天涨停入选，第 2 天买；第 3 天断板 → 观察 2 天；第 4 天重新涨停（观察取消）；第 5 天再断板，第 6、7 天都没回封 → 第 7 天收盘卖
    stocks = {**FILL, "600001": {1: "zt", 2: "zt", 4: "zt"}}
    days = build(12, stocks)
    t = hold_tactic([{"type": "board_break", "when": "watch", "days": 2}], hold=9, fill={"at": "close", "skip_limit_open": False, "defer_days": 0})
    assert validate(t) == [] and "之后 2 个交易日内没有重新涨停" in "\n".join(render_text(t))
    assert engine_on(days, t).samples[0].status == "limit_open"
    eng = Engine(normalize(t), Config(commission=0, slippage=0, strict=False))
    for day in as_light(days):
        eng.feed(day, "select")
    eng.finish()
    first = eng.samples[0]
    assert first.buy_date == D[2] and (first.legs[9].reason, first.legs[9].sell_date) == ("board_break", D[7])
    assert [e["path"] for e in validate(hold_tactic([{"type": "board_break", "when": "same_day", "days": 2}]))] == ["exits[0].days"]


def test_exit_theme_fade_and_custom_holding_conditions():
    days = theme_days(10)
    # 600002 在题材甲入池那天（第 2 天）入选，第 3 天开盘买；买入当天收盘题材就退下了 → 最早第 4 天开盘卖
    t = hold_tactic([{"type": "theme_fade", "drop": 2, "when": "observe"}], stock={"mode": "all", "items": [ZT, cond("lb", "between", [1, 1])]},
                    rank={"by": "amount", "dir": "desc", "top": 5, "skip_prev_selected": False})
    assert validate(t) == []
    eng = engine_on(days, t)
    s = next(x for x in eng.samples if x.code == "600002")
    assert s.theme == "题材甲" and (s.legs[6].reason, s.legs[6].sell_date, s.legs[6].sell_at) == ("theme_fade", D[4], "open")
    # 自定义：持有期最高浮盈 ≥ 5% 且自峰值回撤 ≥ 3%（持仓层）且上涨占比 ≥ 0（大盘层）→ 收盘确认后次日开盘卖
    stocks = {**FILL, "600001": {1: "zt", 3: (11.0, 11.8, 11.0, 11.7), 4: (11.7, 11.7, 11.2, 11.3)}}
    days = build(9, stocks)
    t = hold_tactic([{"type": "custom", "mode": "all", "items": [cond("hold_peak_pct", ">=", 5), cond("hold_drawdown_pct", ">=", 3),
                                                                 cond("up_ratio", ">=", 0)]}])
    assert validate(t) == [] and "自定义条件（全部满足）持有期最高浮盈 ≥ 5%" in "\n".join(render_text(t))
    eng = engine_on(days, t)
    leg = eng.samples[0].legs[6]
    assert (leg.reason, leg.sell_date, leg.sell_px) == ("custom", D[5], 11.3)       # 峰值 11.8，11.3 回撤 4.2%
    # 未创新高天数
    t = hold_tactic([{"type": "custom", "items": [cond("hold_no_high_days", ">=", 2)], "when": "observe"}])
    leg = engine_on(days, t).samples[0].legs[6]
    assert (leg.reason, leg.sell_date, leg.sell_at) == ("custom", D[6], "open")     # 第 3 天创新高，第 5 天满 2 天，次日开盘卖
    bad = validate(hold_tactic([{"type": "custom", "items": [cond("acct_holdings", ">=", 1), cond("rt_pct", ">=", 1)]}]))
    assert len(bad) == 2 and "账户层" in bad[0]["message"] and "盘中" in bad[1]["message"]


# ── 模式：佣金、手数、分红、区间后跟踪、多日账本、盘中 ──

def mode(*strategies: dict, **over: Any) -> dict:
    base: dict[str, Any] = {"name": "测试模式", "strategies": list(strategies) or [{"tactic": hold_tactic([], 3), "lot": 2}],
                            "default_tier": 10, "max_holdings": 5, "max_per_stock": 10, "pick_cap": 10}
    base.update(over)
    return base


def run(days: list[dict], m: dict, start: int = 0, end: int = -1, **kw: Any) -> dict:
    kw.setdefault("config", FREE)
    kw.setdefault("capital", 100_000)
    out = run_mode_days(m, days, D[start], days[end]["date"], **kw)
    assert out["funnel"]["sum_matches"] and out["capital"]["pnl_matches"], out["capital"]
    return out


def test_min_commission_five_yuan_and_return_from_cash_flows():
    days = build(8, {**FILL, "600001": {1: "zt"}})
    cfg = Config(commission=0.00025, slippage=0.0)
    out = run(days, mode({"tactic": hold_tactic([], 2), "lot": 1}), config=cfg, capital=20_000)
    s = next(x for x in out["samples"] if x["status"] == "counted")
    # 每只 10% = 2000 元，买入价 11：佣金按比例只有 0.5 元，按 5 元收 → 只买得起 100 股（200 股要 2205 元）
    assert s["shares"] == 100 and s["buy_commission"] == 5.0 and s["sell_commission"] == 5.0
    buy_cost = 1100 * (1 + 0.00001) + 5
    assert s["amount"] == pytest.approx(buy_cost, abs=0.01)
    proceeds = 1100 * (1 - 0.00001 - 0.0005) - 5
    assert s["pnl"] == pytest.approx(proceeds - buy_cost, abs=0.01)
    assert s["return_pct"] == pytest.approx((proceeds / buy_cost - 1) * 100, abs=0.01)      # 按现金进出算，含两头的最低佣金
    assert out["capital"]["final"] == pytest.approx(20_000 + proceeds - buy_cost, abs=0.02)
    # 佣金比例是 0 时不收最低佣金
    free = run(days, mode({"tactic": hold_tactic([], 2), "lot": 1}), capital=20_000)
    assert next(x for x in free["samples"] if x["status"] == "counted")["buy_commission"] == 0.0


def test_lot_rules_star_board_200_then_single_shares_bse_100_then_single():
    stocks = {**FILL, "600001": {1: "zt"}, "688001": {1: (10.0, 12.0, 10.0, 12.0)}, "920001": {1: (10.0, 13.0, 10.0, 13.0)}}
    days = build(7, stocks, amounts={"688001": 9e8, "920001": 8e8, "600001": 7e8})
    out = run(days, mode({"tactic": hold_tactic([], 2), "lot": 0.26}), capital=100_000)
    got = {s["code"]: s for s in out["samples"] if s["status"] == "counted"}
    assert got["600001"]["shares"] == 200                                    # 2600 元 ÷ 11 = 236 → 200（100 股一手）
    assert got["688001"]["shares"] == 216                                    # 2600 ÷ 12 = 216.6 → 216（1 股递增）
    assert got["920001"]["shares"] == 199                                    # 2600 ÷ 13.00013 → 199（北交所 100 股起、1 股递增）
    # 科创板不够 200 股：买不了
    small = run(days, mode({"tactic": hold_tactic([], 2), "lot": 0.2}), capital=100_000)
    st = {s["code"]: s["status"] for s in small["samples"]}
    assert st["688001"] == "no_quota" and st["600001"] == "counted" and st["920001"] == "counted"


def test_cash_dividend_and_bonus_shares_are_booked_separately():
    # 600001：第 3 天除权，10 派 5 元送 10 股（前收 11 → 参考价 (11 − 0.5) / 2 = 5.25）
    cap = capital_src.Capital({"600001": {"cap": [[D[0], 1000.0, 1000.0]], "div": [[D[3], 5.0, 10.0, 0.0, 0.0]], "before": None},
                               "600002": {"cap": [[D[0], 1000.0, 1000.0]], "div": [], "before": None}})
    stocks = {**FILL, "600001": {1: "zt", 3: (5.25, 5.25, 5.25, 5.25, 5.25)}, "600002": {1: "zt", 3: (5.5, 5.5, 5.5, 5.5, 5.5)}}
    days = build(8, stocks, cap=cap, amounts={"600001": 5e8, "600002": 4e8})
    assert days[3]["xdiv"] == {"600001": [5.0, 10.0, 0.0, 0.0]}
    out = run(days, mode({"tactic": hold_tactic([], 3), "lot": 1}), capital=110_100)
    a = next(s for s in out["samples"] if s["code"] == "600001")
    assert a["shares"] == 1000 and a["shares_sold"] == 2000 and a["dividends"] == 500.0
    assert a["pnl"] == pytest.approx(2000 * 5.25 * (1 - 0.00001 - 0.0005) + 500 - 11000 * 1.00001, abs=0.01)
    assert out["capital"]["dividends"] == 500.0 and out["capital"]["dividend_log"][0]["bonus_shares"] == 1000
    point = next(p for p in out["curve"] if p["date"] == D[3])
    assert point["dividends"] == 500.0 and point["market_value"] == pytest.approx(2000 * 5.25 + 1000 * 5.5 * 2, abs=0.01)
    # 600002 没有分红明细：除权因子折进持仓（1000 股 × 5.5 × 2）
    b = next(s for s in out["samples"] if s["code"] == "600002")
    assert b["shares_sold"] == 1000 and b["dividends"] == 0.0 and b["pnl"] == pytest.approx(11000 * (1 - 0.00051) - 11000 * 1.00001, abs=0.01)


def test_positions_open_at_range_end_are_tracked_to_exit_without_new_picks():
    stocks = {**FILL, "600001": {1: "zt", 4: (11.0, 12.0, 11.0, 12.0)}, "600002": {4: "zt"}}
    days = build(10, stocks)
    out = run(days, mode({"tactic": hold_tactic([], 4), "lot": 2}), end=3)          # 区间到第 3 天；第 2 天买、第 6 天到期
    assert out["curve"][-1]["date"] == D[3] and out["capital"]["final"] == pytest.approx(100_000, abs=1)   # 只差买入的过户费
    tr = out["capital"]["tracked"]
    assert (tr["through"], tr["days"], tr["still_holding"]) == (D[6], 3, 0) and [p["date"] for p in tr["curve"]] == [D[4], D[5], D[6]]
    s = out["samples"]
    assert len(s) == 1 and (s[0]["status"], s[0]["sell_date"], s[0]["sell_price"]) == ("counted", D[6], 12.0)   # 区间后的涨停股 600002 没有被选
    assert tr["final"] == pytest.approx(100_000 + s[0]["pnl"], abs=0.02) and out["capital"]["realized_pnl"] == s[0]["pnl"]
    # 面板到头还没卖掉：留在「还在持有」，浮盈记到面板最后一天
    short = run(days[:6], mode({"tactic": hold_tactic([], 4), "lot": 2}), end=3)
    assert short["samples"][0]["status"] == "holding" and short["samples"][0]["float_as_of"] == D[5]
    assert short["capital"]["tracked"]["through"] == D[5] and short["capital"]["tracked"]["still_holding"] == 1


def test_book_advances_many_days_at_once_with_per_day_steps_and_resume_matches():
    stocks = {**FILL, "600001": {1: "zt"}, "600002": {3: "zt"}, "600003": {5: "zt", 6: "zt"}}
    days = build(10, stocks)
    m = mode({"tactic": hold_tactic([{"type": "stop_loss", "pct": 5}], 2), "lot": 2})
    whole = book_days(m, days, D[0], config=FREE, capital=100_000)
    assert [s["date"] for s in whole["steps"]] == D[:10]
    by_date = {s["date"]: s for s in whole["steps"]}
    assert [b["code"] for b in by_date[D[2]]["buys_list"]] == ["600001"] and [x["code"] for x in by_date[D[4]]["sells_list"]] == ["600001"]
    assert by_date[D[4]]["buys"] == 1 and by_date[D[9]]["equity"] == whole["sim"]["equity"]
    # 先记到第 4 天，再带着状态一次推进 5 天：和从头算一样
    first = book_days(m, days[:5], D[0], config=FREE, capital=100_000)
    more = book_days(m, days, D[0], config=FREE, capital=100_000, state=first["state"])
    assert [s["date"] for s in more["steps"]] == D[5:10]
    assert more["sim"]["equity"] == whole["sim"]["equity"] and more["sim"]["holdings"] == whole["sim"]["holdings"]
    assert more["state"]["samples"] == whole["state"]["samples"] and more["steps"] == whole["steps"][5:]
    # 持仓的新读数、最晚卖出日（没有日历时按工作日估，有日历时不标估计）
    held = book_days(m, days[:7], D[0], config=FREE, capital=100_000)
    h = held["sim"]["holdings"][0]
    assert h["code"] == "600003" and {"hold_peak_pct", "hold_drawdown_pct", "hold_no_high_days"} <= set(h)
    plan = held["sim"]["plan"]["holdings"][0]
    assert plan["latest_sell_date_estimated"] is True and "按工作日推算" in plan["latest_sell_text"]
    cal = book_days(m, days[:7], D[0], config=FREE, capital=100_000, calendar=lambda after, n: ([D[9]], True))
    plan = cal["sim"]["plan"]["holdings"][0]
    assert plan["latest_sell_date"] == D[9] and plan["latest_sell_date_estimated"] is False and "休市安排" in plan["latest_sell_text"]
    assert held["sim"]["open_gate"]["statement"] and held["sim"]["account"]["acct_bought_today"] == 1.0
    # 今天买进的仓位（%）= 当日买入金额 ÷ 前一交易日收盘总资产 × 100，和当天买入流水对得上
    bought = held["sim"]["account"]["acct_bought_pct"]
    assert "acct_bought_tenths" not in held["sim"]["account"] and 0 < bought <= 100
    assert bought == pytest.approx(sum(b["amount"] for b in held["sim"]["buys_today"]) / held["steps"][-2]["equity"] * 100, abs=1e-3)


def test_mode_intraday_buy_round_and_funnel():
    stocks = {**FILL, "600001": {1: "zt", 2: (11.0, 11.6, 10.9, 11.5)}, "600002": {1: "zt", 2: (11.0, 11.2, 10.9, 11.0)},
              "600003": {1: "zt"}}
    minute = {2: {"600001": bars([(930, 11.0), (935, 11.4), (936, 11.45), (1500, 11.5)]),
                  "600002": bars([(930, 11.0), (931, 11.35), (932, 11.1), (1500, 11.0)])}}
    days = build(8, stocks, amounts={"600001": 4e8, "600002": 3e8, "600003": 2e8}, minute=minute)
    t = buy_group_tactic([[cond("rt_pct", ">=", 3)]])
    out = run(days, mode({"tactic": t, "lot": 2}, max_holdings=1))
    st = {s["code"]: s for s in out["samples"]}
    # 600002 先触发（09:31 → 09:32 成交），虽然按成交额排在后面；只有一个名额，600001 被挤掉
    assert st["600002"]["status"] == "counted" and st["600002"]["buy_time"] == 932 and st["600002"]["buy_price"] == 11.1
    assert st["600001"]["status"] == "crowded" and st["600003"]["status"] == "no_minute"
    f = {i["id"]: i["count"] for i in out["funnel"]["items"]}
    assert (f["no_minute"], f["crowded"], f["counted"]) == (1, 1, 1)


def test_mode_intraday_risk_sells_at_next_minute_and_blocks_later_buys():
    stocks = {**FILL, "600001": {1: "zt", 3: (11.0, 11.0, 10.2, 10.3)}, "600002": {2: "zt"}}
    minute = {3: {"600001": bars([(931, 11.0), (1000, 10.4), (1001, 10.35), (1500, 10.3)])}}
    days = build(8, stocks, minute=minute)
    rule = {"when": "intraday", "at": 1000, "conditions": [cond("acct_day_pnl_pct", "<=", -1)], "action": "clear_all"}
    close_buyer = hold_tactic([], 4, fill={"at": "close", "skip_limit_open": False, "defer_days": 0})
    m = mode({"tactic": close_buyer, "lot": 5}, risk=[rule])
    assert validate_mode(m) == []
    out = run(days, m)
    a = next(s for s in out["samples"] if s["code"] == "600001")
    # 第 2 天收盘买 4500 股 @ 11；第 3 天 10:00 价 10.4 → 账户当日 −2.7%，按 10:01 的开盘价 10.35 卖
    assert (a["status"], a["sell_date"], a["sell_price"], a["exit_reason"]) == ("counted", D[3], 10.35, "盘中风控卖出")
    b = next(s for s in out["samples"] if s["code"] == "600002")
    assert b["status"] == "no_open"                                          # 触发后当天不再买（它是收盘买的）
    log = out["risk_log"][0]
    assert (log["when"], log["at"], log["sell"]) == ("intraday", 1000, ["600001"]) and log["account"]["acct_day_pnl_pct"] < -1
    # 校验：盘中风控只收账户层的四个读数，要有 at
    bad = mode(risk=[{"when": "intraday", "conditions": [cond("zt_count", ">=", 1)], "action": "clear_all"},
                     {"when": "intraday", "at": 1000, "conditions": [cond("acct_candidates", ">=", 1)], "action": "sell_matched"}])
    paths = {e["path"] for e in validate_mode(bad)}
    assert {"risk[0].at", "risk[0].conditions[0].ind", "risk[1].conditions[0].ind", "risk[1].action"} <= paths


def test_mode_risk_sell_matched_by_holding_conditions_and_open_gate_enforce():
    stocks = {**FILL, "600001": {1: "zt", 3: (11.0, 11.0, 10.3, 10.4)}, "600002": {1: "zt"}, "600003": {3: "zt"}}
    days = build(11, stocks, amounts={"600001": 4e8, "600002": 3e8})
    rule = {"conditions": [cond("hold_float_pct", "<=", -5)], "action": "sell_matched"}
    out = run(days, mode({"tactic": hold_tactic([], 5), "lot": 2}, risk=[rule]))
    st = {s["code"]: s for s in out["samples"]}
    assert (st["600001"]["sell_date"], st["600001"]["exit_reason"]) == (D[4], "风控卖出（持仓条件满足）")     # 第 3 天收盘浮亏 5.5%，次日开盘卖
    assert st["600002"]["sell_date"] == D[7]                                 # 没满足条件的照常持有到期
    assert validate_mode(mode(risk=[{"conditions": [cond("hold_float_pct", "<=", -5)], "action": "clear_all"}]))[0]["path"] == "risk[0].action"
    assert validate_mode(mode(risk=[{"conditions": [cond("zt_count", ">=", 1)], "action": "sell_matched"}]))[0]["path"] == "risk[0].conditions"
    # 开仓判定：自己配一条绝对规则（涨停家数 ≥ 1 就算高风险）并让它生效 → 次日不开新仓
    gate_cfg = {"rules": [{"ind": "zt_count", "op": ">=", "value": 1}], "enforce": True}
    blocked = run(days, mode({"tactic": hold_tactic([], 5), "lot": 2}, open_gate=gate_cfg))
    assert {s["status"] for s in blocked["samples"]} == {"no_open"}
    shown = run(days, mode({"tactic": hold_tactic([], 5), "lot": 2}, open_gate={**gate_cfg, "enforce": False}))
    assert {s["status"] for s in shown["samples"]} == {"counted"}
    assert validate_mode(mode(open_gate={"risk": {"low_min": 1}}))[0]["path"] == "open_gate.risk"


DRAWDOWN = {"conditions": [cond("hold_drawdown_pct", ">=", 5)], "action": "sell_matched"}
RISK_SOLD = "风控卖出（持仓条件满足）"
CLOSE_BUY = {"at": "close", "skip_limit_open": True, "defer_days": 0}


@pytest.mark.parametrize("rule", [DRAWDOWN, {"conditions": [cond("hold_peak_pct", ">=", 5)], "action": "sell_matched"}])
def test_mode_close_buy_ignores_the_high_made_before_buying(rule):
    # 第 2 天最高 12、收 10.95，按收盘价买：买入前的 12 不是持有期高点，回撤和最高浮盈都是 0
    days = build(11, {**FILL, "600001": {1: "zt", 2: (11.0, 12.0, 10.9, 10.95)}})
    s = run(days, mode({"tactic": hold_tactic([], 5, fill=CLOSE_BUY), "lot": 2}, risk=[rule]))["samples"][0]
    assert (s["buy_date"], s["buy_price"]) == (D[2], 10.95)
    assert (s["sell_date"], s["exit_reason"]) == (D[7], "到期卖出")


def test_mode_intraday_buy_ignores_the_high_made_before_buying():
    # 09:30 到过 12，09:35 回到 11 触发、09:36 按 11 买：买入后最高只有 11
    minute = {2: {"600001": bars([(930, 12.0), (935, 11.0), (936, 11.0), (1500, 10.95)])}}
    days = build(11, {**FILL, "600001": {1: "zt", 2: (12.0, 12.0, 10.95, 10.95)}}, minute=minute)
    t = {**buy_group_tactic([[cond("rt_pct", "<=", 1)]]), "hold_days": [5], "default_hold": 5}
    s = run(days, mode({"tactic": t, "lot": 2}, risk=[DRAWDOWN]))["samples"][0]
    assert (s["buy_date"], s["buy_time"], s["buy_price"]) == (D[2], 936, 11.0)
    assert (s["sell_date"], s["exit_reason"]) == (D[7], "到期卖出")


def test_mode_close_buy_still_sells_on_drawdown_from_the_high_after_buying():
    # 第 3 天到过 11.6，第 4 天收 10.95：从买入后的高点回落 5.6%，第 5 天开盘卖
    path = {1: "zt", 2: (11.0, 12.0, 10.9, 10.95), 3: (10.95, 11.6, 10.95, 11.5), 4: (11.5, 11.5, 10.9, 10.95)}
    days = build(11, {**FILL, "600001": path})
    s = run(days, mode({"tactic": hold_tactic([], 5, fill=CLOSE_BUY), "lot": 2}, risk=[DRAWDOWN]))["samples"][0]
    assert (s["buy_date"], s["sell_date"], s["exit_reason"]) == (D[2], D[5], RISK_SOLD)


def test_mode_open_buy_counts_the_buy_day_high():
    # 开盘 11 买，当天到过 12、收 10.95：回撤 8.75%，第 3 天开盘卖
    days = build(11, {**FILL, "600001": {1: "zt", 2: (11.0, 12.0, 10.9, 10.95)}})
    s = run(days, mode({"tactic": hold_tactic([], 5), "lot": 2}, risk=[DRAWDOWN]))["samples"][0]
    assert (s["buy_date"], s["sell_date"], s["exit_reason"]) == (D[2], D[3], RISK_SOLD)


def test_gate_readings_carry_units_for_display():
    """逐项、判据、绝对规则都带读数单位，页面据此写成 22 家、1.58%；目录里没有的主线题材家数、上证距 20 日均线也有。"""
    out = gate.evaluate({"zt_count": 60, "main_zt_count": 22, "sh_ma20_dist": 1.58, "main_dt_count": 1, "sh_index_pct": -0.21})
    units = {i["ind"]: i["unit"] for i in out["emotion"]["items"] + out["score"]["items"]}
    assert units["zt_count"] == "家" and units["main_zt_count"] == "家" and units["sh_ma20_dist"] == "%" and units["emotion_index"] == "分"
    assert {c["ind"]: c["unit"] for c in out["long_short"]["criteria"]}["sh_index_pct"] == "%"
    assert {r["ind"]: r["unit"] for r in out["rules"]} == {"main_dt_count": "家", "leader_dt_count": "只", "prev_top_dt": ""}
    assert set(gate.UNITS) == set(gate.LABELS)
    # 判据、规则文字里的阈值也带单位
    assert [c["text"] for c in out["long_short"]["criteria"]][:2] == ["上证指数涨跌幅 ≥ 0%", "上涨占比 ≥ 50%"]
    assert [r["text"] for r in out["rules"]] == ["主线题材跌停家数 ≥ 2 家", "龙头跌停只数 ≥ 2 只", "昨日最高板今日跌停：是"]
