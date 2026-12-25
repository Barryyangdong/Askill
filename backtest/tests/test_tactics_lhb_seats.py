"""战法里的两个龙虎榜席位条件：和复盘龙虎榜同一张席位对照表、同一套合并规则，逐只对得上；说不准的席位按缺数据；
存着旧叫法的战法写明要改哪里。不联网、不读 .local。"""
from __future__ import annotations

from datetime import datetime
from types import SimpleNamespace
from typing import Any

import pytest

from backtest.tactics import cli
from backtest.tactics.ast import MOVED_SEATS, catalog, validate
from backtest.tactics.portfolio import checked_mode
from backtest.tactics.report import Refused
from backtest.tactics.sources import lhb, store
from backtest.tests.test_tactics_phase3 import FILL, build, cond, engine_on, value_of
from backtest.tests.test_tactics_support import lhb_get, lhb_parts, tactic

store.use_scripts()
from sources.dragon_seats import GROUPS, SEATS  # noqa: E402
from sources.review_dragon import combine_dragon  # noqa: E402

DAY = "2026-12-14"
LATE = lambda: datetime(2026, 12, 15, 20, 0, tzinfo=lhb.TZ_SH)   # noqa: E731 - 出全以后

INST, SH_NORTH, SZ_NORTH = ("0", "机构专用"), ("10034888", "沪股通专用"), ("10634757", "深股通专用")
ZHANG = ("10025080", "国泰海通证券股份有限公司上海长宁区江苏路证券营业部")
LHASA = ("10678762", "东方财富证券股份有限公司拉萨金融城南环路证券营业部")
HUATAI = ("10028451", "华泰证券股份有限公司总部")
PLAIN = ("10023675", "东北证券股份有限公司上海第二分公司")

BOARD: dict[str, Any] = {
    # 沪市同一家营业部两边都上榜（源站给成两条）
    "600001": {"seats": [(*ZHANG, 900, 300), (*LHASA, 200, 0), (*INST, 0, 500), (*SH_NORTH, 100, 100)]},
    # 深市：量化、北向、没有标签的营业部
    "000001": {"seats": [(*HUATAI, 300, 200), (*SZ_NORTH, 0, 400), (*PLAIN, 50, 10)]},
    # 改名前的写法：编号没变，照样认得出
    "600002": {"seats": [("10023543", "中国银河证券股份有限公司绍兴证券营业部", 80, 0), (*PLAIN, 0, 60)]},
    # 同时上单日榜和三日榜：只看单日榜那一条
    "300001": [{"seats": [(*INST, 100, 0), (*PLAIN, 0, 90)]},
               {"seats": [(*ZHANG, 9000, 0), (*HUATAI, 0, 8000)], "reason": "连续三个交易日内，涨幅偏离值累计达到20%的证券"}],
    # 严重异常波动只按投资者类别给合计；席位和汇总对不上
    "600003": {"seats": [("", "自然人", 700, 600), ("", "机构投资者", 100, 200)], "reason": "严重异常期间涨幅偏离值累计达到100%"},
    "600004": {"seats": [(*ZHANG, 100, 0), (*PLAIN, 0, 50)], "short": 40},
    "920001": {"seats": [(*PLAIN, 70, 20)]},
    "110001": {"seats": [(*ZHANG, 100, 0)]},          # 可转债
}


def fetch(root: Any, board: dict[str, Any], day: str = DAY, **kw: Any) -> dict:
    return lhb.backfill([day], root=root, pause=0, get=lhb_get({day: board}), sleep=lambda _s: None, today=day, now=LATE, **kw)


def test_every_stock_gets_the_same_seats_as_the_review_page(tmp_path):
    """🔴 复盘页说「章盟主上榜」，战法里按「章盟主」选也得选到这一只：落盘再读出来的和复盘那一份算法逐只对。"""
    assert fetch(tmp_path, BOARD)["fetched"] == 1
    got = lhb.load(DAY, tmp_path)
    assert got == {
        "600001": {"seats": ["hot", "inst", "north", "retail"], "hot": ["章盟主"]},
        "000001": {"seats": ["branch", "north", "quant"], "hot": []},
        "600002": {"seats": ["branch", "hot"], "hot": ["赵老哥"]},
        "300001": {"seats": ["branch", "inst"], "hot": []},
        "600003": {"seats": None, "hot": None}, "600004": {"seats": None, "hot": None},
        "920001": {"seats": ["branch"], "hot": []},
    }
    parts = lhb_parts(BOARD)
    page = {row["symbol"]: row for row in combine_dragon(parts["total"], parts["buy"], parts["sell"])}
    assert set(page) == set(got)
    for code, row in page.items():
        if row["seat_state"] != "ok":
            assert got[code] == {"seats": None, "hot": None}, code
            continue
        assert got[code]["seats"] == sorted(lhb.KINDS[g] for g in GROUPS if row[g]["seats"]), code
        assert got[code]["hot"] == sorted({s["name"] for s in row["hot"]["seats"]}), code


