import pytest

from sources import review_board_metrics as metrics


def test_weekend_cannot_be_labeled_with_a_trading_session_pool(monkeypatch):
    monkeypatch.setattr(metrics.S, "today_sh", lambda: "2026-11-21")
    monkeypatch.setattr(metrics, "_pool", lambda *_: pytest.fail("周末不应请求股票池"))
    with pytest.raises(metrics.DataNotAvailable):
        metrics.board_metrics("2026-11-14", "2026-11-13", "2026-11-12")


def test_scoped_metrics_use_prior_streaks_and_count_gaps(monkeypatch):
    day, prev, earlier = "2026-11-20", "2026-11-19", "2026-11-18"

    def stock(code, boards=1, board="10cm", **kwargs):
        return {"code": code, "boards": boards, "board": board, **kwargs}

    pools = {
        ("zt", day): [stock("000001", 2), stock("000002"), stock("300001", board="20cm")],
        ("zb", day): [stock("000003", close=10.45, limit_price=11)],
        ("zt", prev): [stock("000001"), stock("000003", 2)],
        ("zb", prev): [stock("000004"), stock("000005")],
        ("zt", earlier): [stock("000004")],
    }
    monkeypatch.setattr(metrics, "_pool", lambda kind, date: pools.get((kind, date)))
    monkeypatch.setattr(metrics, "closing_returns", lambda _day, _codes: ({"000004": -2.0}, set()))
    monkeypatch.setattr(metrics.LP, "suspended_on", lambda _day, _codes: frozenset())
    monkeypatch.setattr(metrics.S, "today_sh", lambda: "2026-11-21")
    monkeypatch.setattr(metrics.S, "settled_pool", lambda _day: [{"code": "000001", "ret": 10.0}])
    result = metrics.board_metrics(day, prev, earlier)
    main = result["values"]["main:all"]
    assert main["up"] == 2 and main["broken"] == 1
    assert main["drawdown"] == -5.0
    # 没取到涨跌幅、也不是停牌的:仍算在名单里,样本数小于总数,这一天不算齐
    assert main["up_premium"] == {"value": 10.0, "sample": 1, "total": 2, "suspended": 0}
    assert main["broken_premium"] == {"value": -2.0, "sample": 1, "total": 2, "suspended": 0}
    assert main["ladder"][1] == {"count": 1, "promotion": 100.0}
    assert result["values"]["all:all"]["up"] == 3
    assert result["values"]["main:first"]["broken"] == 0
    assert result["values"]["main:chain"]["broken"] == 1
    assert result["values"]["main:chain"]["ladder"][1]["promotion"] == 100.0
    assert result["values"]["main:chain"]["broken_premium"]["sample"] == 1
    assert result["complete"] is False


def _stock(code, boards=1, board="10cm", **kwargs):
    return {"code": code, "boards": boards, "board": board, **kwargs}


def test_stock_halted_today_leaves_the_premium_list_so_the_day_can_settle(monkeypatch):
    """2026-12-22:603360 前一天涨停、当天停牌,没有涨跌幅却占着名单里的一格(样本 85 / 总数 86),
    这一天永远判不齐、进不了数据仓,页面上一直留着旧的 -9.14%。"""
    day, prev, earlier = "2026-12-22", "2026-12-21", "2026-12-18"
    pools = {
        ("zt", day): [_stock("000001", 2)],
        ("zb", day): [],
        ("zt", prev): [_stock("000001"), _stock("603360", 2)],
        ("zb", prev): [_stock("000004"), _stock("600005")],
        ("zt", earlier): [_stock("000004")],
    }
    asked = []

    def suspended_on(date, codes):
        asked.append((date, list(codes)))
        return frozenset({"603360"})

    monkeypatch.setattr(metrics, "_pool", lambda kind, date: pools.get((kind, date)))
    # 昨天炸板、今天停牌的由盘后包认出来(有这一行、没有成交)
    monkeypatch.setattr(metrics, "closing_returns", lambda _day, _codes: ({"000004": -3.0}, {"600005"}))
    monkeypatch.setattr(metrics.LP, "suspended_on", suspended_on)
    monkeypatch.setattr(metrics.S, "today_sh", lambda: "2026-12-24")
    monkeypatch.setattr(metrics.S, "settled_pool", lambda _day: [{"code": "000001", "ret": 10.0}])
    result = metrics.board_metrics(day, prev, earlier)
    whole = result["values"]["all:all"]
    assert whole["up_premium"] == {"value": 10.0, "sample": 1, "total": 1, "suspended": 1}
    assert whole["broken_premium"] == {"value": -3.0, "sample": 1, "total": 1, "suspended": 1}
    assert result["values"]["all:chain"]["up_premium"] == {"value": None, "sample": 0, "total": 0, "suspended": 1}
    assert result["complete"] is True
    # 只拿「昨天涨停、今天没有涨跌幅」的去问:有涨跌幅的不问,昨天炸板的也不问(那条规则按昨日涨停池判,会把它们全判成停牌)
    assert asked == [(day, ["603360"])]


def test_halt_check_failure_keeps_the_stock_counted(monkeypatch):
    """停牌没判出来(名单没取到)时不猜:照旧算在名单里,这一天不算齐。"""
    day, prev, earlier = "2026-12-22", "2026-12-21", "2026-12-18"
    pools = {("zt", day): [_stock("000001", 2)], ("zb", day): [], ("zt", prev): [_stock("000001"), _stock("603360", 2)],
             ("zb", prev): [], ("zt", earlier): []}

    def broken(_day, _codes):
        raise RuntimeError("名单没取到")

    monkeypatch.setattr(metrics, "_pool", lambda kind, date: pools.get((kind, date)))
    monkeypatch.setattr(metrics, "closing_returns", lambda _day, _codes: ({}, set()))
    monkeypatch.setattr(metrics.LP, "suspended_on", broken)
    monkeypatch.setattr(metrics.S, "today_sh", lambda: "2026-12-24")
    monkeypatch.setattr(metrics.S, "settled_pool", lambda _day: [{"code": "000001", "ret": 10.0}])
    result = metrics.board_metrics(day, prev, earlier)
    assert result["values"]["all:all"]["up_premium"] == {"value": 10.0, "sample": 1, "total": 2, "suspended": 0}
    assert result["complete"] is False
