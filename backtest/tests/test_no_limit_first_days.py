"""进退市整理期、恢复上市、重新上市的第一天不设涨跌幅：战法面板和通用回测用同一条规则（engines/cn_first_days.py）。
点名的股票用的是盘后包里那几天的真实价格。不联网、不读 .local。"""
from __future__ import annotations

import json
from datetime import date
from typing import Any, Optional

import pytest

from backtest.engines import cn_first_days
from backtest.engines.china_a import ChinaAEngine, _band_for
from backtest.engines.cn_first_days import TABLE_PATH, no_limit_first_day
from backtest.gate import plan_backtest
from backtest.tactics import readings
from backtest.tactics.engine import Config
from backtest.tactics.limits import NameHistory, board_of
from backtest.tactics.panel import INDEX_KEY, RAW_COLS, derive_day
from backtest.tactics.report import run_days
from backtest.tests.test_st_ipo_limits import bar as plain_bar
from backtest.tests.test_tactics_support import row_of, tactic
from scripts import build_no_limit_first_days as builder

TABLE: dict[str, Any] = json.loads(TABLE_PATH.read_text(encoding="utf-8"))
FREE = Config(commission=0.0, slippage=0.0)
DAYS = ["2025-03-03", "2025-03-04", "2025-03-05", "2025-03-06", "2025-03-07", "2025-03-10"]
UNKNOWN = "000858"                                         # 不在对照表里的一只，拿来演进退市整理期


def raw(day: str, *rows: tuple) -> dict:
    """一天的盘后包。rows：(代码, 简称, 前收, 开, 高, 低, 收, 成交量)；另有 8 只天天平盘的陪着。"""
    filler = [(f"6009{i:02d}", f"股票{i:02d}", 10.0, 10.0, 10.0, 10.0, 10.0, 1000) for i in range(8)]
    market = {"6": "sh", "9": "bj"}
    packed = [[code, name, market.get(code[0], "sz"), *prices, vol, 1e8 if vol else 0.0] for code, name, *prices, vol in sorted([*filler, *rows])]
    return {"date": day, "source": "synthetic", "cols": RAW_COLS, "rows": packed,
            "index": {INDEX_KEY: {"pc": 3000.0, "o": 3000.0, "h": 3000.0, "l": 3000.0, "c": 3000.0, "amt": 1e11}}}


def derive(*raws: dict) -> list[dict]:
    hist = readings.History()
    prev: Optional[dict] = None
    out = []
    for item in raws:
        prev = derive_day(item, prev, None, None, None, hist)
        hist.push(prev)
        out.append(prev)
    return out


def free_of_limits(row: dict) -> bool:
    """当天不设涨跌幅：没有涨跌停价，涨停、触板、炸板、跌停一样都不算。"""
    return row["nolimit"] and row["up"] is row["dn"] is None and not any(row[k] for k in ("zt", "touch", "zb", "yz", "dt", "touch_dt"))


# ── 面板 ──

def test_first_delisting_day_is_not_a_limit_down():
    """退市卓朗：1.24 停牌，2025-02-07 进整理期收 0.30（跌 76%），原来记成跌停。第二天起照常 ±10%，那天是真跌停。"""
    halted, first, second, third = derive(
        raw("2025-02-06", ("600225", "*ST卓朗", 1.24, 0.0, 0.0, 0.0, 1.24, 0)),
        raw("2025-02-07", ("600225", "退市卓朗", 1.24, 0.62, 0.62, 0.18, 0.30, 312802266)),
        raw("2025-02-10", ("600225", "退市卓朗", 0.30, 0.27, 0.28, 0.27, 0.27, 61354900)),
        raw("2025-02-11", ("600225", "退市卓朗", 0.27, 0.25, 0.27, 0.24, 0.25, 176385346)))
    assert not row_of(halted, "600225")["nolimit"] and free_of_limits(row_of(first, "600225"))
    after = [row_of(d, "600225") for d in (second, third)]
    assert [(r["nolimit"], r["up"], r["dn"], r["dt"]) for r in after] == [(False, 0.33, 0.27, True), (False, 0.30, 0.24, False)]
    # 大盘读数和新股上市头几天一样：当天整只不计，第二天起计
    assert [(d["market"]["dt_count"], d["market"]["stock_count"]) for d in (first, second, third)] == [(0, 8), (1, 9), (0, 9)]


