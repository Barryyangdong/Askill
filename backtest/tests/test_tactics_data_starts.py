"""龙虎榜、分钟线从哪天起能用：末尾几天还没取到时，只有那几天自己按缺数据算，前面的历史照常能用。
每天都会碰到：17:30 面板先补到当天，当天的龙虎榜和分钟线要再过一会儿才取到；取数失败的日子会晚到第二天。
数据范围（面板状态）、引擎用的起点、报告里「缺数据的条件」说的得是同一件事。不联网。"""
from __future__ import annotations

from datetime import date
from typing import Any, Iterable

import pytest

from backtest.tactics import cli, panel, report
from backtest.tactics.portfolio import run_mode
from backtest.tactics.sources import store
from backtest.tactics.today import today_picks
from backtest.tests.test_tactics_phase3 import bars
from backtest.tests.test_tactics_support import business_days, make_days, tactic

N = 9
D = business_days(N)
LAST = D[-1]
TODAY = date(2026, 4, 1)
# 甲、乙在第 2、5 天和最后一天涨停，上榜的只有甲；丙在最后一天的前一天涨停，买入日正好是最后一天
A, B, C = "600001", "600002", "600003"
STOCKS: dict[str, dict[int, Any]] = {**{f"6009{i:02d}": {} for i in range(12)},
                                     A: {2: "zt", 5: "zt", N - 1: "zt"}, B: {2: "zt", 5: "zt", N - 1: "zt"}, C: {N - 2: "zt"}}
LISTED = {"ind": "lhb", "op": "is", "value": True}
ON_BOARD = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True}, LISTED]})
HALFWAY = tactic(buy_groups=[{"items": [{"ind": "rt_pct", "op": ">=", "value": 0}]}])


def lhb_file(root: Any, day: str) -> None:
    store.write_json(store.day_file("lhb", day, root), {"date": day, "stocks": {A: {}}})


def minute_file(root: Any, day: dict) -> None:
    rows = panel.rows_as_dicts(day)
    codes = {code: bars([(931, rows[code]["o"]), (932, rows[code]["o"]), (1455, rows[code]["c"])]) for code in (A, B, C)}
    store.write_json(store.day_file("minute", day["date"], root), {"date": day["date"], "codes": codes, "facts": {}, "bad": {}})


def on_disk(root: Any, *, no_lhb: Iterable[str] = (), no_minute: Iterable[str] = ()) -> None:
    """九天的面板，龙虎榜和分钟线都齐；no_lhb、no_minute 是还没取到的日子。"""
    for day in make_days(N, STOCKS):
        panel.write_day(day, root)
        if day["date"] not in no_lhb:
            lhb_file(root, day["date"])
        if day["date"] not in no_minute:
            minute_file(root, day)
    panel.rederive(root=root)


def run(root: Any, t: dict, start: str = D[0], end: str = LAST) -> dict:
    return report.run_backtest({"tactic": t, "range": {"start": start, "end": end}, "oos_ratio": 0}, root=root, today=TODAY)


HOLES = [                                       # 哪几天没取到 → 从哪天起能用、能用的是哪几天
    ("都齐", (), D[0], D),
    ("最后一天没取到", D[-1:], D[0], D[:-1]),
    ("最后两天没取到", D[-2:], D[0], D[:-2]),
    ("中间有洞", D[2:3], D[3], D[3:]),
    ("中间有洞，最后一天也没取到", (D[2], LAST), D[3], D[3:-1]),
    ("一天都没有", D, None, []),
]


@pytest.mark.parametrize("missing,start,usable", [h[1:] for h in HOLES], ids=[h[0] for h in HOLES])
@pytest.mark.parametrize("group", ["lhb", "minute"])
def test_only_the_days_still_missing_are_lost(tmp_path, group, missing, start, usable):
    """🔴 末尾几天没取到，起点不动；中间有洞的仍从洞之后算。页面写的「从哪天起、多少天」和引擎用的是同一段日子。"""
    on_disk(tmp_path, **{f"no_{group}": missing})
    st = panel.status(tmp_path)
    assert (st["columns"][group]["start"], st["columns"][group]["days"]) == (start, len(usable))
    assert st["coverage"][group] == list(usable)
    starts = report.effective_starts(st)
    assert starts[group] == start and starts["seal"] == st["columns"]["minute"]["start"]
    other = "minute" if group == "lhb" else "lhb"
    assert (st["columns"][other]["start"], st["columns"][other]["days"]) == (D[0], N)


def test_days_waiting_for_the_full_recompute_do_not_erase_the_history(tmp_path):
    """派生口径升级那天：17:30 新下载的一天要等 21:00 整条重算才算好。在那之前，连板、龙虎榜、分钟线的起点都照旧。"""
    on_disk(tmp_path)
    before = panel.status(tmp_path)["columns"]
    meta = panel.read_meta(tmp_path)
    for day in D:
        meta["day_info"][day]["v"] = panel.DERIVE_VERSION - 1
    panel.write_meta(meta, tmp_path)
    new = make_days(N + 1, STOCKS)[-1]
    panel.write_day(new, tmp_path)
    panel.rederive(root=tmp_path, incremental=True)
    st = panel.status(tmp_path)
    assert st["last"] == LAST and st["pending"]["first"] == new["date"] and st["rederive_due"]["since"] == D[0]
    assert {k: v["start"] for k, v in st["columns"].items()} == {k: v["start"] for k, v in before.items()}
    assert (st["columns"]["lb"]["start"], st["columns"]["lhb"]["start"], st["columns"]["minute"]["start"]) == (D[0],) * 3


