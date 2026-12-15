"""今日入选、面板外读数（自选、指数成分、市盈率 / 市净率）、全市场最高板、空间龙头预设。不联网（取数都换成替身）。"""
from __future__ import annotations

from datetime import date
from typing import Any

import pytest

from backtest.tests.test_tactics_support import business_days, make_days, tactic
from backtest.tactics import cli, extras, panel
from backtest.tactics.engine import Config
from backtest.tactics.report import Refused, run_backtest, run_days
from backtest.tactics.sources import indexes as index_src
from backtest.tactics.sources import store
from backtest.tactics.sources import valuation as val_src
from backtest.tactics.today import today_picks

D = business_days(30)
FILLERS: dict[str, dict] = {f"6009{i:02d}": {} for i in range(12)}
TODAY = date.fromisoformat(D[20])


def on_disk(tmp_path, n: int, stocks: dict[str, dict[int, Any]], **kw: Any) -> list[dict]:
    days = make_days(n, {**FILLERS, **stocks}, **kw)
    for day in days:
        panel.write_day(day, tmp_path)
    panel.rederive(root=tmp_path)
    return days


def picks_of(out: dict) -> list[str]:
    return [p["code"] for p in out["picks"]]


def test_today_picks_rank_consecutive_and_basis(tmp_path):
    # 最后一天（D[4]）涨停的：600001、600002、600003；600002 前一天也涨停（连续入选只算首次）
    on_disk(tmp_path, 5, {"600001": {4: "zt"}, "600002": {3: "zt", 4: "zt"}, "600003": {4: "zt"}, "600004": {4: "zb"}},
            amounts={"600001": 3e8, "600002": 5e8, "600003": 2e8})
    t = tactic(rank={"by": "amount", "dir": "desc", "top": 1, "skip_prev_selected": True},
               pool_exclude=[{"ind": "st", "op": "is", "value": True}])
    out = today_picks({"tactic": t}, root=tmp_path, today=TODAY)
    assert out["date"] == D[4] and picks_of(out) == ["600001"]
    assert out["counts"] == {"stocks": 16, "passed": 3, "missing": 0, "consecutive": 1, "rank_cut": 1, "picked": 1}
    assert [c["code"] for c in out["consecutive"]] == ["600002"] and [c["code"] for c in out["rank_cut"]] == ["600003"]
    pick = out["picks"][0]
    assert pick["rank_shown"] == "3 亿元" and "第 1 名" in pick["rank_text"]
    assert pick["basis"] == [
        {"section": "股票池", "kind": "exclude", "condition": "是否 ST：是", "value": "否", "ok": True},
        {"section": "择股", "kind": "require", "condition": "收盘涨停：是", "value": "是", "ok": True},
    ]
    assert out["buy_at"] == "下一个交易日开盘" and "不是买卖建议" in out["statement"]
    # 不去连续入选：600002 排第一
    t2 = tactic(rank={"by": "amount", "dir": "desc", "top": 5, "skip_prev_selected": False})
    assert picks_of(today_picks({"tactic": t2}, root=tmp_path, today=TODAY)) == ["600002", "600001", "600003"]
    # 指定更早的一天
    assert picks_of(today_picks({"tactic": t2, "date": D[3]}, root=tmp_path, today=TODAY)) == ["600002"]
    with pytest.raises(Refused, match="没有"):
        today_picks({"tactic": t2, "date": "2026-03-07"}, root=tmp_path, today=TODAY)     # 周六
    with pytest.raises(Refused, match="未来"):
        today_picks({"tactic": t2, "date": "2099-01-01"}, root=tmp_path, today=TODAY)
    with pytest.raises(Refused, match="校验"):
        today_picks({"tactic": {"name": ""}}, root=tmp_path, today=TODAY)


def test_today_missing_is_listed_with_reason_not_counted(tmp_path):
    on_disk(tmp_path, 4, {"600001": {3: "zt"}, "600002": {3: "zt"}})
    # 封单金额只在涨停池快照日有：本机没有快照 → 两只都是缺数据，不是入选也不是不满足
    t = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True},
                                               {"ind": "seal_fund", "op": ">=", "value": 1}]})
    out = today_picks({"tactic": t}, root=tmp_path, today=TODAY)
    assert out["picks"] == [] and out["counts"]["missing"] == 2
    row = out["missing"][0]
    assert row["code"] == "600001" and row["conditions"][0]["condition"] == "封单金额 ≥ 1 亿元"
    assert "本机" in row["conditions"][0]["reason"]
    assert out["missing_by_condition"] == [{"condition": "封单金额 ≥ 1 亿元", "count": 2}]