@pytest.mark.parametrize("code,ratio", [("600519", 0.1), (UNKNOWN, 0.1), ("300750", 0.2), ("688981", 0.2), ("920799", 0.3)])
def test_every_board_goes_by_the_name_even_when_the_stock_was_suspended(code, ratio):
    """深市和北交所停牌的日子盘后包里没有这一行：和停牌前最后一次的简称比。第二天起按板块比例。"""
    assert not any(code in TABLE[k] for k in ("delisting", "limited", "resumed", "relisted"))
    days = derive(raw(DAYS[0], (code, "*ST某某", 10.0, 10.0, 10.0, 10.0, 10.0, 1000)), raw(DAYS[1]), raw(DAYS[2]),
                  raw(DAYS[3], (code, "某某退", 10.0, 3.0, 3.5, 2.0, 2.0, 1000)),
                  raw(DAYS[4], (code, "某某退", 2.0, 2.0, 2.0, 2.0, 2.0, 1000)))
    assert free_of_limits(row_of(days[3], code))
    row = row_of(days[4], code)
    assert not row["nolimit"] and (row["up"], row["dn"]) == pytest.approx((2 * (1 + ratio), 2 * (1 - ratio)))
    # 只给前一个面板日、没给滚动状态的：看前一天那行
    prev = derive_day(raw(DAYS[0], (code, "*ST某某", 10.0, 10.0, 10.0, 10.0, 10.0, 1000)), None)
    assert free_of_limits(row_of(derive_day(raw(DAYS[1], (code, "某某退", 10.0, 3.0, 3.5, 2.0, 2.0, 1000)), prev), code))


def test_the_day_counts_from_the_first_trade_not_from_the_new_name():
    """简称已经改成带「退」、当天还停着牌：整理期没开始，开始交易那天才算第一天。"""
    days = derive(raw(DAYS[0], ("600519", "*ST某某", 10.0, 10.0, 10.0, 10.0, 10.0, 1000)),
                  raw(DAYS[1], ("600519", "退市某某", 10.0, 0.0, 0.0, 0.0, 10.0, 0)),
                  raw(DAYS[2], ("600519", "退市某某", 10.0, 3.0, 3.5, 2.0, 2.0, 1000)),
                  raw(DAYS[3], ("600519", "退市某某", 2.0, 0.0, 0.0, 0.0, 2.0, 0)),                # 整理期里又停一天
                  raw(DAYS[4], ("600519", "退市某某", 2.0, 1.8, 1.8, 1.8, 1.8, 1000)))
    rows = [row_of(d, "600519") for d in days]
    assert [r["nolimit"] for r in rows] == [False, False, True, False, False]
    assert free_of_limits(rows[2]) and rows[4]["dt"]


def test_when_the_day_before_is_unknown_only_the_table_counts():
    """面板起点那天就带「退」，或停牌跨过面板起点：看不到前一个简称，说不准是第几天。对照表里写着的认，别的按普通涨跌幅，不猜。"""
    first = ("300280", "紫天退", 2.74, 0.65, 0.72, 0.62, 0.63, 54655494)             # 真实的第一天：2025-09-15，停牌前是 7 月
    guess = (UNKNOWN, "某某退", 10.0, 3.0, 3.5, 2.0, 2.0, 1000)
    start, = derive(raw("2025-09-15", first, guess))
    later = derive(raw("2025-09-12"), raw("2025-09-15", first, guess))[1]
    for day in (start, later):
        assert free_of_limits(row_of(day, "300280"))
        row = row_of(day, UNKNOWN)
        assert (row["nolimit"], row["up"], row["dn"], row["dt"]) == (False, 11.0, 9.0, True)
    # 起点落在整理期中间：不当成第一天
    middle, = derive(raw("2025-09-16", ("300280", "紫天退", 0.63, 0.63, 0.64, 0.56, 0.57, 34788585)))
    assert (row_of(middle, "300280")["up"], row_of(middle, "300280")["dn"]) == (0.76, 0.50)