def test_stored_file_keeps_seat_codes_and_full_names(tmp_path):
    """落盘的是报表原文（带营业部编号和全称），不是分类结果：以后改对照表不用重取。"""
    fetch(tmp_path, BOARD)
    data = store.read_day("lhb", DAY, tmp_path)
    assert data["format"] == lhb.FORMAT and "stocks" not in data and data["cols"] == lhb.COLS
    rows = [dict(zip(data["cols"]["buy"], row)) for row in data["rows"]["buy"]]
    assert (ZHANG[0], ZHANG[1]) in {(r["OPERATEDEPT_CODE"], r["OPERATEDEPT_NAME"]) for r in rows}
    assert len(rows) == len(lhb_parts(BOARD)["buy"])
    # 源站给的先后变了不算内容变了：18:30 前取的那份核对时一行没变，不重写文件（文件时间一变面板就要重算）
    data["fetched_at"] = f"{DAY}T17:31:00+08:00"
    path = store.day_file("lhb", DAY, tmp_path)
    store.write_json(path, data)
    stamp, ordered = path.stat().st_mtime_ns, lhb_get({DAY: BOARD})

    def shuffled(url: str, params: dict) -> dict:
        reply = ordered(url, params)
        reply["result"]["data"].reverse()
        return reply
    assert not lhb.final(DAY, tmp_path)
    out = lhb.backfill([DAY], root=tmp_path, pause=0, get=shuffled, sleep=lambda _s: None, today="2026-12-15", now=LATE)
    assert out["fetched"] == 0 and path.stat().st_mtime_ns == stamp and lhb.final(DAY, tmp_path)


def test_options_are_the_seat_table():
    cat = catalog()
    names = list(dict.fromkeys(seat.label for seat in SEATS if seat.kind == "hot"))
    assert [v["value"] for v in cat["lhb_hot_money"]["values"]] == names, "对照表的游资叫法改了，indicators.json 的可选项跟着改"
    assert [v["label"] for v in cat["lhb_hot_money"]["values"]] == names
    assert {v["value"] for v in cat["lhb_seat_type"]["values"]} == set(lhb.KINDS.values()) and set(lhb.KINDS) == set(GROUPS)
    assert {v["value"]: v["label"] for v in cat["lhb_seat_type"]["values"]} == {
        "hot": "游资", "quant": "量化", "retail": "拉萨天团", "inst": "机构", "north": "北向", "branch": "其他营业部"}
    assert not set(MOVED_SEATS) & set(names)


def test_unknown_seats_are_missing_data_not_an_empty_board():
    """上了榜但席位说不准的：是否上榜照算，席位条件按缺数据，不当成「没有游资」。"""
    stocks = {**FILL, "600001": {6: "zt"}, "600002": {6: "zt"}, "600003": {6: "zt"}}
    days = build(7, stocks, lhb={6: {"600001": {"seats": ["hot"], "hot": ["章盟主"]}, "600002": {"seats": None, "hot": None}}})
    eng = engine_on(days, tactic())
    assert [value_of(eng, "lhb", c) for c in ("600001", "600002", "600003")] == [True, True, False]
    assert [value_of(eng, "lhb_seat_type", c) for c in ("600001", "600002", "600003")] == [["hot"], None, []]
    assert [value_of(eng, "lhb_hot_money", c) for c in ("600001", "600002", "600003")] == [["章盟主"], None, []]
    for item in (cond("lhb_hot_money", "in", ["章盟主", "赵老哥"]), cond("lhb_seat_type", "is", "hot")):
        assert [s.code for s in engine_on(days, tactic(stock={"mode": "all", "items": [item]})).samples] == ["600001"]


def test_old_files_only_tell_who_was_listed(tmp_path):
    """2026-12-25 以前落的文件只存了旧名单的分类结果：谁上了榜照认，席位按缺数据，而且会被重取。"""
    path = store.day_file("lhb", DAY, tmp_path)
    store.write_json(path, {"date": DAY, "stocks": {"600001": {"reasons": ["x"], "seats": ["hot"], "hot": ["T王"], "net": 1.0},
                                                    "000001": {"reasons": ["x"], "seats": ["hot"], "hot": ["量化打板"], "net": 1.0}}})
    assert lhb.load(DAY, tmp_path) == {"600001": {"seats": None, "hot": None}, "000001": {"seats": None, "hot": None}}
    assert not lhb.has_rows(DAY, tmp_path) and not lhb.final(DAY, tmp_path)
    assert fetch(tmp_path, BOARD)["fetched"] == 1
    assert lhb.has_rows(DAY, tmp_path) and lhb.final(DAY, tmp_path) and lhb.load(DAY, tmp_path)["600001"]["hot"] == ["章盟主"]


