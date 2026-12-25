"""盘中情绪(cn_shortline_live)。全程不联网。

行为沿用 Vibe AStock v2.0.0 的 live_emotion 测试(时段闸门、晋级率按昨日全部涨停算);
另测本仓库的改动:非交易日说明最近一个已收盘日、炸板率另取炸板池、1进2 与复盘同口径、赚钱效应、取不到的部分逐条说明。
"""
from __future__ import annotations

import json
import os
from datetime import datetime

import pytest

from common import TZ_SH
from test_registry_sources import _ctx
from sources import mappers_shortline as M
from sources import shortline as S
from sources import shortline_live as L
from sources._http import DataNotAvailable

REGISTRY = os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", "datasources", "registry.json")


def _at(hm: str, day: str = "2026-10-09") -> datetime:
    return datetime.strptime(f"{day} {hm}", "%Y-%m-%d %H:%M").replace(tzinfo=TZ_SH)


def _zt(code: str, boards: int = 1) -> dict:
    return {"code": code, "name": f"股{code}", "boards": boards, "zt_stat": None}


def _setup(monkeypatch, *, now="10:30", trade=True, zt=None, zb=(), dt=(), prev_zt=None, settled=None):
    zt = [_zt("600001"), _zt("600002", 2), _zt("600003", 3)] if zt is None else zt
    monkeypatch.setattr(S, "now_sh", lambda: _at(now))
    monkeypatch.setattr(S, "is_trade_day", lambda d: trade)
    monkeypatch.setattr(S, "latest_settled_session", lambda: "2026-10-09")
    monkeypatch.setattr(S, "is_settled", lambda d: False)
    monkeypatch.setattr(S, "prev_trade_date", lambda d: "2026-10-08")
    side = {"zb": zb, "dt": dt}

    def pool(kind, d):
        rows = side[kind]
        if rows is None:
            raise RuntimeError("HTTP 502")
        return [_zt(c) for c in rows]
    monkeypatch.setattr(S, "pool", pool)
    pools = {"2026-10-09": zt or None, "2026-10-08": prev_zt}
    monkeypatch.setattr(S, "zt_pool", lambda d: pools.get(d))
    monkeypatch.setattr(S, "settled_pool", lambda d: settled)


def _mctx():
    return _ctx(symbol="MARKET", market="CN", source="eastmoney+calc", ep={"id": "cn_shortline_live"})


class TestPhase:
    @pytest.mark.parametrize("hm,label,ok", [
        ("09:14", "开盘前", False), ("09:15", "集合竞价", False), ("09:29", "集合竞价", False), ("09:30", "上午连续竞价", True),
        ("11:29", "上午连续竞价", True), ("11:30", "午间休市", True), ("12:59", "午间休市", True), ("13:00", "下午连续竞价", True),
        ("14:56", "下午连续竞价", True), ("14:57", "收盘集合竞价", False), ("14:59", "收盘集合竞价", False), ("15:00", "已收盘", True),
    ])
    def test_boundaries(self, hm, label, ok):
        assert L.session_phase(_at(hm)) == (label, ok)

    @pytest.mark.parametrize("hm,word", [("09:20", "09:30"), ("08:00", "09:30"), ("14:58", "15:00")])
    def test_gated_phases_say_when(self, monkeypatch, hm, word):
        _setup(monkeypatch, now=hm)
        with pytest.raises(DataNotAvailable, match=word):
            L.build_live()

    def test_non_trading_day_points_to_review(self, monkeypatch):
        _setup(monkeypatch, trade=False)
        with pytest.raises(DataNotAvailable, match="不是交易日.*2026-10-09"):
            L.build_live()

    def test_pool_missing_is_not_zero(self, monkeypatch):
        _setup(monkeypatch, zt=[])
        with pytest.raises(DataNotAvailable, match="涨停池没取到"):
            L.build_live()