def test_today_timing_blocked(tmp_path):
    on_disk(tmp_path, 4, {"600001": {3: "zt"}})
    t = tactic(timing={"mode": "all", "items": [{"ind": "zt_count", "op": ">=", "value": 50}]})
    out = today_picks({"tactic": t}, root=tmp_path, today=TODAY)
    assert out["timing"]["result"] is False and out["picks"] == []
    assert out["timing"]["items"][0] == {"condition": "涨停家数 ≥ 50 家", "value": "1 家", "ok": False, "reason": None}


def test_cli_today_and_empty_panel(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    out = cli.handle({"action": "today", "tactic": tactic()})
    assert out["ok"] is False and out["refused"]["reason"] == "本机还没有战法面板数据"


def test_mkt_top_lb_and_space_leader_preset():
    # 600001 连板 3 天、600002 连板 2 天：第 3 天只有 600001 是全市场最高板
    days = make_days(6, {**FILLERS, "600001": {1: "zt", 2: "zt", 3: "zt"}, "600002": {2: "zt", 3: "zt"}})
    preset = next(p for p in cli.handle({"action": "presets"})["result"]["presets"] if p["id"] == "space_leader")
    assert preset["valid"] and "示例参数，非推荐" in preset["note"] and preset["tactic"]["name"] == "空间龙头"
    report = run_days(preset["tactic"], days, D[1], D[3], config=Config(commission=0, slippage=0))
    assert sorted((s["event_date"], s["code"]) for s in report["samples"]) == [(D[2], "600001"), (D[3], "600001")]
    # 第 1 天只有 1 板：不到 2 板不算


def test_extras_used_walks_tactic_and_mode():
    t = tactic(pool_exclude=[{"ind": "index_member", "op": "not_in", "value": ["hs300", "zz500"]}],
               rank={"by": "pe_ttm", "dir": "asc", "top": 5, "skip_prev_selected": True})
    inds, wanted = extras.used({"mode": {"strategies": [{"tactic": t}]}})
    assert {"index_member", "pe_ttm", "zt"} <= inds and wanted == {"hs300", "zz500"}


def test_watchlist_and_index_in_pool(tmp_path):
    on_disk(tmp_path, 4, {"600001": {3: "zt"}, "600002": {3: "zt"}, "000003": {3: "zt"}})
    t = tactic(pool_exclude=[{"ind": "in_watchlist", "op": "is", "value": False}])
    req = {"tactic": t, "context": {"watchlist": ["600002", "000003", "00700", "bad"]}}
    with extras.use(extras.load(req, root=tmp_path)):
        out = today_picks(req, root=tmp_path, today=TODAY)
    assert picks_of(out) == ["000003", "600002"]
    assert out["picks"][0]["basis"][0] == {"section": "股票池", "kind": "exclude", "condition": "在我的自选里：否", "value": "是", "ok": True}
    # 没带自选名单：缺数据，写明原因
    with extras.use(extras.load({"tactic": t}, root=tmp_path)):
        out = today_picks({"tactic": t}, root=tmp_path, today=TODAY)
    assert out["picks"] == [] and out["counts"]["missing"] == 3
    assert out["missing"][0]["conditions"][0]["reason"] == "没有拿到自选名单"
    assert any("没有拿到自选名单" in n for n in out["notes"])

    calls: list[str] = []

    def fake_members(index_id: str, **_kw: Any) -> dict:
        calls.append(index_id)
        codes = frozenset({"600001"}) if index_id == "hs300" else None
        return {"id": index_id, "label": index_src.BY_ID[index_id]["label"], "codes": codes, "as_of": "2026-03-02",
                "fetched_at": "2026-03-02T10:00:00", "stale": False, "error": None if codes else "TimeoutError: 超时"}

    t = tactic(pool_exclude=[{"ind": "index_member", "op": "not_in", "value": ["hs300"]}])
    with extras.use(extras.load({"tactic": t}, root=tmp_path, index_members=fake_members)):
        out = today_picks({"tactic": t}, root=tmp_path, today=TODAY)
    assert calls == ["hs300"] and picks_of(out) == ["600001"]
    assert out["picks"][0]["basis"][0]["value"] == "沪深300"
    assert any("沪深300（2026-03-02，1 只）" in n and "前视" not in n for n in out["notes"])
    t = tactic(pool_exclude=[{"ind": "index_member", "op": "not_in", "value": ["zz500"]}])
    with extras.use(extras.load({"tactic": t}, root=tmp_path, index_members=fake_members)):
        out = today_picks({"tactic": t}, root=tmp_path, today=TODAY)
    assert out["picks"] == [] and out["missing"][0]["conditions"][0]["reason"] == "中证500成分没取到"
    # 回测的说明写明前视
    t = tactic(pool_exclude=[{"ind": "in_watchlist", "op": "is", "value": False}])
    req = {"tactic": t, "range": {"start": D[0], "end": D[3]}, "context": {"watchlist": ["600002"]}}
    with extras.use(extras.load(req, root=tmp_path)):
        rep = run_backtest(req, root=tmp_path, today=TODAY)
    assert any("自选名单（1 只）" in n and "前视" in n for n in rep["header"]["notes"])


def test_index_members_cache_and_fallback(tmp_path):
    today = date(2026, 12, 4)
    got = index_src.members("hs300", root=tmp_path, today=today, fetch=lambda c, p: ([f"6{i:05d}" for i in range(20)], "2026-11-28"))
    assert len(got["codes"]) == 20 and got["as_of"] == "2026-11-28" and not got["stale"]
    boom = lambda c, p: (_ for _ in ()).throw(TimeoutError("超时"))  # noqa: E731
    # 同一天不再取
    assert index_src.members("hs300", root=tmp_path, today=today, fetch=boom)["codes"] == got["codes"]
    # 第二天取不到：用存下的那份，标 stale
    later = index_src.members("hs300", root=tmp_path, today=date(2026, 12, 7), fetch=boom)
    assert later["stale"] and later["codes"] == got["codes"] and "超时" in later["error"]
    none = index_src.members("zz500", root=tmp_path, today=today, fetch=boom)
    assert none["codes"] is None and none["error"]


def test_valuation_fetch_and_backward_ratio(tmp_path):
    def quotes(queries: list[str]) -> dict:
        out = {}
        for q in queries:
            code = q[2:]
            out[q] = {"price": 11.0, "pe_ttm": -20.0 if code == "600002" else 22.0, "pb": 0.0 if code == "600003" else 2.2,
                      "quote_time": "20261204150003"}
        return out
    info = val_src.fetch([("600001", "sh"), ("600002", "sh"), ("600003", "sh")], root=tmp_path, quotes=quotes, pause=0)
    assert info == {"date": "2026-12-04", "count": 3, "failed": 0}
    v = val_src.Valuation(tmp_path)
    assert v.ref_day == "2026-12-04"
    # 当天：按价格比（等于原值）
    assert v.value("pe_ttm", "600001", "2026-12-04", {"c": 11.0}) == pytest.approx(22.0)
    assert v.value("pb", "600003", "2026-12-04", {"c": 11.0}) is None
    assert "没有市净率" in v.missing_reason("pb", "600003", "2026-12-04")
    # 首份快照以前为缺值；之后股本缺记录时按价格比估算
    assert v.value("pe_ttm", "600001", "2026-12-01", {"c": 5.5}) is None
    assert v.value("pe_ttm", "600001", "2026-12-07", {"c": 5.5}) == pytest.approx(11.0)
    assert v.value("pe_ttm", "600002", "2026-12-07", {"c": 5.5}) == pytest.approx(-10.0)
    # 有股本：送转后每股摊薄跟着换算（快照日股本 ts_snap 由文件给）
    data = store.read_day("valuation", "2026-12-04", tmp_path)
    data["items"]["600001"][3] = 2000.0
    store.write_json(store.day_file("valuation", "2026-12-04", tmp_path), data)
    v = val_src.Valuation(tmp_path)
    assert v.value("pe_ttm", "600001", "2026-12-07", {"c": 11.0, "ts": 1000.0}) == pytest.approx(11.0)
    # ensure：快照不早于面板最后一天就不取
    assert val_src.ensure([], "2026-12-04", root=tmp_path, fetcher=lambda *a, **k: 1 / 0)["fetched"] is False
    later = val_src.ensure([], "2026-12-07", root=tmp_path, fetcher=lambda *a, **k: 1 / 0)
    assert later["date"] == "2026-12-04" and "ZeroDivisionError" in later["error"]
    with pytest.raises(RuntimeError, match="只取到"):
        val_src.fetch([("600001", "sh")], root=tmp_path, quotes=lambda q: {}, pause=0)


def test_pe_condition_today_uses_snapshot(tmp_path):
    days = on_disk(tmp_path, 4, {"600001": {3: "zt"}, "600002": {3: "zt"}})
    last = days[-1]["date"]
    store.write_json(store.day_file("valuation", last, tmp_path), {"date": last, "items": {
        "600001": [15.0, 1.5, 11.0, None], "600002": [-8.0, 3.0, 11.0, None]}})
    t = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True},
                                               {"ind": "pe_ttm", "op": "between", "value": [0, 30]}]},
               rank={"by": "pb", "dir": "asc", "top": 5, "skip_prev_selected": True})
    called: list[Any] = []
    req = {"tactic": t}
    with extras.use(extras.load(req, root=tmp_path, ensure_valuation=lambda *a, **k: called.append(a) or {"fetched": False, "date": last, "error": None})):
        out = today_picks(req, root=tmp_path, today=TODAY)
    assert called and picks_of(out) == ["600001"]
    assert out["picks"][0]["basis"][1]["value"] == "15 倍" and out["picks"][0]["rank_shown"] == "1.5 倍"
    # 600002 亏损：市盈率为负，不满足（不是缺数据）
    assert out["counts"]["missing"] == 0
