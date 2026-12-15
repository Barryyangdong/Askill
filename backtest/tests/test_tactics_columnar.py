"""列式面板与引擎的数组部分：存取逐值相同、旧了自己重建、数组筛选和逐只判定结果相同。不联网。"""
from __future__ import annotations

import gzip
import json
import os
import random
import threading
from datetime import date
from typing import Any

import numpy as np
import pytest

from backtest.tests.test_tactics_support import business_days, make_days, tactic
from backtest.tactics import columnar, panel
from backtest.tactics.ast import normalize, validate
from backtest.tactics.engine import Config, Engine
from backtest.tactics.report import PanelChanging, Refused, run_backtest
from backtest.tactics.sources import store as side_store

D = business_days(40)
TODAY = date.fromisoformat(D[-1])


def market(n: int = 30, seed: int = 3) -> list[dict]:
    """几十只股票、各种形态随机铺开的合成面板。"""
    r = random.Random(seed)
    kinds = ["zt", "zt", "zb", "dt", "yz", "halt", None, None, None, None]
    stocks: dict[str, dict[int, Any]] = {f"60{i:04d}": {d: r.choice(kinds) for d in range(1, n) if r.random() < 0.5}
                                         for i in range(1, 41)}
    days = make_days(n, stocks)
    cols = days[0]["cols"]
    for k, day in enumerate(days):
        keep = []
        for row in day["rows"]:
            number = int(row[0][2:])
            if number % 7 == 0 and k < 6:                     # 这几只第 7 天才上市
                continue
            if number % 11 == 0 and k == n // 2:              # 这几只中间缺一天
                continue
            if number % 13 == 0 and k == n // 2 + 2:          # 这几只中间有一次面板缺口（除权因子为空，历史从这天重新起算）
                row[cols.index("xr")] = None
            keep.append(row)
        day["rows"] = keep
    return days


def on_disk(root, days: list[dict]) -> None:
    for day in days:
        panel.write_day(day, root)
    panel.rederive(root=root)


def test_store_returns_exactly_what_the_panel_file_holds(tmp_path):
    on_disk(tmp_path, market())
    assert columnar.sync(tmp_path)["ok"]
    store = columnar.Store.open(tmp_path)
    assert store is not None and store.days == panel.ready_days(tmp_path)
    for at, day in enumerate(store.days):
        source = panel.read_day(day, tmp_path)
        back = store.day_dict(at)
        assert back["cols"] == source["cols"]
        assert json.dumps(back["rows"], ensure_ascii=False) == json.dumps(source["rows"], ensure_ascii=False), day   # 值和类型都相同
        side = store.side[at]
        assert {k: side[k] for k in ("date", "prev_date", "chain_index", "market", "index", "lead")} == \
               {k: source.get(k) for k in ("date", "prev_date", "chain_index", "market", "index", "lead")}
    status = columnar.status(tmp_path)
    assert status["built"] and status["fresh"] and status["days"] == len(store.days)


def test_irregular_and_unknown_columns_are_kept_but_not_used_as_arrays():
    days = market(6)
    for day in days:
        day["cols"] = day["cols"] + ["extra"]
        for i, row in enumerate(day["rows"]):
            row.append({"k": i} if i % 2 else None)
    at = days[0]["cols"].index("seal_fund")
    days[2]["rows"][0][at] = "很多"                      # 一个本该是数值的列里混进了文字
    store = columnar.Store.from_days(days)
    assert store.kinds["extra"] == "j" and store.kinds["seal_fund"] == "j" and "seal_fund" not in store.a
    with pytest.raises(columnar.NotTyped):
        store.a["seal_fund"]
    for i, day in enumerate(days):
        assert json.dumps(store.day_dict(i)["rows"], ensure_ascii=False) == json.dumps(sorted(day["rows"]), ensure_ascii=False)
    broken = market(3)
    broken[1]["rows"][0][broken[1]["cols"].index("c")] = None      # 收盘价是引擎离不开的列
    with pytest.raises(columnar.Unsupported):
        columnar.Store.from_days(broken)
    twice = market(3)
    twice[0]["rows"].append(list(twice[0]["rows"][0]))
    with pytest.raises(columnar.Unsupported):
        columnar.Store.from_days(twice)


def test_unsorted_rows_are_ordered_by_code():
    days = market(8)
    shuffled = json.loads(json.dumps(days))
    for day in shuffled:
        random.Random(1).shuffle(day["rows"])
    a, b = columnar.Store.from_days(days), columnar.Store.from_days(shuffled)
    assert all(a.day_dict(i) == b.day_dict(i) for i in range(len(days)))