def test_a_bad_reply_never_replaces_what_is_already_there(tmp_path):
    """源站这次给空榜、或席位表是空的：停下来写明原因，原来那份不动。"""
    fetch(tmp_path, BOARD)
    path = store.day_file("lhb", DAY, tmp_path)
    data = store.read_day("lhb", DAY, tmp_path)
    data["fetched_at"] = f"{DAY}T17:31:00+08:00"          # 出全之前取的：还要再核对一遍
    store.write_json(path, data)
    before = path.read_bytes()
    out = lhb.backfill([DAY], root=tmp_path, pause=0, get=lhb_get({}), sleep=lambda _s: None, today="2026-12-20", now=LATE)
    assert out["fetched"] == 0 and out["left"] == 1 and "空榜" in out["stopped"]["reason"] and path.read_bytes() == before
    whole = lhb_get({DAY: BOARD})

    def no_seats(url: str, params: dict) -> dict:
        return whole(url, params) if params["reportName"] == lhb.REPORTS["total"][0] else {"code": 9201, "success": False, "result": None}
    out = lhb.backfill([DAY], root=tmp_path, pause=0, get=no_seats, sleep=lambda _s: None, today="2026-12-20", now=LATE)
    assert "席位明细却是空的" in out["stopped"]["reason"] and path.read_bytes() == before
    # 分页没取齐的也不收
    def short(url: str, params: dict) -> dict:
        reply = whole(url, params)
        reply["result"]["count"] += 1
        return reply
    out = lhb.backfill([DAY], root=tmp_path, pause=0, get=short, sleep=lambda _s: None, today="2026-12-20", now=LATE)
    assert "条数不完整" in out["stopped"]["reason"] and path.read_bytes() == before


def test_long_history_stops_at_the_time_limit_and_goes_on_next_time(tmp_path, monkeypatch):
    """夜里那趟只给一段时间：到点停在两天之间，下一趟从剩下的接着取，从新到旧。"""
    days = ["2026-12-08", "2026-12-09", "2026-12-10"]
    clock = {"t": 0.0}
    asked: list[str] = []
    whole = lhb_get({d: BOARD for d in days}, asked)

    def get(url: str, params: dict) -> dict:
        clock["t"] += 10                                    # 一天三张表，30 秒
        return whole(url, params)
    monkeypatch.setattr(lhb, "time", SimpleNamespace(monotonic=lambda: clock["t"], sleep=lambda _s: None))
    out = lhb.backfill(days, root=tmp_path, pause=0, get=get, sleep=lambda _s: None, today="2026-12-20", now=LATE, seconds=45)
    assert asked == ["2026-12-10", "2026-12-09"] and (out["fetched"], out["left"], out["stopped"]) == (2, 1, None)
    out = lhb.backfill(days, root=tmp_path, pause=0, get=get, sleep=lambda _s: None, today="2026-12-20", now=LATE, seconds=45)
    assert asked[2:] == ["2026-12-08"] and (out["fetched"], out["left"]) == (1, 0)


# ── 存着旧叫法的战法 ──

def seat_tactic(ind: str, op: str, value: Any) -> dict:
    return tactic(stock={"mode": "all", "items": [cond("zt", "is", True), cond(ind, op, value)]})


@pytest.mark.parametrize("op,value,parts", [
    ("is", "T王", ["「T王」归到席位类型「拉萨天团」。删掉它，或换成能选的", "要看拉萨天团，改用条件「龙虎榜席位类型」"]),
    ("in", ["赵老哥", "量化打板", "量化基金"], ["「量化打板」「量化基金」归到席位类型「量化」。删掉它们", "要看量化，改用"]),
    ("not_in", ["牛散唐汉若"], ["「牛散唐汉若」不在席位对照表里。删掉它，或换成能选的"]),
    ("in", ["T王", "佛山系"], ["「T王」归到席位类型「拉萨天团」，「佛山系」不在席位对照表里"]),
])
def test_retired_names_say_what_to_change(op, value, parts):
    """🔴 旧叫法不能悄悄变成永远选不出股票：校验不过，写明是哪几个、改成什么。"""
    bad = seat_tactic("lhb_hot_money", op, value)
    [error] = validate(bad)
    assert error["path"] == "stock.items[1].value" and all(p in error["message"] for p in parts)
    assert "赵老哥" not in error["message"], "还能用的不提"
    # 已存的战法、模式：页面上的提示和跑不了的原因都是同一句
    [item] = cli.render_many([bad])["items"]
    assert item["valid"] is False and item["problems"] == [error["message"]]
    with pytest.raises(Refused) as refused:
        checked_mode({"name": "我的模式", "strategies": [{"tactic": bad}]})
    assert f"战法「{bad['name']}」{error['message']}" in refused.value.reason


def test_seat_type_errors_use_the_words_on_the_page():
    assert validate(seat_tactic("lhb_seat_type", "in", ["hot", "quant", "retail"])) == []
    assert validate(seat_tactic("lhb_hot_money", "in", ["章盟主", "陈小群"])) == []
    [error] = validate(seat_tactic("lhb_seat_type", "is", ""))
    assert error["message"] == "「龙虎榜席位类型」还没选，可以选：游资、量化、拉萨天团、机构、北向、其他营业部"
