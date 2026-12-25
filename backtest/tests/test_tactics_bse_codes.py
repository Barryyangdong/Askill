"""北交所换代码（2025-05-06 先换 6 只、2025-10-09 换完其余 242 只）：面板从头到尾按现在的代码存，同一只股票的连板、上市天数、
近 250 日次数、除权因子、龙虎榜和持仓都不在换代码那天断开；用户带来的老代码照样认得。不联网、不读 .local。"""
from __future__ import annotations

import json
from datetime import date, datetime
from typing import Any, Optional

import pytest

from backtest.tactics import extras, lab, panel, readings
from backtest.tactics.bse_codes import CODE_MAP_PATH, current_code
from backtest.tactics.limits import NameHistory, is_stock, limit_prices
from backtest.tactics.panel import INDEX_KEY, RAW_COLS, derive_day
from backtest.tactics.report import run_backtest
from backtest.tactics.sources import lhb
from backtest.tactics.today import today_picks
from backtest.tests.test_tactics_lhb_seats import PLAIN, ZHANG
from backtest.tests.test_tactics_support import bar, lhb_get, row_of, tactic

# 真实交易日：2025-09-30 是老代码的最后一天，2025-10-09 起用新代码
D = ["2025-09-25", "2025-09-26", "2025-09-29", "2025-09-30", "2025-10-09", "2025-10-10", "2025-10-13", "2025-10-14"]
SWITCH = 4
OLD, NEW = "831832", "920932"      # 科达自控：后三位撞号，改了第四位，按后三位推会推成别的代码
FILL = {f"6009{i:02d}": {} for i in range(8)}
SWITCHED: dict[str, dict[str, str]] = json.loads(CODE_MAP_PATH.read_text(encoding="utf-8"))["switched"]
OLD_CODES = {new: (old, day) for day, pairs in SWITCHED.items() for old, new in pairs.items()}
AFTER = date(2025, 10, 20)


def packages(stocks: dict[str, dict[int, Any]], absent: Optional[dict[str, set[int]]] = None, *, renamed: bool = True) -> list[dict]:
    """盘后包的样子：北交所股票换代码以前的日子用老代码；停牌的日子整行没有。stocks 按现在的代码写。
    renamed=False 是对照：假如从来没换过代码。"""
    last = {code: 10.0 for code in stocks}
    out = []
    for i, day in enumerate(D):
        rows = []
        for code in stocks:
            if i in (absent or {}).get(code, ()):
                continue
            spec, pc = stocks[code].get(i), last[code]
            if spec == "zt" and code in OLD_CODES:                      # 北交所涨跌幅 30%
                spec = (pc, limit_prices(pc, (0.3, 0.3), code)[0], pc, limit_prices(pc, (0.3, 0.3), code)[0])
            pc, o, h, low, c, vol = bar(spec, pc)
            last[code] = c
            old, switch_day = OLD_CODES.get(code, (code, ""))
            rows.append([old if renamed and day < switch_day else code, f"股票{code[-3:]}", "bj" if code in OLD_CODES else "sh" if code[0] == "6" else "sz",
                         pc, o, h, low, c, vol, 0.0 if vol == 0 else 1e8])
        out.append({"date": day, "source": "synthetic", "cols": RAW_COLS, "rows": sorted(rows),
                    "index": {INDEX_KEY: {"pc": 3000.0, "o": 3000.0, "h": 3000.0, "l": 3000.0, "c": 3000.0, "amt": 1e11}}})
    return out


def derive(raws: list[dict]) -> list[dict]:
    hist = readings.History()
    prev: Optional[dict] = None
    out = []
    for raw in raws:
        prev = derive_day(raw, prev, None, None, None, hist)
        hist.push(prev)
        out.append(prev)
    return out


