"""战法面板：涨跌停价、板块比例、连板、炸板 / 一字、除权因子、大盘读数、回补的断点续传。不联网。"""
from __future__ import annotations

import json
import os
import time
from datetime import date

import pytest

from backtest.tests.test_tactics_support import business_days, make_days, row_of
from backtest.tactics import panel
from backtest.tactics.limits import NameHistory, board_of, day_flags, is_stock, limit_band, limit_prices, name_is_st


def test_limit_price_rounds_half_up_in_decimal():
    # 浮点里 1.15 × 1.1 = 1.2649999…，会错取成 1.26；交易所是 1.27
    assert limit_prices(1.15, (0.1, 0.1)) == (1.27, 1.04)
    assert limit_prices(10.0, (0.2, 0.2)) == (12.0, 8.0)
    assert limit_prices(9.99, (0.05, 0.05)) == (10.49, 9.49)
    # 北交所：涨停价向下取分、跌停价向上取分（与东财涨停池对拍过的三个真实前收）
    assert limit_prices(18.92, (0.3, 0.3), "920092")[0] == 24.59
    assert limit_prices(21.16, (0.3, 0.3), "920592")[0] == 27.50
    assert limit_prices(12.06, (0.3, 0.3), "920564") == (15.67, 8.45)
    assert limit_prices(18.92, (0.3, 0.3), "600001")[0] == 24.60


def test_band_by_board_and_st():
    assert limit_band("600001", "2026-03-02", False) == (0.10, 0.10)
    assert limit_band("000001", "2026-03-02", False) == (0.10, 0.10)
    assert limit_band("300001", "2026-03-02", False) == (0.20, 0.20)
    assert limit_band("688001", "2026-03-02", False) == (0.20, 0.20)
    assert limit_band("920001", "2026-03-02", False) == (0.30, 0.30)
    assert limit_band("600001", "2026-03-02", True) == (0.05, 0.05)       # 主板 ST 5%
    assert limit_band("600001", "2026-07-06", True) == (0.10, 0.10)       # 2026-07-06 起主板 ST 10%
    assert limit_band("300001", "2026-03-02", True) == (0.20, 0.20)       # 创业板 ST 仍是 20%


def test_new_listing_has_no_band_in_first_five_days():
    assert limit_band("688001", "2026-03-02", False, listing_day=1, listed="2026-03-02") is None
    assert limit_band("600001", "2026-03-06", False, listing_day=5, listed="2026-03-02") is None
    assert limit_band("600001", "2026-03-09", False, listing_day=6, listed="2026-03-02") == (0.10, 0.10)


def test_board_and_stock_detection():
    assert [board_of(c) for c in ("600001", "001001", "301001", "688001", "920001", "159001")] == \
        ["main", "main", "gem", "star", "bse", None]
    assert is_stock("sh", "600519") and is_stock("sz", "000001") and is_stock("bj", "920000")
    assert not is_stock("sh", "000001")      # 沪市 000001 是上证指数
    assert not is_stock("sz", "159915")
    assert name_is_st("*ST瑞茂") and name_is_st("ST甲") and not name_is_st("平安银行")


def test_day_flags():
    assert day_flags(10, 11, 10, 11, 11.0, 9.0)["zt"]
    f = day_flags(10, 11, 10, 10.5, 11.0, 9.0)
    assert f["zb"] and f["touch"] and not f["zt"]
    assert day_flags(11, 11, 11, 11, 11.0, 9.0)["yz"]
    assert not day_flags(10, 11, 10, 11, 11.0, 9.0)["yz"]
    f = day_flags(10, 10, 9, 9.5, 11.0, 9.0)
    assert f["touch_dt"] and not f["dt"]
    assert day_flags(10, 10, 9, 9, 11.0, 9.0)["dt"]
    assert not any(day_flags(10, 30, 10, 30, None, None).values())     # 不设涨跌幅：不算涨停