def test_backtest_rebuilds_the_store_when_the_panel_changes(tmp_path):
    days = market(20)
    on_disk(tmp_path, days[:12])
    req = {"action": "run", "tactic": tactic(), "range": {"start": D[0], "end": D[19]}, "oos_ratio": 0}
    first = run_backtest(req, root=tmp_path, today=TODAY)
    version = columnar.Store.open(tmp_path).version
    again = run_backtest(req, root=tmp_path, today=TODAY)
    assert columnar.Store.open(tmp_path).version == version                 # 面板没变：不重建
    for r in (first, again):
        del r["header"]["ran_at"]
    assert first == again and first["header"]["data_as_of"] == D[11]
    on_disk(tmp_path, days)                                                # 面板补了几天、旧的日子也重写了
    more = run_backtest(req, root=tmp_path, today=TODAY)
    store = columnar.Store.open(tmp_path)
    assert store.version != version and store.days[-1] == D[19] and more["header"]["data_as_of"] == D[19]
    assert len(more["samples"]) >= len(first["samples"])


def test_store_is_never_half_written_for_readers(tmp_path):
    on_disk(tmp_path, market(10))
    assert columnar.sync(tmp_path)["ok"]
    base = columnar.store_dir(tmp_path)
    old = columnar.Store.open(tmp_path)
    os.utime(panel.day_path(D[3], tmp_path), ns=(1, 1))                    # 面板文件变了（指纹不同）
    assert not old.covers(old.days, tmp_path)
    os.utime(base / old.version, (1, 1))                                   # 旧版是很久以前生成的
    assert columnar.sync(tmp_path)["panel"]["days"] == 10
    new = columnar.Store.open(tmp_path)
    assert new.version != old.version and new.covers(new.days, tmp_path)
    assert (base / old.version).is_dir()                                   # 被换下后留一会儿：还开着它的进程照常读
    assert old.day_dict(4) == new.day_dict(4)
    (base / ".junk.tmp").mkdir()
    os.utime(base / ".junk.tmp", (1, 1))
    os.utime(base / old.version, (1, 1))
    columnar._sweep(base, new.version)
    assert not (base / old.version).exists() and not (base / ".junk.tmp").exists() and (base / new.version).is_dir()


def test_waits_for_another_builder_and_gives_up_as_panel_changing(tmp_path, monkeypatch):
    on_disk(tmp_path, market(10))
    base = columnar.store_dir(tmp_path)
    days = panel.ready_days(tmp_path)
    with columnar._building(base) as got:                                  # 别的进程正在生成
        assert got
        with pytest.raises(columnar.Changing):
            columnar.ready(days, tmp_path, wait=0.3)
        timer = threading.Timer(0.3, lambda: None)
        timer.start()
        assert not columnar.sync(tmp_path)["ok"]
    assert columnar.ready(days, tmp_path, wait=0.3).days == days           # 锁放了：这一次自己生成
    monkeypatch.setattr(columnar, "ready", lambda *a, **k: (_ for _ in ()).throw(columnar.Changing("忙")))
    with pytest.raises(Refused):
        run_backtest({"action": "run", "tactic": tactic(), "range": {"start": D[0], "end": D[9]}}, root=tmp_path, today=TODAY)
    assert PanelChanging is columnar.Changing


