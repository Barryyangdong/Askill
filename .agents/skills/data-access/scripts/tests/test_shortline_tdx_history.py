"""情绪历史补数(cn_shortline_daily_tdx):通达信每日盘后包按收盘价推算东财保留期以外的六项读数。全程不联网。

口径对照(2026-11-19 ~ 12-08 实测,和东财原生同一天比)写在 docs/handoff/worklog/node-history-keep-done.md;
这里守的是那次对照里定下来的规则:不收 ST、北交所涨停价向下取到分、停牌不算、连板往前追、形状和东财原生一致。
"""
from __future__ import annotations

import pytest

from test_registry_sources import _ctx
from sources import mappers_shortline as M
from sources import shortline as S
from sources import shortline_emotion as E
from sources import shortline_tdx_history as T


def _row(code: str, prev: float, close: float, *, high: float | None = None, name: str = "", market: str = "", amount: float = 1e8) -> dict:
    mk = market or ("sh" if code.startswith("6") else "bj" if code.startswith(("920", "43", "83", "87")) else "sz")
    return {"market": mk, "code": code, "name": name or f"股{code}", "prev_close": prev, "high": close if high is None else high,
            "close": close, "amount": amount}


class TestClassify:
    def test_limit_rules_by_board(self):
        day = "2026-11-27"
        c = T.classify([
            _row("600001", 10.0, 11.0),                  # 主板涨停
            _row("600002", 10.0, 10.99, high=11.0),      # 摸到涨停价没封住 = 炸板
            _row("300001", 10.0, 12.0),                  # 创业板 20%
            _row("300002", 10.0, 11.0),                  # 创业板涨 10% 不是涨停
            _row("688001", 10.0, 12.0),                  # 科创板 20%
            _row("920505", 21.76, 28.28),                # 北交所:21.76 × 1.3 = 28.288,涨停价向下取 28.28
            _row("600003", 10.0, 9.0),                   # 跌停
            _row("600004", 1.15, 1.27),                  # 1.15 × 1.1 = 1.265,四舍五入 1.27(浮点会舍成 1.26)
        ], day)
        assert c["600001"]["zt"] and not c["600001"]["zb"]
        assert c["600002"]["zb"] and not c["600002"]["zt"]
        assert c["300001"]["zt"] and not c["300002"]["zt"]
        assert c["688001"]["zt"]
        assert c["920505"]["zt"], "北交所四舍五入会算出 28.29,一只都对不上东财"
        assert c["600003"]["dt"] and not c["600003"]["zt"]
        assert c["600004"]["zt"]
        assert c["600001"]["ret"] == 10.0

    def test_st_suspended_and_non_a_shares_are_left_out(self):
        c = T.classify([
            _row("600180", 0.67, 0.74, name="*ST瑞茂"),   # 东财三张池都不收 ST
            _row("600759", 1.67, 1.84, name="ST洲际"),
            _row("002542", 1.13, 1.24, name="*ＳＴ中岩"),  # 全角也认
            _row("600005", 10.0, 11.0, amount=0),         # 停牌
            _row("510300", 4.0, 4.4, market="sh"),        # ETF
            _row("200001", 4.0, 4.4, market="sz"),        # B 股
        ], "2026-12-01")
        assert c == {}

    def test_chinext_before_reform_is_10pct(self):
        c = T.classify([_row("300003", 10.0, 11.0)], "2020-08-21")
        assert c["300003"]["zt"]


@pytest.fixture
def packages(monkeypatch):
    """五个交易日的假盘后包:000001 连板 4 天、000002 两连板后断、000003 昨天首板今天晋级、000004 昨天首板今天大跌。"""
    days = ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04", "2026-09-07"]
    zt = lambda c: _row(c, 10.0, 11.0)  # noqa: E731
    flat = lambda c, ret=0.0: _row(c, 10.0, round(10.0 * (1 + ret / 100), 2))  # noqa: E731
    pk = {
        "2026-09-01": [flat("000001"), zt("000002"), flat("000003"), flat("000004")],
        "2026-09-02": [zt("000001"), zt("000002"), flat("000003"), flat("000004")],
        "2026-09-03": [zt("000001"), flat("000002", -3), flat("000003"), flat("000004")],
        "2026-09-04": [zt("000001"), flat("000002"), zt("000003"), zt("000004"), _row("000005", 10.0, 10.5, high=11.0)],
        "2026-09-07": [zt("000001"), flat("000002"), zt("000003"), flat("000004", -6.5), _row("000005", 10.0, 10.2, high=11.0)],
    }
    loads: list[str] = []

    def package(day):
        loads.append(day)
        return T.classify(pk[day], day)

    T._ZT_MEMO.clear()
    T._FULL.clear()
    T._SOURCES.clear()
    monkeypatch.setattr(T, "_package", package)
    monkeypatch.setattr(S, "is_trade_day", lambda d: d in days)
    monkeypatch.setattr(S, "is_settled", lambda d: True)
    monkeypatch.setattr(S, "trade_dates_ending_at", lambda end, n=10: [d for d in days if d <= end][-n:])
    yield loads
    T._ZT_MEMO.clear()
    T._FULL.clear()
    T._SOURCES.clear()


