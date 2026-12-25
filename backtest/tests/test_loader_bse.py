"""北交所日线：baostock 没有北交所，改走腾讯不复权 + 新浪前复权因子（和 baostock 前复权同一口径）。
假数据覆盖：分流到腾讯、手换成股、前复权与除权日的前收、停牌天数、老代码提示、认不出的单位和别只票的因子。"""

from __future__ import annotations

import json
import math
import os
import sys
from decimal import Decimal

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from backtest.engines.china_a import _exchange_band, band_prices  # noqa: E402
from backtest.loader import LoaderError, VibeLoader, price_basis  # noqa: E402

BARS = [  # 腾讯不复权日线；12-05 是除权日（10 派 2 元：因子从 1.2 变成 1.0）
    ("2024-12-02", 12.0, 12.5, 11.8, 12.2, 1000.25),
    ("2024-12-03", 12.2, 12.6, 12.0, 12.4, 2000.0),
    # 12-04 停牌，腾讯不列
    ("2024-12-05", 10.4, 10.6, 10.2, 10.5, 3000.0),
    ("2024-12-06", 10.5, 10.9, 10.4, 10.8, 1500.5),
]
FACTORS = 'var bj920819qfq={"total":3,"data":[{"d":"2024-12-05","f":"1.0000"},{"d":"2024-11-01","f":"1.2000"},{"d":"1900-01-01","f":"1.2000"}]}'
CALENDAR = ["2024-12-02", "2024-12-03", "2024-12-04", "2024-12-05", "2024-12-06"]


def _serve(monkeypatch, tmp_path, *, unit="手", code="bj920819", factors=FACTORS, kline_failed=False, calendar=True):
    import backtest.loader as loader
    for sub in ("raw", "adjust/raw", "calendar/raw"):
        (tmp_path / sub).mkdir(parents=True, exist_ok=True)
    rows = [{"code": code, "adjust": "none", "date": d, "open": o, "high": h, "low": lo, "close": c, "volume": v} for d, o, h, lo, c, v in BARS]
    (tmp_path / "raw" / "extracted_tx.json").write_text(json.dumps({"rows": rows}), encoding="utf-8")
    (tmp_path / "adjust" / "raw" / "f.js").write_text(factors, encoding="utf-8")
    cal = [{"code": "sh000001", "adjust": "none", "date": d, "open": 1, "high": 1, "low": 1, "close": 1, "volume": 1} for d in CALENDAR]
    (tmp_path / "calendar" / "raw" / "extracted_cal.json").write_text(json.dumps({"rows": cal}), encoding="utf-8")
    seen = []

    def fake(endpoint, symbol, args, out_dir, *rest):
        seen.append((endpoint, symbol, dict(args)))
        if endpoint == "tx_kline" and symbol == "sh000001":
            if not calendar:
                raise LoaderError("tx_kline 取 sh000001 超时（120s）")
            return {"status": "ok", "extra": {"raw_files": ["raw/p0.json", "raw/extracted_cal.json"]}}
        if endpoint == "tx_kline":
            if kline_failed:
                return {"status": "failed", "note": "腾讯 K 线没有数据"}
            return {"status": "ok", "evidence": [{"field": "kline_volume", "unit": unit}], "extra": {"raw_files": ["raw/p0.json", "raw/extracted_tx.json"]}}
        if endpoint == "sina_adjust_factor":
            return {"status": "ok", "extra": {"raw_files": ["raw/f.js"]}}
        pytest.fail(f"北交所不该去取 {endpoint}")
    monkeypatch.setattr(loader, "_run_fetch", fake)
    return seen


def test_bse_goes_to_tencent_and_sina_not_baostock(tmp_path, monkeypatch):
    seen = _serve(monkeypatch, tmp_path)
    ld = VibeLoader(out_dir=tmp_path)
    df = ld.fetch(["920819.BJ"], "2024-12-03", "2024-12-06")["920819.BJ"]
    assert [e for e, *_ in seen] == ["tx_kline", "sina_adjust_factor", "tx_kline"]
    assert seen[0][1] == "920819.BJ" and seen[0][2]["adjust"] == "" and seen[0][2]["start"] < "2024-12-03", "多取一段算区间第一天的前收"
    assert seen[1][2] == {"kind": "qfq"} and seen[2][1] == "sh000001"
    assert [str(d.date()) for d in df.index] == ["2024-12-03", "2024-12-05", "2024-12-06"], "切回请求区间"
    assert df.index.dtype == "datetime64[ns]"
    # 前复权：除权日以前 ÷1.2
    assert df["close"].tolist() == [round(12.4 / 1.2, 4), 10.5, 10.8]
    assert df["pre_close"].tolist() == [round(12.2 / 1.2, 4), round(12.4 / 1.2, 4), 10.5], "前收 = 上一交易日前复权收盘"
    # 手 → 股（腾讯北交所成交量带小数手）
    assert df["volume"].tolist() == [200000.0, 300000.0, 150050.0]
    # 不复权开盘；前收在除权日折成除权参考价 12.4 × 1.0 / 1.2 = 10.333… → 10.33
    assert df["raw_open"].tolist() == [12.2, 10.4, 10.5]
    assert df["raw_pre_close"].tolist() == [12.2, 10.33, 10.5]
    assert "is_st" not in df.columns and "ipo_yyyymmdd" not in df.columns
    prov = ld.provenance["920819.BJ"]
    assert prov.endpoint == "tx_kline" and prov.halted_bars == 1 and "停牌 1 天" in prov.note
    assert prov.raw_refs == ["raw/p0.json", "raw/extracted_tx.json", "adjust/raw/f.js", "calendar/raw/extracted_cal.json"]
    assert "北交所" in prov.price_basis and "baostock 前复权日线（adjustflag=2）" not in prov.price_basis