def test_the_table_covers_every_switched_stock_once():
    assert {day: len(pairs) for day, pairs in SWITCHED.items()} == {"2025-05-06": 6, "2025-10-09": 242}
    table = {old: new for pairs in SWITCHED.values() for old, new in pairs.items()}
    assert len(table) == len(set(table.values())) == 248 and not set(table) & set(table.values())
    names = NameHistory.load()
    for old, new in table.items():
        assert is_stock("bj", old) and old[:2] in ("43", "83", "87") and new.startswith("920"), old
        assert current_code(old) == current_code(new) == new
        # 上市日期来自另一处（东财公司资料）：新代码都查得到，都在 920 号段启用（2024-04-22）以前上市
        assert (names.listed(new) or "9999") < "2024-04-22" and names.listed(old) is None, new
    # 有 26 家后三位也变了：只能查表，不能推
    assert sum(old[3:] != new[3:] for old, new in table.items()) == 26 and table[OLD] == NEW
    assert [current_code(c) for c in ("600519", "000001", "920001", "832000 ", "")] == ["600519", "000001", "920001", "832000 ", ""]


def test_streak_listing_days_and_history_do_not_break_on_the_switch_day():
    stocks = {**FILL, "600001": {3: "zt", 4: "zt"}, NEW: {2: "zt", 3: "zt", 4: "zt", 5: "zt"}, "920489": {3: "zt"}}
    days = derive(packages(stocks))
    rows = [row_of(d, NEW) for d in days]
    assert [r["lb"] for r in rows] == [0, 0, 1, 2, 3, 4, 0, 0]                      # 原来换代码那天从 1 重新数
    assert [d["market"]["max_lb"] for d in days][SWITCH] == 3
    assert days[SWITCH]["market"]["promote_1to2"] == 50.0                            # 前一天两只首板，600001 晋级
    assert [r["zt250"] for r in rows] == [0, 0, 1, 2, 3, 4, 4, 4] and [r["n250"] for r in rows] == list(range(1, 9))
    # 上市天数按交易所的上市日期起算，之后每天加一；原来老代码查不到上市日期
    assert [r["ld"] - rows[0]["ld"] for r in rows] == list(range(8)) and 700 < rows[0]["ld"] < 1300
    assert [r["xr"] for r in rows] == [None] + [1.0] * 7 and not any(r["nolimit"] for r in rows)
    # 每天只有现在的代码，按代码排好；2025-05-06 已经换过的那只全程是新代码
    for day in days:
        codes = [r[0] for r in day["rows"]]
        assert codes == sorted(codes) and {NEW, "920489"} <= set(codes) and not any(c.startswith(("43", "83", "87")) for c in codes)
    # 和「从来没换过代码」逐字段相同
    assert days == derive(packages(stocks, renamed=False))


def test_suspended_across_the_switch_picks_up_where_it_stopped():
    """换代码那天正好停牌的（真实的一只是广道数字：2025-09-12 之后停牌，2025-12-11 复牌已经是新代码），复牌接着停牌前算。
    这里停 09-30 到 10-10，停牌期间除权。"""
    stocks = {**FILL, "920680": {1: "zt", 2: "zt", 6: (7.8, 10.14, 7.8, 10.14, 7.8)}}
    away = {"920680": {3, 4, 5}}
    days = derive(packages(stocks, away))
    before, back = row_of(days[2], "920680"), row_of(days[6], "920680")
    assert (before["lb"], back["lb"], back["ld"] - before["ld"], back["zt250"]) == (2, 3, 1, 3)
    assert before["c"] == 16.9 and back["xr"] == pytest.approx(16.9 / 7.8, abs=1e-4)
    assert days == derive(packages(stocks, away, renamed=False))


def test_old_and_new_code_on_the_same_day_is_refused():
    raw = packages({**FILL, NEW: {}})[SWITCH]
    raw["rows"].append([OLD, *raw["rows"][-1][1:]])
    with pytest.raises(panel.PanelError, match="2025-10-09 .*老代码、新代码各一行"):
        derive_day(raw, None)