def test_streak_counts_and_halt_does_not_break():
    days = make_days(7, {"600001": {1: "zt", 2: "zt", 3: "halt", 4: "zt", 5: "zb"}, "600002": {0: "zt", 1: "zt"}})
    assert [row_of(d, "600001")["lb"] for d in days] == [0, 1, 2, 0, 3, 0, 0]
    assert row_of(days[3], "600001")["halt"] and row_of(days[3], "600001")["streak"] == 2
    assert row_of(days[5], "600001")["zb"]
    # 面板第一天就在涨停的，不知道是第几板：缺数据，不是 1
    assert row_of(days[0], "600002")["lb"] is None and row_of(days[1], "600002")["lb"] is None
    assert days[0]["market"]["max_lb"] is None and "max_lb" in days[0]["market"]["missing"]
    assert days[2]["market"]["max_lb"] == 2


def test_st_uses_five_percent_and_is_left_out_of_market_counts():
    days = make_days(2, {"600001": {1: (10, 10.5, 10, 10.5)}, "600002": {1: "zt"}}, names={"600001": "ST甲"})
    row = row_of(days[1], "600001")
    assert row["st"] and row["up"] == 10.5 and row["dn"] == 9.5 and row["zt"]
    assert days[1]["market"]["zt_count"] == 1      # ST 的涨停不计入涨停家数


def test_ex_right_factor_from_reference_price():
    stocks: dict = {f"6000{i:02d}": {} for i in range(10, 20)}           # 其余股票前收对得上，才不会被判成缺口
    stocks["600001"] = {1: (5.0, 5.2, 5.0, 5.1, 5.0)}                    # 前收 5.0，昨收 10.0：10 送 10
    days = make_days(3, stocks)
    assert row_of(days[0], "600001")["xr"] is None                       # 链的起点不知道
    assert row_of(days[1], "600001")["xr"] == 2.0
    assert row_of(days[2], "600001")["xr"] == 1.0
    assert row_of(days[1], "600001")["up"] == 5.5                        # 涨停价按除权后的参考价算


def test_market_readings():
    stocks = {"600001": {1: "zt", 2: (11.5, 11.8, 11.4, 11.55)}, "600002": {1: "zt", 2: "zt"}, "600003": {1: "zb", 2: "dt"},
              "600004": {2: "halt"}}
    days = make_days(3, stocks)
    m1, m2 = days[1]["market"], days[2]["market"]
    assert (m1["zt_count"], m1["first_board_count"], m1["multi_board_count"], m1["max_lb"]) == (2, 2, 0, 1)
    assert m1["zb_rate"] == pytest.approx(33.33)
    assert m1["up_ratio"] == 75.0
    assert (m2["zt_count"], m2["dt_count"], m2["max_lb"], m2["stock_count"]) == (1, 1, 2, 3)
    assert m2["promote_rate"] == 50.0 and m2["promote_1to2"] == 50.0
    assert m2["zt_premium"] == pytest.approx(7.5)                         # +5% 与 +10% 的中位数
    assert days[0]["market"]["zt_premium"] is None and "zt_premium" in days[0]["market"]["missing"]
    assert m2["amount_total"] == pytest.approx(3.0) and m2["amount_chg_pct"] == pytest.approx(-25.0)


def test_gap_before_resets_chain():
    stocks = {f"6000{i:02d}": {2: (12.0, 12.0, 12.0, 12.0, 12.0)} for i in range(10)}
    days = make_days(4, stocks)
    assert days[2]["gap_before"] and days[2]["chain_index"] == 0 and days[2]["prev_date"] is None
    assert row_of(days[2], "600000")["xr"] is None
    assert not days[3]["gap_before"] and days[3]["chain_index"] == 1


def test_pool_fields_merge_and_missing_reason():
    pool = {"600001": panel.pool_fields({"first_seal": "093105", "seal_fund": 2.5e8, "broken_times": 1, "turnover": 12.345,
                                         "float_cap": 5.0e9, "tags": ["机器人", "液冷"]})}
    days = make_days(2, {"600001": {1: "zt"}, "600002": {1: "zt"}}, pools={1: pool})
    row = row_of(days[1], "600001")
    assert (row["first_seal"], row["seal_fund"], row["broken_times"], row["turnover"], row["float_cap"]) == \
        (931, 2.5, 1, 12.35, 50.0)
    assert row["tags"] == ["机器人", "液冷"]
    assert row_of(days[1], "600002")["first_seal"] is None
    assert days[1]["pool"]["available"] and not days[0]["pool"]["available"]
    assert "快照" in days[0]["pool"]["reason"]


# ── 回补 ──

