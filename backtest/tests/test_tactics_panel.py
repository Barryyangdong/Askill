"""战法面板：涨跌停价、板块比例、连板、炸板 / 一字、除权因子、大盘读数、回补的断点续传。不联网。"""
from __future__ import annotations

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