class TestDaily:
    def test_readings(self, packages):
        r = T.build_daily_tdx("2026-09-07")
        assert (r["date"], r["prev_date"], r["settled"], r["origin"]) == ("2026-09-07", "2026-09-04", True, "tdx_package")
        x = r["readings"]
        assert (x["limit_up"], x["highest_board"]) == (2, 4), "000001 从 09-02 起连着 4 天收在涨停价"
        assert x["broken_rate"] == round(1 / 3, 3), "000005 摸板没封"
        # 昨天(09-04)涨停的三只:000001 +10、000003 +10、000004 −6.5
        assert (x["money_effect"], x["deep_loss"], x["sample"]) == (10.0, 1, 3)
        # 昨天的首板:000003、000004(000001 是 3 连板);今天 000003 晋级
        assert (x["promotion_1to2"], x["promotion_base"], x["promotion_promoted"]) == (0.5, 2, 1)
        assert x["reasons"] == {}

    def test_same_shape_as_eastmoney_readings(self, packages, monkeypatch):
        """情绪历史按同一套键读,两份形状必须一样。"""
        x = T.build_daily_tdx("2026-09-07")["readings"]
        monkeypatch.setattr(S, "pool", lambda kind, day: [])
        monkeypatch.setattr(S, "settled_pool", lambda d: None)
        monkeypatch.setattr(S, "zt_pool", lambda d: None)
        monkeypatch.setattr(S, "prev_trade_date", lambda d: "2026-09-04")
        assert set(x) == set(E.daily_readings("2026-09-07"))

    def test_each_package_is_loaded_once_per_process(self, packages):
        T.build_daily_tdx("2026-09-07")
        T.build_daily_tdx("2026-09-04")
        assert sorted(packages) == sorted(set(packages)), "连板往前追的几天同一进程里只下一次"

    def test_suspended_yesterday_limit_up_is_a_note_not_a_gap(self, packages):
        """昨天涨停、今天停牌的票:样本少一只是定局,不算缺口 —— 否则这一天永远是 partial、永远存不下来。"""
        packages_day = "2026-09-07"
        T._FULL.clear(); T._ZT_MEMO.clear()
        orig = T._package
        T._package = lambda d: {c: v for c, v in orig(d).items() if not (d == packages_day and c == "000004")}  # type: ignore[assignment]
        try:
            r = T.build_daily_tdx(packages_day)
        finally:
            T._package = orig  # type: ignore[assignment]
        assert r["readings"]["reasons"] == {} and r["readings"]["sample"] == 2
        assert r["sample_note"] == "昨日涨停股有 1 只这一天停牌或没有收盘价,样本 2/3"
        d = M.shortline_daily_tdx_map(r, _ctx(symbol="MARKET", market="CN", source="tdx+calc", ep={"id": "cn_shortline_daily_tdx"}))
        assert d.get("status") is None, "不是 partial:能进长期缓存"
        assert any("样本 2/3" in (e.get("note") or "") for e in d["evidence"] if e["field"] == "money_effect_sample")

    def test_package_itself_is_not_kept_only_a_small_extract(self, packages, tmp_path):
        from sources._http import capture
        with capture(str(tmp_path), "tdx+calc", "daily_readings") as cap:
            T.build_daily_tdx("2026-09-07")
        assert [r["kind"] for r in cap.raws] == ["extracted"], "盘后包原文不落盘(快照永久留,原文会跟着永久留)"
        import json
        ex = json.loads((tmp_path / cap.raws[0]["raw_ref"]).read_text())
        assert ex["limit_up"] == [["000001", "股000001", 4], ["000003", "股000003", 2]]
        assert [x[0] for x in ex["prev_limit_up"]] == ["000001", "000003", "000004"]

    def test_no_first_board_and_missing_rows_are_not_zero(self, packages, monkeypatch):
        r = T.readings_from("2026-09-07", {}, {"000009": "停牌股"}, {"000009": 2}, {})
        for k in ("limit_up", "highest_board", "broken_rate", "money_effect", "deep_loss", "promotion_1to2"):
            assert r[k] is None, f"{k} 算不出要写 None,不能是 0"
        assert set(r["reasons"]) == {"summary", "settled", "promotion"}

    def test_refuses_what_it_cannot_know(self, packages, monkeypatch):
        from sources._http import DataNotAvailable
        with pytest.raises(DataNotAvailable):
            T.build_daily_tdx("2026-09-05")       # 不是交易日
        monkeypatch.setattr(S, "is_settled", lambda d: False)
        with pytest.raises(DataNotAvailable):
            T.build_daily_tdx("2026-09-07")       # 没收盘
        with pytest.raises(ValueError):
            T.build_daily_tdx(None)


class TestMapper:
    def test_same_field_names_with_origin_marked(self, packages):
        d = M.shortline_daily_tdx_map(T.build_daily_tdx("2026-09-07"), _ctx(symbol="MARKET", market="CN", source="tdx+calc", ep={"id": "cn_shortline_daily_tdx"}))
        assert d.get("status") is None and not d["missing"]
        got = {(e["field"], e.get("record_key")): e["value"] for e in d["evidence"]}
        assert got[("limit_up_count", None)] == 2 and got[("ladder_highest", None)] == 4
        assert got[("promotion_rate", "1进2")] == 0.5 and got[("money_effect_median_ret", None)] == 10.0
        assert all("通达信盘后包" in (e.get("note") or "") for e in d["evidence"]), "每条证据都写明是推算的"
        assert d["extra"]["origin"] == "tdx_package" and "封板时间" in d["extra"]["diff_note"]

    def test_registry_entry(self):
        import json
        import os
        reg = json.load(open(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", "datasources", "registry.json"), encoding="utf-8"))
        ep = next(e for e in reg["endpoints"] if e["id"] == "cn_shortline_daily_tdx")
        assert (ep["module"], ep["function"], ep["mapper"]) == ("shortline_tdx_history", "build_daily_tdx", "shortline_daily_tdx_map")
        assert ep["args"] == {"date": None} and ep["cache_settles_at"] == "15:00+08:00"