def fake_records(day: str, n: int = 3000) -> list[dict]:
    rows = [{"market": "sh", "code": "000001", "name": "上证指数", "prev_close": 3000.0, "open": 3000.0, "high": 3010.0,
             "low": 2990.0, "close": 3005.0, "volume": 1, "amount": 1e11}]
    for i in range(n):
        rows.append({"market": "sh", "code": f"60{i:04d}"[:6] if i < 2000 else f"688{i - 2000:03d}", "name": f"股{i}",
                     "prev_close": 10.0, "open": 10.0, "high": 10.0, "low": 10.0, "close": 10.0, "volume": 100,
                     "amount": 1000.0})
    rows.append({"market": "sh", "code": "510300", "name": "某ETF", "prev_close": 4.0, "open": 4.0, "high": 4.0,
                 "low": 4.0, "close": 4.0, "volume": 100, "amount": 400.0})
    return rows


def test_build_rejects_future_and_bad_ranges(tmp_path):
    today = date(2026, 3, 13)
    with pytest.raises(panel.PanelError, match="未来日期"):
        panel.build("2026-03-02", "2026-03-20", root=tmp_path, today=today, fetcher=fake_records, sleep=lambda _s: None)
    with pytest.raises(panel.PanelError, match="晚于"):
        panel.build("2026-03-10", "2026-03-02", root=tmp_path, today=today, fetcher=fake_records, sleep=lambda _s: None)
    with pytest.raises(panel.PanelError, match="最早"):
        panel.build("2021-01-04", "2021-02-01", root=tmp_path, today=today, fetcher=fake_records, sleep=lambda _s: None)
    with pytest.raises(panel.PanelError, match="空的"):
        panel.update(root=tmp_path, today=today)


def test_build_stops_on_failure_and_resumes(tmp_path):
    days = business_days(6, "2026-03-02")           # 03-02 … 03-09
    holiday, broken = days[1], days[3]
    calls: list[str] = []

    def flaky(day: str) -> list[dict]:
        calls.append(day)
        if day == holiday:
            raise panel.NoPackage("404")
        if day == broken:
            raise RuntimeError("连接被重置")
        return fake_records(day)

    out = panel.build(days[0], days[-1], root=tmp_path, today=date(2026, 4, 1), fetcher=flaky, retries=2,
                      sleep=lambda _s: None)
    assert out["fetched"] == [days[0], days[2]]
    assert out["stopped"]["date"] == broken and "连接被重置" in out["stopped"]["reason"]
    assert calls.count(broken) == 2                  # 重试过
    status = panel.status(tmp_path)
    assert status["no_package"] == [holiday] and broken in status["failed"]
    assert (status["first"], status["last"], status["days"]) == (days[0], days[2], 2)

    calls.clear()
    out = panel.build(days[0], days[-1], root=tmp_path, today=date(2026, 4, 1), fetcher=fake_records,
                      sleep=lambda _s: None)
    assert out["fetched"] == days[3:] and out["stopped"] is None      # 只取没取到的，节假日不再问
    status = panel.status(tmp_path)
    assert status["failed"] == {} and status["days"] == 5
    day = panel.read_day(days[2], tmp_path)
    assert day["derived"] and day["prev_date"] == days[0] and len(day["rows"]) == 3000      # ETF 与指数不进行
    assert day["index"]["sh000001"]["c"] == 3005.0
    assert status["columns"]["daily"]["start"] == days[0] and status["columns"]["prev"]["start"] == days[2]
    assert status["columns"]["pool"]["start"] is None


def test_recent_404_is_not_recorded_as_holiday(tmp_path):
    days = business_days(3, "2026-03-02")

    def not_yet(day: str) -> list[dict]:
        if day == days[2]:
            raise panel.NoPackage("404")
        return fake_records(day)

    panel.build(days[0], days[2], root=tmp_path, today=date.fromisoformat(days[2]), fetcher=not_yet, sleep=lambda _s: None)
    assert panel.status(tmp_path)["no_package"] == []        # 当天的包可能只是还没发布，下次还要再试


def test_backward_extension_rederives_chain(tmp_path):
    days = business_days(4, "2026-03-02")
    kw = {"root": tmp_path, "today": date(2026, 4, 1), "fetcher": fake_records, "sleep": lambda _s: None}
    panel.build(days[2], days[3], **kw)
    assert panel.read_day(days[2], tmp_path)["chain_index"] == 0
    panel.build(days[0], days[0], **kw)                       # 只要了第一天，也会把中间接上，不留洞
    assert panel.list_days(tmp_path) == days
    assert [panel.read_day(d, tmp_path)["chain_index"] for d in days] == [0, 1, 2, 3]