class TestPastSession:
    """休市日的盯盘停在上一个交易日:给了那天的日期,回那一场收盘时的同一组数。"""

    @staticmethod
    def _weekend(monkeypatch, **kw):
        _setup(monkeypatch, **kw)
        monkeypatch.setattr(S, "now_sh", lambda: _at("09:20", "2026-10-10"))
        monkeypatch.setattr(S, "is_trade_day", lambda d: d == "2026-10-09")

    def test_same_readings_as_at_the_close(self, monkeypatch):
        prev, settled = [_zt("600001"), _zt("600002"), _zt("600009")], [{"code": "600001", "ret": 10.0}, {"code": "600009", "ret": -6.0}]
        _setup(monkeypatch, now="15:30", zb=("600010",), dt=("600011",), prev_zt=prev, settled=settled)
        close = L.build_live()
        self._weekend(monkeypatch, zb=("600010",), dt=("600011",), prev_zt=prev, settled=settled)
        r = L.build_live("2026-10-09")
        assert (r["live"], r["names"], r["prev_date"]) == (close["live"], close["names"], "2026-10-08"), "和当天收盘后看到的是同一组数"
        assert (r["date"], r["as_of"], r["phase"], r["past"]) == ("2026-10-09", "15:00:00", "已收盘", True), "周末 09:20 也不按集合竞价挡下"
        assert "此刻" not in L.render_live(r)
        d = M.shortline_live_map(r, _mctx())
        assert {e["period"] for e in d["evidence"]} == {"2026-10-09"}
        assert not any(w in (e.get("note") or "") for e in d["evidence"] for w in ("此刻", "随盘变化")), "收了盘的数不写成还会变"
        assert d["extra"]["computation"]["params"] == {"date": "2026-10-09"}

    def test_without_a_date_a_weekend_still_has_no_reading(self, monkeypatch):
        self._weekend(monkeypatch)
        with pytest.raises(DataNotAvailable, match="不是交易日"):
            L.build_live()

    def test_only_real_past_sessions(self, monkeypatch):
        self._weekend(monkeypatch)
        with pytest.raises(DataNotAvailable, match="2026-10-07 不是交易日"):
            L.build_live("2026-10-07")
        with pytest.raises(ValueError, match="还没到"):
            L.build_live("2026-10-12")
        monkeypatch.setattr(S, "zt_pool", lambda d: None)
        with pytest.raises(DataNotAvailable, match="2026-10-09 的涨停池没取到"):
            L.build_live("2026-10-09")

    def test_today_by_date_is_the_live_reading(self, monkeypatch):
        _setup(monkeypatch, now="09:20")
        with pytest.raises(DataNotAvailable, match="09:30"):
            L.build_live("2026-10-09")


class TestReadings:
    def test_counts_and_rates(self, monkeypatch):
        prev = [_zt("600001"), _zt("600002"), _zt("600003", 2), _zt("600009")]
        settled = [{"code": c, "ret": r} for c, r in (("600001", 10.0), ("600002", 10.0), ("600003", 10.0), ("600009", -6.0), ("600008", -5.0))]
        _setup(monkeypatch, zb=("600010",), dt=("600011", "600012"), prev_zt=prev, settled=settled)
        r = L.build_live()
        v = r["live"]
        assert (r["date"], r["as_of"], r["phase"], r["prev_date"]) == ("2026-10-09", "10:30:00", "上午连续竞价", "2026-10-08")
        assert (v["limit_up"], v["broken"], v["limit_down"], v["highest_board"], v["consec_count"]) == (3, 1, 2, 3, 2)
        assert (v["seal_rate"], v["broken_rate"]) == (0.75, 0.25), "分母 = 涨停 + 炸板未回封"
        assert (v["promotion_all"], v["promotion_all_base"], v["promotion_all_promoted"]) == (0.75, 4, 3), "昨日全部涨停 4 只今天又封住 3 只"
        assert (v["promotion_1to2"], v["promotion_base"], v["promotion_promoted"]) == (0.667, 3, 2), "1进2 只看昨日首板"
        assert (v["money_effect"], v["deep_loss"], v["sample"]) == (10.0, 2, 5), "恰好跌 5% 也算深亏"
        assert r["reasons"] == {}

    def test_lunch_break_and_after_close_still_read(self, monkeypatch):
        for hm, phase in (("12:00", "午间休市"), ("15:30", "已收盘")):
            _setup(monkeypatch, now=hm, prev_zt=[_zt("600001")])
            assert L.build_live()["phase"] == phase

    def test_prev_and_settled_missing_are_reasons_not_zero(self, monkeypatch):
        _setup(monkeypatch, prev_zt=None, settled=None)
        r = L.build_live()
        v = r["live"]
        assert v["promotion_all"] is None and v["promotion_1to2"] is None and v["money_effect"] is None
        assert set(r["reasons"]) == {"promotion", "settled"} and "2026-10-08" in r["reasons"]["promotion"]
        assert "未取到" in L.render_live(r)


    def test_side_pools_missing_keep_limit_up(self, monkeypatch):
        _setup(monkeypatch, zb=None, dt=None, prev_zt=[_zt("600001")], settled=[{"code": "600001", "ret": 1.0}])
        r = L.build_live()
        v = r["live"]
        assert v["limit_up"] == 3 and v["highest_board"] == 3, "炸板 / 跌停池没取到,涨停那几项照出(VA 同)"
        assert v["broken"] is None and v["limit_down"] is None and v["seal_rate"] is None and v["broken_rate"] is None
        assert set(r["reasons"]) == {"zb", "dt"} and "HTTP 502" in r["reasons"]["zb"]
        assert "炸板 —、跌停 —" in L.render_live(r)
        d = M.shortline_live_map(r, _mctx())
        assert d["status"] == "partial" and {m["field"] for m in d["missing"]} >= {"break_board_count", "limit_down_count", "seal_rate"}