def picked(out: dict) -> list[tuple]:
    return [(s["event_date"], s["code"], s["buy_date"], s["buy_price"], s["sell_date"], s["return_pct"]) for s in out["samples"]]


def test_backtest_on_the_dragon_list_only_loses_the_last_day(tmp_path):
    """🔴 最后一天的龙虎榜还没取到：前面每天照样选得出，数和齐的时候一样；最后一天写成缺数据，报告里点名是哪一天。"""
    whole, late = tmp_path / "whole", tmp_path / "late"
    on_disk(whole)
    on_disk(late, no_lhb=[LAST])
    full, cut = run(whole, ON_BOARD), run(late, ON_BOARD)
    assert [(s["event_date"], s["code"]) for s in full["samples"]] == [(D[2], A), (D[5], A), (LAST, A)]
    assert picked(cut) == picked(full)[:-1] and cut["stats"] == full["stats"]
    # 最后一天涨停的两只都判不了，不当成「没上榜」
    count = {item["id"]: item["count"] for item in cut["funnel"]["items"]}
    assert count["missing"] == 2 and cut["funnel"]["sum_matches"]
    assert {x["event_date"] for x in cut["funnel"]["missing_examples"]} == {LAST}
    assert full["rejected_conditions"] == []
    [lost] = cut["rejected_conditions"]
    assert (lost["indicator"], lost["data_start"], lost["affected_days"], lost["total_days"]) == ("lhb", D[0], 1, N)
    assert lost["reason"] == f"有 1 个交易日的数据没取到（{LAST}）"
    # 区间不含那一天：什么都不缺
    assert run(late, ON_BOARD, end=D[-2])["rejected_conditions"] == []


def test_today_picks_say_the_list_is_not_in_yet(tmp_path):
    on_disk(tmp_path, no_lhb=[LAST])
    out = today_picks({"tactic": ON_BOARD}, root=tmp_path, today=TODAY)
    assert out["date"] == LAST and out["picks"] == [] and out["counts"]["missing"] == 2
    assert {c["reason"] for row in out["missing"] for c in row["conditions"]} == {"这一天的龙虎榜还没回补"}
    # 前面的日子照常
    assert [p["code"] for p in today_picks({"tactic": ON_BOARD, "date": D[5]}, root=tmp_path, today=TODAY)["picks"]] == [A]


def test_intraday_buys_only_lose_the_day_without_minutes(tmp_path):
    """🔴 最后一天的分钟线还没取到：盘中买点在前面的日子照常成交，只有最后一天要买的那笔记「缺分钟数据」。"""
    whole, late = tmp_path / "whole", tmp_path / "late"
    on_disk(whole)
    on_disk(late, no_minute=[LAST])
    full, cut = run(whole, HALFWAY), run(late, HALFWAY)
    bought = [(D[2], A), (D[2], B), (D[5], A), (D[5], B)]
    assert [(s["event_date"], s["code"]) for s in full["samples"] if s["buy_date"]] == [*bought, (D[-2], C)]
    assert [(s["event_date"], s["code"]) for s in cut["samples"] if s["buy_date"]] == bought
    assert [x for x in picked(cut) if x[1] != C] == [x for x in picked(full) if x[1] != C]
    assert [s["status"] for s in cut["samples"] if s["code"] == C] == ["no_minute"]
    # 盘中买点看的是下一个交易日：受影响的是倒数第二天的信号，点名的是没取到的最后一天
    [lost] = cut["rejected_conditions"]
    assert (lost["where"], lost["data_start"], lost["affected_days"]) == ("盘中买点组 1", D[0], 1) and LAST in lost["reason"]
    assert "缺分钟数据" in lost["handling"] and full["rejected_conditions"] == []


def test_mode_report_and_indicator_catalog_use_the_same_start(tmp_path, monkeypatch):
    """模式回测、指标目录和单条战法一个口径。"""
    on_disk(tmp_path, no_lhb=[LAST])
    mode = {"name": "测试模式", "strategies": [{"tactic": ON_BOARD, "lot": 1, "enabled": True}]}
    out = run_mode({"mode": mode, "range": {"start": D[0], "end": LAST}, "oos_ratio": 0}, root=tmp_path, today=TODAY)
    assert [(s["event_date"], s["code"]) for s in out["samples"] if s.get("buy_date")] == [(D[2], A), (D[5], A)]
    [lost] = out["strategies"][0]["rejected_conditions"]
    assert (lost["indicator"], lost["affected_days"], lost["data_start"]) == ("lhb", 1, D[0])
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    ind = {i["id"]: i for i in cli.handle({"action": "indicators"})["result"]["indicators"]}
    assert ind["lhb"]["available"] and ind["lhb"]["effective_start"] == D[0]


def test_a_condition_on_an_earlier_day_is_not_blamed_for_today(tmp_path):
    """看「前一天上龙虎榜」的条件用的是前一天的榜：今天的榜还没取到时它不缺数据；中间有洞时，它缺到洞后第一天（那天要看洞里的榜）。"""
    before = tactic(stock={"mode": "all", "items": [{**LISTED, "offset": -1}]})
    late, holed = tmp_path / "late", tmp_path / "holed"
    on_disk(late, no_lhb=[LAST])
    assert run(late, before)["rejected_conditions"] == []
    on_disk(holed, no_lhb=[D[2]])
    [lost] = run(holed, before)["rejected_conditions"]
    assert (lost["data_start"], lost["affected_days"]) == (D[3], 4)            # 第 0 到第 3 天看的都是起点以前的榜
    assert lost["reason"] == f"这个指标本机从 {D[3]} 起才有，回测区间里有 4 个交易日要看的日子早于它"