def test_name_history_st_and_listed():
    names = NameHistory({"600001": {"listed": "2020-01-02", "names": [
        {"name": "甲股份", "from": "2020-01-02", "to": "2025-05-06"}, {"name": "*ST甲", "from": "2025-05-06", "to": None}]},
        "600002": {"listed": None, "names": [{"name": "乙", "from": None, "to": None}]}})
    assert names.listed("600001") == "2020-01-02" and names.listed("600002") is None
    assert names.is_st("600001", "2024-01-02") is False and names.is_st("600001", "2026-01-02") is True
    assert names.is_st("600002", "2026-01-02") is None


# ── 写入锁、进度、回补期间的可用范围 ──

KW = {"today": date(2026, 4, 1), "fetcher": fake_records, "sleep": lambda _s: None}


def test_writer_lock_is_exclusive_and_status_reports_updating(tmp_path):
    days = business_days(4, "2026-03-02")
    panel.build(days[2], days[3], root=tmp_path, **KW)
    assert panel.status(tmp_path)["updating"] is None
    with panel.writing(tmp_path, "build", days[0], days[1]) as progress:
        progress.set(current=days[1])
        up = panel.status(tmp_path)["updating"]
        assert up["active"] and not up["inferred"] and up["action"] == "build" and up["pid"] == os.getpid()
        assert up["range"] == {"start": days[0], "end": days[1]} and up["phase"] == "fetch" and up["current"] == days[1]
        assert up["since"][-6] in "+-" and "回补历史" in up["text"] and days[0] in up["text"]
        # 第二个写入者拿不到锁：拒绝，原因是给人看的话
        for call in (lambda: panel.build(days[0], days[1], root=tmp_path, **KW), lambda: panel.update(root=tmp_path, **KW),
                     lambda: panel.rederive(root=tmp_path)):
            with pytest.raises(panel.PanelBusy, match="另一个任务正在回补历史"):
                call()
        assert panel.list_days(tmp_path) == days[2:]
    assert panel.status(tmp_path)["updating"] is None and not (panel.panel_dir(tmp_path) / panel.PROGRESS_NAME).exists()
    out = panel.build(days[0], days[1], root=tmp_path, **KW)           # 锁放开后照常
    assert out["status"]["updating"] is None and out["status"]["days"] == 4


def test_cli_reports_busy_as_refusal(tmp_path, monkeypatch):
    from backtest.tactics import cli
    days = business_days(2, "2026-03-02")
    panel.build(days[0], days[1], root=tmp_path, **KW)
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    with panel.writing(tmp_path, "update"):
        out = cli.handle({"action": "panel_update"})
        assert out["ok"] is False and "另一个任务正在补到最近交易日" in out["refused"]["reason"]
        assert "等它结束" in out["refused"]["remedy"]
        assert cli.handle({"action": "panel_status"})["result"]["updating"]["action"] == "update"


def backfilling(tmp_path) -> list[str]:
    """已有后 4 天算好的面板，前 3 天的行情刚下载、还没算派生列（回补历史进行到一半的样子）。"""
    days = business_days(7, "2026-03-02")
    panel.build(days[3], days[6], root=tmp_path, **KW)
    for day in days[:3]:
        panel.write_day(panel.raw_day(day, fake_records(day)), tmp_path)
    return days