def test_the_last_one_under_the_old_rules_still_has_a_limit():
    """德奥退 2022-05-05：新规施行前就暂停上市，整理期走原规则，公告写明每天限 10%，第一天也限。那天是真跌停。"""
    known, = [d for d in derive(raw("2022-04-29", ("002260", "*ST德奥", 3.15, 3.15, 3.15, 3.15, 3.15, 1000)),
                                raw("2022-05-05", ("002260", "德奥退", 3.15, 2.84, 2.84, 2.84, 2.84, 1900)))][1:]
    unknown, = derive(raw("2022-05-05", ("002260", "德奥退", 3.15, 2.84, 2.84, 2.84, 2.84, 1900)))
    for day in (known, unknown):
        row = row_of(day, "002260")
        assert (row["nolimit"], row["up"], row["dn"], row["dt"]) == (False, 3.47, 2.84, True)


def test_resumed_listing_day_is_not_a_limit_up():
    """盈方微 2022-08-22 恢复上市：2.25 → 13.24，原来记成涨停、连板 1。第二天起照常 ±10%。"""
    before, first, second = derive(
        raw("2022-08-19"), raw("2022-08-22", ("000670", "盈方微", 2.25, 11.02, 13.25, 11.02, 13.24, 91221334)),
        raw("2022-08-23", ("000670", "盈方微", 13.24, 11.92, 12.98, 11.92, 11.92, 141914034)))
    row = row_of(first, "000670")
    assert free_of_limits(row) and (row["streak"], row["lb"], row["zt250"], row["touch250"]) == (0, 0, 0, 0)
    assert (first["market"]["zt_count"], first["market"]["stock_count"]) == (0, 8)
    row = row_of(second, "000670")
    assert (row["up"], row["dn"], row["dt"]) == (14.56, 11.92, True)


def test_tactics_can_trade_on_the_first_day():
    """手上的票开盘跌 70%：不设涨跌幅，开盘就能卖；原来当成封死跌停，要等到第二天。那天高开五成的也买得进。"""
    held = [raw(DAYS[0], ("600519", "某某", 10.0, 10.0, 10.0, 10.0, 10.0, 1000)),
            raw(DAYS[1], ("600519", "某某", 10.0, 10.0, 11.0, 10.0, 11.0, 1000)),                        # 涨停，入选
            raw(DAYS[2], ("600519", "某某", 11.0, 11.0, 11.0, 11.0, 11.0, 1000))]                        # 开盘买
    rest = [raw(DAYS[4], ("600519", "退市某某", 2.0, 2.0, 2.0, 2.0, 2.0, 1000)),
            raw(DAYS[5], ("600519", "退市某某", 2.0, 2.0, 2.0, 2.0, 2.0, 1000))]
    first = raw(DAYS[3], ("600519", "退市某某", 11.0, 3.3, 3.3, 2.0, 2.0, 1000))
    sample = run_days(tactic(expire_at="open"), derive(*held, first, *rest), DAYS[1], DAYS[1], config=FREE)["samples"][0]
    assert (sample["buy_date"], sample["sell_date"], sample["sell_price"]) == (DAYS[2], DAYS[3], 3.3)
    bought = derive(*held[:2], raw(DAYS[2], ("600519", "退市某某", 11.0, 16.5, 17.0, 16.0, 16.0, 1000)),
                    raw(DAYS[3], ("600519", "退市某某", 16.0, 16.0, 16.0, 16.0, 16.0, 1000)), *rest[1:])
    sample = run_days(tactic(), bought, DAYS[1], DAYS[1], config=FREE)["samples"][0]
    assert (sample["status"], sample["buy_date"], sample["buy_price"], sample["sell_price"]) == ("counted", DAYS[2], 16.5, 16.0)


# ── 通用回测 ──