def test_close_only_callers_skip_nothing_they_need(tmp_path, monkeypatch):
    _serve(monkeypatch, tmp_path)
    df = VibeLoader(out_dir=tmp_path, limit_prices=False).fetch(["920819.BJ"], "2024-12-02", "2024-12-06")["920819.BJ"]
    assert "raw_open" not in df.columns and df["close"].iloc[-1] == 10.8
    assert math.isnan(df["pre_close"].iloc[0]), "最早一根没有上一交易日：前收缺着（上市首日引擎不设涨跌幅）"


def test_unknown_volume_unit_is_missing_not_guessed(tmp_path, monkeypatch):
    _serve(monkeypatch, tmp_path, unit="")
    ld = VibeLoader(out_dir=tmp_path)
    df = ld.fetch(["920819.BJ"], "2024-12-02", "2024-12-06")["920819.BJ"]
    assert df["volume"].isna().all() and "成交量单位认不出" in ld.provenance["920819.BJ"].note


def test_shares_unit_is_not_multiplied(tmp_path, monkeypatch):
    _serve(monkeypatch, tmp_path, unit="股")
    df = VibeLoader(out_dir=tmp_path).fetch(["920819.BJ"], "2024-12-02", "2024-12-06")["920819.BJ"]
    assert df["volume"].iloc[0] == 1000.0


def test_wrong_instrument_is_refused(tmp_path, monkeypatch):
    _serve(monkeypatch, tmp_path, code="bj920118")
    ld = VibeLoader(out_dir=tmp_path)
    assert ld.fetch(["920819.BJ"], "2024-12-02", "2024-12-06") == {}
    assert "不是同一只" in ld.failures["920819.BJ"]
    _serve(monkeypatch, tmp_path, factors=FACTORS.replace("bj920819", "bj920118"))
    ld = VibeLoader(out_dir=tmp_path)
    assert ld.fetch(["920819.BJ"], "2024-12-02", "2024-12-06") == {}
    assert "新浪复权因子是 bj920118 的" in ld.failures["920819.BJ"]


def test_old_bse_code_names_both_switch_dates_and_the_new_code(tmp_path, monkeypatch):
    seen = _serve(monkeypatch, tmp_path)
    ld = VibeLoader(out_dir=tmp_path)
    assert ld.fetch(["831832.BJ"], "2024-12-02", "2024-12-06") == {}
    why = ld.failures["831832.BJ"]
    assert all(part in why for part in ("920 开头的新代码", "2025-05-06", "2025-10-09", "920932")), why
    assert seen == [], "不拿停用的代码去问行情"
    _serve(monkeypatch, tmp_path, kline_failed=True)
    ld = VibeLoader(out_dir=tmp_path)
    assert ld.fetch(["833994.BJ"], "2024-12-02", "2024-12-06") == {}
    assert ld.failures["833994.BJ"] == "tx_kline 返回 failed：腾讯 K 线没有数据", "换代码以前就转板的没有新代码，照实说取数的原因"


def test_calendar_missing_says_halts_are_unknown(tmp_path, monkeypatch):
    _serve(monkeypatch, tmp_path, calendar=False)
    ld = VibeLoader(out_dir=tmp_path)
    ld.fetch(["920819.BJ"], "2024-12-02", "2024-12-06")
    prov = ld.provenance["920819.BJ"]
    assert prov.halted_bars == 0 and "停牌天数这次数不清" in prov.note


def test_pre_bse_range_still_refused(tmp_path, monkeypatch):
    import backtest.loader as loader
    monkeypatch.setattr(loader, "_run_fetch", lambda *a: pytest.fail("早于开市的区间不取数"))
    with pytest.raises(LoaderError, match="2021-11-15"):
        VibeLoader(out_dir=tmp_path)._fetch_one("920819.BJ", "2021-11-01", "2022-01-01")


def test_price_basis_names_the_bse_route_only_when_bse_codes_are_in():
    plain = price_basis("a_share")
    assert plain == price_basis("a_share", ["600519.SH"]) and "北交所" not in plain
    assert "北交所" in price_basis("a_share", ["920819.BJ"]) and "baostock 前复权日线（adjustflag=2）" not in price_basis("a_share", ["920819.BJ"])
    mixed = price_basis("a_share", ["600519.SH", "920819.BJ"])
    assert "baostock 前复权日线" in mixed and "北交所" in mixed


def test_bse_limit_prices_truncate_toward_the_band():
    """北交所涨停价向下、跌停价向上取到分（前收 18.92：涨停 24.59，四舍五入会是 24.60）；沪深照旧四舍五入。"""
    assert band_prices(Decimal("18.92"), Decimal("0.3"), Decimal("0.3"), bse=True) == (13.25, 24.59)
    assert band_prices(Decimal("18.92"), Decimal("0.3"), Decimal("0.3")) == (13.24, 24.6)
    bar = {"raw_open": 24.59, "raw_pre_close": 18.92}
    assert _exchange_band(bar, 0.3, bse=True) == (24.59, 13.25, 24.59), "开在 24.59 就是封死的涨停"