def test_status_during_backfill_is_consistent_with_columns(tmp_path):
    days = backfilling(tmp_path)
    status = panel.status(tmp_path)
    assert (status["first"], status["last"], status["days"], status["ready"]) == (days[3], days[6], 4, True)
    assert status["first"] == status["columns"]["daily"]["start"]                  # 两个口径一致
    assert status["files"] == {"first": days[0], "last": days[6], "days": 7}
    assert status["pending"]["count"] == 3 and (status["pending"]["first"], status["pending"]["last"]) == (days[0], days[2])
    assert "回测不用它们" in status["pending"]["reason"]
    assert panel.ready_days(tmp_path) == days[3:]
    # 没登记进度的旧版进程：刚有新文件写入就推断还在回补；文件旧了就不再这么说
    up = status["updating"]
    assert up["active"] and up["inferred"] and up["since"] is None and up["range"] == {"start": days[0], "end": days[2]}
    old = time.time() - 3600
    for year in panel.panel_dir(tmp_path).glob("[0-9][0-9][0-9][0-9]"):
        os.utime(year, (old, old))
    assert panel.status(tmp_path)["updating"] is None
    # 回补结束、派生列算完：三处范围重新一致
    panel.rederive(root=tmp_path)
    done = panel.status(tmp_path)
    assert (done["first"], done["days"], done["pending"], done["columns"]["daily"]["start"]) == (days[0], 7, None, days[0])
    assert [panel.read_day(d, tmp_path)["chain_index"] for d in days] == list(range(7))
    assert not (panel.panel_dir(tmp_path) / panel.DERIVE_TMP).exists()


def test_run_during_backfill_uses_longest_ready_segment(tmp_path, monkeypatch):
    from backtest.tests.test_tactics_support import tactic
    from backtest.tactics import report as rep
    days = backfilling(tmp_path)
    today = date(2026, 4, 1)
    req = {"tactic": tactic(), "range": {"start": days[0], "end": days[6]}, "oos_ratio": 0}
    out = rep.run_backtest(req, root=tmp_path, today=today)
    header = out["header"]
    assert header["range"] == {"requested_start": days[0], "requested_end": days[6], "start": days[3], "end": days[6]}
    assert any("还没算好" in n and "已算好的最长连续段" in n and days[3] in n for n in header["notes"])
    assert header["panel"]["first"] == days[3] and header["panel"]["pending"]["count"] == 3
    assert header["panel"]["files"]["first"] == days[0] and header["ran_at"][-6] in "+-"
    # 请求的区间整段都还没算好：拒绝，说的是人话
    with pytest.raises(rep.Refused) as exc:
        rep.run_backtest({**req, "range": {"start": days[0], "end": days[2]}}, root=tmp_path, today=today)
    assert "还没算好" in exc.value.reason and days[3] in exc.value.reason and "python" not in exc.value.remedy
    # 一天都没算好
    raw_only = tmp_path / "raw"
    panel.write_day(panel.raw_day(days[0], fake_records(days[0])), raw_only)
    with pytest.raises(rep.Refused) as exc:
        rep.run_backtest(req, root=raw_only, today=today)
    assert "一天都没算好" in exc.value.reason and "python" not in exc.value.remedy
    # 读的中途面板被重算（派生链接不上）：重读几次仍不稳就拒绝，不拿半新半旧的数据算
    monkeypatch.setattr(rep.time, "sleep", lambda _s: None)
    broken = panel.read_day(days[5], tmp_path)
    broken["chain_index"] = 99
    panel.write_day(broken, tmp_path)
    with pytest.raises(rep.Refused, match="正在重算派生数据"):
        rep.run_backtest(req, root=tmp_path, today=today)
    assert panel.chain_broken(panel.read_day(days[4], tmp_path), broken)
    assert not panel.chain_broken(None, broken) and panel.chain_broken(None, {"derived": False})


def test_interrupted_rederive_is_marked_and_redone(tmp_path):
    days = business_days(5, "2026-03-02")
    panel.build(days[0], days[4], root=tmp_path, **KW)
    meta = panel.read_meta(tmp_path)
    meta["deriving"] = {"since": days[2]}                 # 换文件的中途进程死了
    panel.write_meta(meta, tmp_path)
    status = panel.status(tmp_path)
    assert (status["first"], status["last"], status["days"]) == (days[0], days[1], 2) and status["pending"]["first"] == days[2]
    tampered = panel.read_day(days[3], tmp_path)
    tampered["chain_index"] = 77
    panel.write_day(tampered, tmp_path)
    panel.update(root=tmp_path, today=date.fromisoformat(days[4]))          # 没有新日子要取，也会把没算完的接着算完
    assert panel.status(tmp_path)["days"] == 5 and "deriving" not in panel.read_meta(tmp_path)
    assert panel.read_day(days[3], tmp_path)["chain_index"] == 3
    assert json.loads((panel.panel_dir(tmp_path) / "meta.json").read_text(encoding="utf-8"))["first"] == days[0]
