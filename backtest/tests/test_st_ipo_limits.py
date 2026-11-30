"""回测成交可行性:ST 5%、新股上市前几日的涨跌幅(审查 D #7 / 任务 #9)。不联网,用构造的 bar 逐条逼出规则。"""
from __future__ import annotations

import os
import sys
from datetime import date

import pandas as pd
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from backtest.engines.china_a import ST_10PCT_FROM, ChinaAEngine, _price_limit  # noqa: E402


def bar(day: str, raw_pre: float, raw_open: float, **extra) -> pd.Series:
    """复权价 = 不复权价(这里不涉及除权),滑点 0。"""
    d = {"open": raw_open, "high": raw_open, "low": raw_open, "close": raw_open, "pre_close": raw_pre,
         "raw_open": raw_open, "raw_pre_close": raw_pre, **extra}
    return pd.Series(d, name=pd.Timestamp(day))


def eng() -> ChinaAEngine:
    return ChinaAEngine({"slippage": 0.0})


def test_st_main_board_limit_before_2026_07_06():
    assert _price_limit("600001.SH", date(2025, 6, 3), is_st=True) == 0.05
    assert _price_limit("600001.SH", date(2026, 7, 6), is_st=True) == 0.10
    assert _price_limit("300001.SZ", date(2025, 6, 3), is_st=True) == 0.20, "创业板 ST 也是 20%"
    # 2020-08-24 创业板改革以前:ST ±5%,普通 ±10%;改革当天起一律 ±20%
    assert _price_limit("300001.SZ", date(2020, 8, 21), is_st=True) == 0.05
    assert _price_limit("300001.SZ", date(2020, 8, 21)) == 0.10
    assert _price_limit("300001.SZ", date(2020, 8, 24), is_st=True) == 0.20
    assert _price_limit("600001.SH", date(2025, 6, 3)) == 0.10


def test_st_one_word_board_cannot_be_bought():
    """审查反例:*ST 前收 3.00,开盘一字封在 3.15(+5%)。以前按 10% 算涨停价 3.30,判成能买。"""
    e = eng()
    assert not e.can_execute("600001.SH", 1, bar("2025-06-03", 3.00, 3.15, is_st=1.0))
    assert e.can_execute("600001.SH", 1, bar("2025-06-03", 3.00, 3.15, is_st=0.0))
    assert e.can_execute("600001.SH", 1, bar("2025-06-03", 3.00, 3.10, is_st=1.0))
    # ST 跌停一字(−5%)卖不出去
    assert not e.can_execute("600001.SH", 0, bar("2025-06-03", 3.00, 2.85, is_st=1.0))


def test_ipo_first_five_days_have_no_band():
    """科创板、创业板(2020-08-24 起)、主板(2023-04-10 起)上市前 5 个交易日不设涨跌幅:开盘 +25% 不能被拦。"""
    e = eng()
    assert e.can_execute("688001.SH", 1, bar("2025-03-05", 50.0, 62.5, listing_day=3.0, ipo_yyyymmdd=20250303.0))
    assert not e.can_execute("688001.SH", 1, bar("2025-03-12", 50.0, 62.5, listing_day=6.0, ipo_yyyymmdd=20250303.0)), "第 6 天起恢复 20%"
    assert e.can_execute("603001.SH", 1, bar("2023-05-05", 10.0, 13.0, listing_day=2.0, ipo_yyyymmdd=20230504.0))
    assert e.can_execute("301001.SZ", 1, bar("2021-03-05", 10.0, 13.0, listing_day=5.0, ipo_yyyymmdd=20210301.0))


def test_old_main_board_ipo_first_day_44_pct():
    """主板 2023-04-10 前上市的新股首日 +44% / −36%,第二天起 10%。"""
    e = eng()
    assert e.can_execute("603002.SH", 1, bar("2020-01-03", 10.0, 14.0, listing_day=1.0, ipo_yyyymmdd=20200103.0))
    assert not e.can_execute("603002.SH", 1, bar("2020-01-03", 10.0, 14.4, listing_day=1.0, ipo_yyyymmdd=20200103.0)), "开在 +44% 就是封死"
    assert not e.can_execute("603002.SH", 1, bar("2020-01-06", 14.4, 15.84, listing_day=2.0, ipo_yyyymmdd=20200103.0)), "第二天 10% 一字"


def test_ipo_window_unknown_is_conservatively_not_traded():
    """回测区间从上市后几天才开始、数不清是第几个交易日:保守不成交(不按普通涨跌幅去猜)。"""
    e = eng()
    assert not e.can_execute("688003.SH", 1, bar("2025-03-06", 50.0, 51.0, listing_day=float("nan"), ipo_yyyymmdd=20250303.0))
    assert e.can_execute("688003.SH", 1, bar("2025-04-06", 50.0, 51.0, listing_day=float("nan"), ipo_yyyymmdd=20250303.0))


def test_without_st_or_ipo_data_behaves_as_before():
    e = eng()
    assert e.can_execute("600001.SH", 1, bar("2025-06-03", 3.00, 3.15))
    assert not e.can_execute("600001.SH", 1, bar("2025-06-03", 3.00, 3.30))


def test_st_switch_date_matches_data_layer():
    sys.path.insert(0, os.path.join(ROOT, ".agents", "skills", "data-access", "scripts"))
    from sources import shortline as S
    assert ST_10PCT_FROM.isoformat() == S.ST_10PCT_FROM