def old_panel(root: Any, stocks: dict[str, dict[int, Any]], monkeypatch: Any) -> None:
    """上一版程序留下的面板：换代码以前的日子存着老代码。"""
    with monkeypatch.context() as m:
        m.setattr(panel, "_current_codes", lambda raw: raw)
        m.setattr(panel, "DERIVE_VERSION", panel.DERIVE_VERSION - 1)
        for raw in packages(stocks):
            panel.write_day(raw, root)
        panel.rederive(root=root)


def test_dragon_tiger_match_and_a_holding_across_the_switch(tmp_path, monkeypatch):
    """东财把换代码以前的龙虎榜也改成了新代码。整条重算以后对得上，换代码前一天买进的，换代码那天照常卖出。"""
    board = {"seats": [(*ZHANG, 900, 0), (*PLAIN, 0, 300)]}
    got = lhb.backfill([D[2]], root=tmp_path, pause=0, get=lhb_get({D[2]: {NEW: board, "600001": board, "000001": board}}),
                       sleep=lambda _s: None, today=AFTER.isoformat(), now=lambda: datetime(2025, 10, 20, 20, 0, tzinfo=lhb.TZ_SH))
    assert got["fetched"] == 1
    old_panel(tmp_path, {**FILL, "000001": {}, "600001": {2: "zt"},
                         NEW: {2: "zt", 3: (13.2, 14.0, 13.0, 13.8), 4: (14.0, 14.5, 13.9, 14.3)}}, monkeypatch)
    listed = lambda day: sorted(r["code"] for r in panel.rows_as_dicts(panel.read_day(day, tmp_path)).values() if r["lhb"])  # noqa: E731
    assert listed(D[2]) == ["000001", "600001"]                                      # 改之前：面板里是 831832，对不上
    due = panel.rederive_due(tmp_path)
    assert due and due["since"] == D[0]

    panel.rederive(root=tmp_path)                                                    # 21:00 夜间补齐做的就是这一步
    assert panel.rederive_due(tmp_path) is None and listed(D[2]) == ["000001", "600001", NEW]
    row = row_of(panel.read_day(D[2], tmp_path), NEW)
    assert (row["seat"], row["hot"], row["lb"]) == (["branch", "hot"], ["章盟主"], 1)

    rule = tactic(stock={"mode": "all", "items": [{"ind": "lhb_hot_money", "op": "in", "value": ["章盟主"]}]}, hold_days=[1])
    out = run_backtest({"tactic": rule, "range": {"start": D[0], "end": D[-1]}, "commission_bps": 0, "slippage_pct": 0},
                       root=tmp_path, today=AFTER)
    trade = next(s for s in out["samples"] if s["code"] == NEW)
    assert (trade["event_date"], trade["buy_date"], trade["buy_price"], trade["sell_date"], trade["sell_price"]) == \
        (D[2], D[3], 13.2, D[4], 14.3)


def test_old_codes_from_the_user_still_find_the_stock(tmp_path):
    """自选里存着老代码、旧报告里点开老代码的样本：按现在的代码查，不当成没有这只股票。"""
    for raw in packages({**FILL, "600001": {7: "zt"}, NEW: {3: "zt", 7: "zt"}}):
        panel.write_day(raw, tmp_path)
    panel.rederive(root=tmp_path)
    mine = tactic(pool_exclude=[{"ind": "in_watchlist", "op": "is", "value": False}])
    req = {"tactic": mine, "explain_code": OLD, "context": {"watchlist": [OLD]}}
    with extras.use(extras.load(req, root=tmp_path)):
        out = today_picks(req, root=tmp_path, today=AFTER)
    assert [p["code"] for p in out["picks"]] == [NEW]
    assert (out["explain"]["code"], out["explain"]["status"]) == (NEW, "入选")
    shown = lab.replay({"code": OLD, "date": D[3]}, root=tmp_path)
    assert shown["bars"] == lab.replay({"code": NEW, "date": D[3]}, root=tmp_path)["bars"] and shown["bars"][0]["close"] == 13.0