class TestNames:
    """家数后面是哪几只:和家数是同一次取到的。"""

    @staticmethod
    def _rows(monkeypatch, zt=(), zb=(), dt=(), prev=()):
        _setup(monkeypatch, zt=[_zt("600001"), *zt], prev_zt=list(prev) or None)
        side = {"zb": zb, "dt": dt}

        def pool(kind, d):
            if side[kind] is None:
                raise RuntimeError("HTTP 502")
            return list(side[kind])
        monkeypatch.setattr(S, "pool", pool)
        return L.build_live()

    @staticmethod
    def _row(code, ret, sector="", **kw):
        return {"code": code, "name": f"股{code}", "ret": ret, "sector": sector, **kw}

    def test_broken_high_boards_first_then_by_change(self, monkeypatch):
        prev = [_zt("600012", 1), _zt("600013", 3), _zt("600099", 5)]
        r = self._rows(monkeypatch, prev=prev, zb=[self._row("600010", -1.234, "电池", broken_times=1), self._row("600011", 7.016, None, broken_times=3),
                                                   self._row("600012", -6.0, "电池", broken_times=2), self._row("600013", 2.0, "钢铁", broken_times=None)])
        n = r["names"]["broken"]
        assert [(x["code"], x["boards"], x["times"], x["ret"]) for x in n["rows"]] == [
            ("600013", 3, None, 2.0), ("600012", 1, 2, -6.0), ("600011", None, 3, 7.02), ("600010", None, 1, -1.23)], "昨天几板的排前面,其余按涨跌幅"
        assert (n["total"], n["prev_limit"], n["sectors"]) == (4, 2, [{"name": "电池", "count": 2}]), "只有一只的行业不写"
        assert n["total"] == r["live"]["broken"]

    def test_limit_down_groups_by_sector(self, monkeypatch):
        dt = [self._row("600020", -10.0, "钢铁", consec_dt=1), self._row("600021", -9.9, "电池", consec_dt=1), self._row("600022", -10.1, "电池", consec_dt=3),
              self._row("600023", -20.0, "银行", consec_dt=1)]
        n = self._rows(monkeypatch, prev=[_zt("600023", 2)], dt=dt)["names"]["limit_down"]
        assert [x["code"] for x in n["rows"]] == ["600023", "600022", "600021", "600020"], "昨天 2 板的在最前;同一个行业挨着,连着跌停天数多的在前"
        assert (n["total"], n["prev_limit"]) == (4, 1)

    def test_consec_uses_today_boards(self, monkeypatch):
        n = self._rows(monkeypatch, zt=[{**_zt("600002", 2), "ret": 10.0, "sector": "电池"}, {**_zt("600003", 4), "ret": 9.98, "sector": "电池"}])["names"]["consec"]
        assert [(x["code"], x["boards"], x["times"]) for x in n["rows"]] == [("600003", 4, None), ("600002", 2, None)], "首板不进连板名单"
        assert (n["total"], n["prev_limit"]) == (2, None)

    def test_missing_pool_is_none_and_long_list_is_cut(self, monkeypatch):
        r = self._rows(monkeypatch, zb=None, dt=[self._row(f"60{i:04d}", -10.0, "电池", consec_dt=1) for i in range(L.NAMES_MAX + 40)])
        n = r["names"]
        assert n["broken"] is None, "炸板池没取到不当 0 只"
        assert len(n["limit_down"]["rows"]) == L.NAMES_MAX and n["limit_down"]["total"] == L.NAMES_MAX + 40 == r["live"]["limit_down"]
        assert n["limit_down"]["sectors"] == [{"name": "电池", "count": L.NAMES_MAX + 40}], "行业按全部只数"
        assert n["limit_down"]["prev_limit"] is None, "昨日涨停池没取到,不写成 0 只"


class TestMapper:
    def test_evidence(self, monkeypatch):
        _setup(monkeypatch, zb=("600010",), prev_zt=[_zt("600001"), _zt("600009")], settled=[{"code": "600001", "ret": 3.0}])
        d = M.shortline_live_map(L.build_live(), _mctx())
        assert d.get("status") is None, "盘中快照不按 partial 处理,新鲜度靠 15 秒缓存上限"
        got = {(e["field"], e.get("record_key")): e["value"] for e in d["evidence"]}
        assert got[("limit_up_count", None)] == 3 and got[("break_board_count", None)] == 1
        assert got[("promotion_rate", "昨日全部涨停")] == 0.5 and got[("promotion_rate", "1进2")] == 0.5
        assert got[("money_effect_median_ret", None)] == 3.0
        assert len({e["id"] for e in d["evidence"]}) == len(d["evidence"])
        assert d["extra"]["phase"] == "上午连续竞价" and d["extra"]["text"].startswith("[盘中情绪 2026-10-09 10:30")

    def test_missing_parts_listed(self, monkeypatch):
        _setup(monkeypatch, prev_zt=None, settled=None)
        d = M.shortline_live_map(L.build_live(), _mctx())
        assert d["status"] == "partial"
        assert {m["field"] for m in d["missing"]} >= {"promotion_rate", "money_effect_median_ret"}


def test_registry_entry():
    reg = json.load(open(REGISTRY, encoding="utf-8"))
    e = next(x for x in reg["endpoints"] if x["id"] == "cn_shortline_live")
    assert e["cache_max_age_sec"] == 15, "盘中数随盘变化:快照最多用 15 秒"
    assert e["symbol_kind"] == "none" and e["computed"] is True and e["args"] == {"date": None}
    assert e["module"] == "shortline_live" and callable(getattr(L, e["function"])) and callable(getattr(M, e["mapper"]))
