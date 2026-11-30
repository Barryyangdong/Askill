"""印花税 / 过户费按成交日期取(审查 D #2)。规则表在 datasources/cn_equity_fees.json,TS 交易日志读同一份。"""
from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
from pathlib import Path

import pandas as pd
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from backtest.engines.china_a import ChinaAEngine, fee_rates_on  # noqa: E402


def _sell_minus_buy(eng: ChinaAEngine, day: str) -> float:
    eng._bar_ts = pd.Timestamp(day)
    size, price = 10_000, 10.0
    return eng.calc_commission(size, price, -1, is_open=False) - eng.calc_commission(size, price, 1, is_open=True)


def test_stamp_tax_halved_from_2023_08_28():
    eng = ChinaAEngine({})
    assert _sell_minus_buy(eng, "2023-08-25") == pytest.approx(100_000 * 0.001)
    assert _sell_minus_buy(eng, "2023-08-28") == pytest.approx(100_000 * 0.0005)


def test_full_sell_fee_2023_01_05_matches_review_example():
    """审查反例:2023-01-05 卖出 1 万股 @10 —— 佣金 25 + 过户费 1 + 印花税 100 = 126 元。"""
    eng = ChinaAEngine({})
    eng._bar_ts = pd.Timestamp("2023-01-05")
    assert eng.calc_commission(10_000, 10.0, -1, is_open=False) == pytest.approx(126.0)


def test_transfer_fee_by_date():
    assert fee_rates_on(pd.Timestamp("2022-04-28").date())["transfer_fee"] == pytest.approx(0.00002)
    assert fee_rates_on(pd.Timestamp("2022-04-29").date())["transfer_fee"] == pytest.approx(0.00001)
    assert fee_rates_on(pd.Timestamp("2008-09-18").date())["stamp_tax_buy"] == pytest.approx(0.001)
    assert fee_rates_on(pd.Timestamp("2008-09-19").date())["stamp_tax_buy"] == 0


def test_explicit_config_wins_over_schedule():
    eng = ChinaAEngine({"stamp_tax": 0.0005, "transfer_fee": 0.0})
    assert _sell_minus_buy(eng, "2021-06-01") == pytest.approx(100_000 * 0.0005)


def test_schedule_file_is_the_shared_source():
    table = json.loads((Path(ROOT) / "datasources" / "cn_equity_fees.json").read_text(encoding="utf-8"))
    latest = table["stamp_tax"]["schedule"][-1]
    assert latest["since"] == "2023-08-28" and latest["sell"] == 0.0005


def test_run_uses_bar_date_for_fees():
    """真跑一遍:2023-08 跨越减半日,卖出费用按成交那天的税率。"""
    idx = pd.to_datetime(["2023-08-23", "2023-08-24", "2023-08-25", "2023-08-28", "2023-08-29"]).astype("datetime64[ns]")
    df = pd.DataFrame({"open": [10.0] * 5, "high": [10.0] * 5, "low": [10.0] * 5, "close": [10.0] * 5, "volume": [1e7] * 5}, index=idx)
    sig = pd.Series([1.0, 0.0, 1.0, 0.0, 0.0], index=idx)

    class L:
        name = "test"
        def fetch(self, codes, start, end, fields=None, interval="1D"):
            return {"600000.SH": df}

    class S:
        def generate(self, data_map):
            return {"600000.SH": sig}

    cfg = {"codes": ["600000.SH"], "initial_cash": 1_000_000.0, "start_date": "2023-08-23", "end_date": "2023-08-29",
           "interval": "1D", "position_adjustment": "rebalance", "slippage": 0.0}
    eng = ChinaAEngine(dict(cfg))
    with contextlib.redirect_stdout(io.StringIO()):
        eng.run_backtest(config=cfg, loader=L(), signal_engine=S(), run_dir=Path(tempfile.mkdtemp()), bars_per_year=252)
    sells = [f for f in eng.fill_records if f.action in ("close", "decrease")]
    assert len(sells) >= 2
    by_day = {f.timestamp.date().isoformat(): f for f in sells}
    def stamp(f):
        notional = abs(float(f.signed_quantity)) * f.execution_price
        return f.fee - max(notional * 0.00025, 5.0) - notional * 0.00001
    assert stamp(by_day["2023-08-25"]) == pytest.approx(abs(float(by_day["2023-08-25"].signed_quantity)) * 10.0 * 0.001, rel=1e-6)
    assert stamp(by_day["2023-08-29"]) == pytest.approx(abs(float(by_day["2023-08-29"].signed_quantity)) * 10.0 * 0.0005, rel=1e-6)