def test_general_backtest_uses_the_same_rule():
    e = ChinaAEngine({"slippage": 0.0})
    # 退市卓朗第一天开 0.62（跌 50%）卖得出；第二天开在跌停价 0.27，卖不出
    assert e.can_execute("600225.SH", 0, plain_bar("2025-02-07", 1.24, 0.62))
    assert not e.can_execute("600225.SH", 0, plain_bar("2025-02-10", 0.30, 0.27))
    # 盈方微恢复上市那天开 11.02（前收 2.25）买得进；第二天开在跌停价，卖不出
    assert e.can_execute("000670.SZ", 1, plain_bar("2022-08-22", 2.25, 11.02))
    assert not e.can_execute("000670.SZ", 0, plain_bar("2022-08-23", 13.24, 11.92))
    # 凤凰航运 2015-08-18 恢复上市，当天接着停牌，12 月 18 日才开始交易（2.53 → 开 18.00）：不设涨跌幅的是开始交易那天
    assert e.can_execute("000520.SZ", 1, plain_bar("2015-12-18", 2.53, 18.0))
    assert not e.can_execute("000520.SZ", 0, plain_bar("2015-12-21", 21.20, 19.08))
    # 德奥退走原规则：第一天开在跌停价，卖不出
    assert not e.can_execute("002260.SZ", 0, plain_bar("2022-05-05", 3.15, 2.84))
    # 回测最后一天正好是第一天：按收盘卖得出，不当成封在跌停
    assert e.end_settlement_block("600225.SH", plain_bar("2025-02-07", 1.24, 0.30)) is None
    assert "跌停" in (e.end_settlement_block("600225.SH", plain_bar("2025-02-10", 0.30, 0.27)) or "")


def test_both_sides_agree_on_every_stock_in_the_table():
    for kind in ("delisting", "resumed", "relisted", "limited"):
        for code, days in TABLE[kind].items():
            for day in days:
                symbol = f"{code}.{'SH' if code[0] == '6' else 'BJ' if code[0] == '9' else 'SZ'}"
                assert (_band_for(symbol, plain_bar(day, 10.0, 10.0)) is None) == (kind != "limited"), (kind, code, day)
                assert no_limit_first_day(code, day, "某某退", "*ST某某") == (kind != "limited"), (kind, code, day)


def test_general_backtest_says_how_far_the_list_goes():
    plan = plan_backtest(codes=["600519.SH"], start="2021-01-01", end="2025-12-31", style="long")
    assert f"退市整理期的名单收到 {TABLE['as_of']}" in " ".join(plan.limits)


# ── 规则和对照表 ──

def test_the_rule_by_name():
    assert no_limit_first_day("600519", "2020-12-31", "退市某某", "*ST某某")
    assert not no_limit_first_day("600519", "2020-12-30", "退市某某", "*ST某某")           # 新规施行以前，第一天也限价
    assert not no_limit_first_day("600519", "2025-03-04", "退市某某", "退市某某")           # 第二天
    assert not no_limit_first_day("600519", "2025-03-04", "退市某某", None)               # 前一个简称不知道
    assert not no_limit_first_day("600519", "2025-03-04", "*ST某某", "某某")


def test_the_table_holds_together():
    counts = {k: (len(TABLE[k]), sum(map(len, TABLE[k].values()))) for k in ("limited", "resumed", "relisted")}
    assert counts == {"limited": (14, 14), "resumed": (69, 70), "relisted": (3, 3)}
    for kind in ("delisting", "limited", "resumed", "relisted"):
        for code, days in TABLE[kind].items():
            assert board_of(code) and days, code
            for day, why in days.items():
                assert date.fromisoformat(day).weekday() < 5 and day <= TABLE["as_of"], (code, day)
                assert why.startswith(("http://static.cninfo.com.cn/", "https://disc.static.szse.cn/")) or kind == "delisting" and "退" in why, (code, why)
    assert not set(TABLE["delisting"]) & set(TABLE["limited"])
    assert min(min(d) for d in TABLE["limited"].values()) >= cn_first_days.DELISTING_FREE_FROM
    assert {r["from"] for r in TABLE["rules"] if r["what"].startswith("退市整理期")} == {cn_first_days.DELISTING_FREE_FROM, "2021-11-15"}
    assert all(r["url"].startswith("http") and r["source"] and r["rule"] for r in TABLE["rules"])