def test_minute_index_is_incremental_and_reads_one_stock_at_a_time(tmp_path):
    on_disk(tmp_path, market(6))
    days = panel.ready_days(tmp_path)

    def put(day: str, codes: dict) -> None:
        path = side_store.day_file("minute", day, tmp_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(path, "wt", encoding="utf-8") as fh:
            json.dump({"date": day, "codes": codes}, fh)

    bars = {"t": [931, 932], "o": [10.0, 10.1], "h": [10.2, 10.3], "l": [9.9, 10.0], "c": [10.1, 10.2], "v": [100, 200]}
    put(days[1], {"600001": bars, "600002": {**bars, "v": [1, 2]}})
    put(days[2], {})
    store = columnar.ready(days, tmp_path, minute_days=days)
    assert store.minute(days[0]) is None                                   # 没有分钟线文件
    assert store.minute(days[2]) == {}                                     # 有文件、一只都没有
    got = store.minute(days[1])
    assert got and len(got) == 2 and "600001" in got and got.get("600009") is None
    assert got.get("600001") == bars and got.get("600002")["v"] == [1, 2]
    size = (columnar.store_dir(tmp_path) / "minute.bin").stat().st_size
    assert columnar.sync(tmp_path)["minute"]["changed"] == 0               # 没变：不重写
    put(days[3], {"600003": bars})
    os.utime(side_store.day_file("minute", days[3], tmp_path), ns=(5, 5))
    assert not store.minute_covers(days, tmp_path)
    assert columnar.sync(tmp_path)["minute"]["changed"] == 1               # 只追加变了的那一天
    assert (columnar.store_dir(tmp_path) / "minute.bin").stat().st_size > size
    fresh = columnar.ready(days, tmp_path, minute_days=days)
    assert fresh.minute(days[3]).get("600003") == bars and fresh.minute(days[1]).get("600001") == bars


CONDITIONS: list[dict] = [
    {"ind": "zt", "op": "is", "value": True}, {"ind": "zt", "op": "is", "value": False, "offset": -1},
    {"ind": "zb", "op": "is", "value": True}, {"ind": "dt", "op": "is", "value": False}, {"ind": "st", "op": "is", "value": False},
    {"ind": "lb", "op": ">=", "value": 1}, {"ind": "lb", "op": "between", "value": [1, 2], "offset": -1},
    {"ind": "pct", "op": ">", "value": 0}, {"ind": "pct", "op": "<=", "value": 9.9, "offset": -2},
    {"ind": "open_pct", "op": ">=", "value": -1}, {"ind": "amp", "op": "<", "value": 12}, {"ind": "close_pos", "op": ">=", "value": 50},
    {"ind": "amount", "op": ">", "value": 0}, {"ind": "turnover", "op": "<", "value": 50}, {"ind": "float_cap", "op": ">", "value": 1},
    {"ind": "ret_n", "param": 3, "op": ">", "value": 0}, {"ind": "ret_n", "param": 5, "op": "<=", "value": 20, "offset": -1},
    {"ind": "ma_dist_n", "param": 5, "op": ">=", "value": 0}, {"ind": "vol_ratio", "op": ">=", "value": 1},
    {"ind": "zt_count_n", "param": 5, "op": ">=", "value": 1}, {"ind": "new_high_n", "param": 5, "op": "is", "value": True},
    {"ind": "close_vs_prev_open", "op": ">", "value": 0}, {"ind": "mkt_pct_rank", "op": "<=", "value": 10},
    {"ind": "mkt_top_lb", "op": "is", "value": True}, {"ind": "board", "op": "in", "value": ["main"]},
    {"ind": "first_seal", "op": "<=", "value": 1000}, {"ind": "seal_fund", "op": ">", "value": 0},
    {"ind": "list_days", "op": ">=", "value": 1}, {"ind": "zt_count_1y", "op": ">=", "value": 0},
    {"ind": "status_tag", "op": "in", "value": ["mkt_leader", "front"]},                # 没有在数组上实现的：逐只判定
]


@pytest.mark.parametrize("seed", range(40))
def test_array_screening_equals_stock_by_stock_evaluation(seed):
    """同一个引擎、同一天：在数组上筛（平时走的路）和强制逐只判定（带 trace），满足的、缺数据的名单必须相同，排序也相同。"""
    r = random.Random(seed)
    days = market(26, seed=seed % 5)
    rule = tactic(stock={"mode": r.choice(["all", "all", "any"]), "items": r.sample(CONDITIONS, r.choice([1, 2, 3, 4]))},
                  pool_exclude=r.sample(CONDITIONS[:8] + CONDITIONS[-1:], r.choice([0, 0, 1, 2])),
                  rank={"by": r.choice(["amount", "pct", "lb", "turnover", "first_seal"]), "dir": r.choice(["asc", "desc"]), "top": 3,
                        "skip_prev_selected": False})
    if validate(rule):
        pytest.skip("随机拼出来的规则不合规")
    engine = Engine(normalize(rule), Config())
    checked = 0
    for day in columnar.as_light(days):
        ctx = engine._ingest(day)
        fast = engine.screen(ctx)
        pool = None if engine._pool_mask is None else engine._pool_mask.copy()
        trace: dict = {}
        slow = engine.screen(ctx, trace=trace)
        assert fast == slow, (day["date"], rule["stock"], rule["pool_exclude"])
        if pool is not None:
            assert np.array_equal(pool, engine._pool_mask), day["date"]
            assert {c for c, t in trace.items() if t[0] is True} == set(engine.hist.s.codes_arr[pool].tolist())
        codes = sorted(ctx.rows)
        by_array = engine.ranked(codes)
        one_by_one = sorted(((engine.value(engine.rank, c) is None, c) for c in codes))
        assert [c for c, _v in by_array if _v is None] == [c for lost, c in one_by_one if lost]
        assert by_array == sorted(by_array, key=lambda cv: (cv[1] is None, 0 if cv[1] is None else
                                                             (-cv[1] if rule["rank"]["dir"] == "desc" else cv[1]), cv[0]))
        assert all(v == engine.value(engine.rank, c) and type(v) is type(engine.value(engine.rank, c)) for c, v in by_array)
        checked += len(trace)
    assert checked and engine.stats["slow_days"] >= len(days)


def test_the_consistency_check_covers_all_three_paths():
    seen = {"direct_days": 0, "slow_days": 0, "candidates": 0}
    for seed in range(40):
        r = random.Random(seed)
        rule = tactic(stock={"mode": r.choice(["all", "all", "any"]), "items": r.sample(CONDITIONS, r.choice([1, 2, 3, 4]))},
                      pool_exclude=r.sample(CONDITIONS[:8] + CONDITIONS[-1:], r.choice([0, 0, 1, 2])))
        if validate(rule):
            continue
        engine = Engine(normalize(rule), Config())
        for day in columnar.as_light(market(26, seed=seed % 5)):
            engine.screen(engine._ingest(day))
        partial = engine.stats["days"] - engine.stats["direct_days"] - engine.stats["slow_days"]
        seen["direct_days"] += engine.stats["direct_days"]
        seen["slow_days"] += engine.stats["slow_days"]
        seen["candidates"] += partial
    assert all(v >= 20 for v in seen.values()), seen          # 数组直接出结果、数组筛完逐只判、整天逐只判，都走到了