def test_shenzhen_dates_match_the_exchange_rename_report():
    """另一处来源：深交所更名报表。2021 年起改成带「退」的简称，起始日和对照表一天不差、一只不缺。"""
    renamed = {code: item["from"] for code, entry in NameHistory.load().codes.items() if code[0] in "03"
               for item in entry["names"] if "退" in item["name"] and (item.get("from") or "") >= "2021"}
    ours = {code: next(iter(days)) for kind in ("delisting", "limited") for code, days in TABLE[kind].items() if code[0] in "03"}
    assert len(renamed) > 60 and renamed == {c: d for c, d in ours.items() if c in renamed}
    assert set(ours) - set(renamed) == set()


def test_shanghai_names_start_on_the_same_day():
    """沪市的简称日期大多从公告标题来：写了起始日的退市简称，和对照表一天不差（600701 原来写成 2010 年）。"""
    dated = {code: item["from"] for code, entry in NameHistory.load().codes.items() if code[0] == "6"
             for item in entry["names"] if "退" in item["name"] and item.get("from")}
    ours = {code: next(iter(days)) for kind in ("delisting", "limited") for code, days in TABLE[kind].items()}
    assert dated["600701"] == "2021-03-15" and dated == {c: ours.get(c) for c in dated}


# ── 生成对照表 ──

def test_builder_reads_the_first_days_from_the_panel():
    trade = lambda code, name, c, vol=1000: (code, name, 10.0, c if vol else 0.0, c, c, c, vol)  # noqa: E731
    days = [raw("2025-10-08", trade("831832", "*ST甲", 10.0), trade("000001", "*ST乙", 10.0), trade("000002", "丙退", 10.0)),
            raw("2025-10-09", trade("920932", "甲退", 3.0), trade("000001", "乙退", 3.0, vol=0), trade("000002", "丙退", 10.0)),
            raw("2025-10-10", trade("920932", "甲退", 3.0), trade("000001", "乙退", 3.0), trade("000003", "丁退", 3.0))]
    found, unsure = builder.first_days(days)
    assert found == {"920932": {"2025-10-09": "甲退"}, "000001": {"2025-10-10": "乙退"}}        # 北交所换过代码的接得上
    assert unsure == {"000002": "2025-10-08", "000003": "2025-10-10"}


def test_builder_only_adds_and_stops_on_a_conflict():
    table = {"as_of": "2025-10-10", "delisting": {"600001": {"2024-01-05": "早退"}}, "limited": {"600003": {"2021-01-05": "http"}}}
    new = builder.merge(table, {"600002": {"2024-01-04": "新退"}, "600003": {"2021-01-05": "旧退"}}, "2025-10-09")
    assert list(new["delisting"].items()) == [("600002", {"2024-01-04": "新退"}), ("600001", {"2024-01-05": "早退"})] and new["as_of"] == "2025-10-10"
    with pytest.raises(ValueError, match="600001 表里 2024-01-05，面板里 2024-01-08"):
        builder.merge(table, {"600001": {"2024-01-08": "早退"}}, "2025-10-10")


def test_builder_writes_the_file_the_way_it_is_kept(tmp_path, monkeypatch, capsys):
    text = TABLE_PATH.read_text(encoding="utf-8")
    assert builder.dump(TABLE) == text
    path = tmp_path / "table.json"
    path.write_text(text, encoding="utf-8")
    monkeypatch.setattr(builder, "TABLE_PATH", path)
    for item in (raw("2027-01-04", ("600519", "*ST某某", 10.0, 10.0, 10.0, 10.0, 10.0, 1000)),
                 raw("2027-01-05", ("600519", "退市某某", 10.0, 3.0, 3.0, 3.0, 3.0, 1000))):
        builder.panel.write_day(item, tmp_path)
    assert builder.main(["--data-root", str(tmp_path), "--check"]) == 1 and path.read_text(encoding="utf-8") == text
    assert builder.main(["--data-root", str(tmp_path)]) == 0
    assert "新加 1 只：600519 退市某某 2027-01-05" in capsys.readouterr().out
    new = json.loads(path.read_text(encoding="utf-8"))
    assert new["as_of"] == "2027-01-05" and new["delisting"] == TABLE["delisting"] | {"600519": {"2027-01-05": "退市某某"}}
    assert {k: v for k, v in new.items() if k not in ("as_of", "delisting")} == {k: v for k, v in TABLE.items() if k not in ("as_of", "delisting")}
    assert builder.main(["--data-root", str(tmp_path), "--check"]) == 0
