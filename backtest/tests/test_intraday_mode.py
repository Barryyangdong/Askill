"""分时引擎按真实调用顺序测试。夹具只提供行情，未使用归档订单或真实台账。"""

from datetime import date, datetime, timedelta
from types import SimpleNamespace

import numpy as np
import pytest

from backtest.tests.test_tactics_support import make_days
from backtest.tactics import columnar
from backtest.tactics.intraday_mode import settings
from backtest.tactics.intraday_strategy import MarketDay, trial_winners, initial
from backtest.tactics.intraday_market import Market
from backtest.tactics.intraday_account import Account, lots

CODES = ["600001", "600002", "600003", "600004"]


def tape(price=10, volume=100000):
    ts = [930, 931, 932, 945, 946, 950, 951, 1030, 1031, 1045, 1046]
    return dict(
        t=ts,
        auc=[price, 120000],
        v=[volume] * len(ts),
        a=[price * volume] * len(ts),
        **{k: [price] * len(ts) for k in "ohlc"},
    )


def sample(n=70):
    days = [(date(2026, 1, 1) + timedelta(days=i)).isoformat() for i in range(n)]
    shape = (n, len(CODES))
    fields = "c pc h l amt o zt zb touch lb lhb st halt board ld mfs".split()
    a = {k: np.zeros(shape, dtype=float) for k in fields}
    for k in ("o", "c", "pc", "l", "h"):
        a[k][:] = 10
    a["amt"][:] = 15e8
    a["ld"][:] = 100
    s = SimpleNamespace(
        days=days,
        day_at={d: i for i, d in enumerate(days)},
        codes=CODES,
        code_at={c: j for j, c in enumerate(CODES)},
        a=a,
        present=np.full(shape, True),
        value_at={"board": {}},
        side=[dict(xdiv={}, market=dict(up_ratio=55, zt_premium=2)) for d in days],
    )
    s.minute = lambda d: {k: tape() for k in CODES}
    s.getters = {key: lambda i, j, k=key: a[k][i, j] for key in a}
    for key, value in dict(name="行情样本", board="main", up=11, dn=9, xr=1).items():
        s.getters[key] = lambda i, j, v=value: v
    return s


def lhb_store(first=True, missing=()):
    days = make_days(70, {code: {} for code in CODES[:2]})
    col = days[0]["cols"].index("lhb")
    for i, day in enumerate(days):
        # 第 68 日决策只可使用索引 63 至 67。当天及次日也上榜，检验无前视。
        day["rows"][0][col] = first if i == 0 else i in (62, 63, 67, 68, 69)
        day["rows"][1][col] = i == 66
        if i in missing:
            for row in day["rows"]:
                row[col] = None
    days[65]["rows"].pop()  # 缺一只证券，与在场证券的龙虎榜未归档区分。
    return columnar.Store.from_days(days)


@pytest.mark.parametrize(
    "first, missing, counts, warning",
    [
        (False, (), [2, 1], False),  # 正常布尔列
        (True, (62,), [2, 1], False),  # 字典中 True 编号为 0，缺失在窗口外
        (False, (68, 69), [2, 1], False),  # 当日及以后未归档
        (None, (63,), [1, 1], True),
        (True, (67,), [1, 1], True),
        (False, (66,), [2, 0], True),
        (None, range(70), [0, 0], True),
    ],
)
def test_lhb_columnar_history(tmp_path, monkeypatch, first, missing, counts, warning):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    store = lhb_store(first, missing)
    assert store.kinds["lhb"] == ("j" if missing else "b")
    market = Market(store)
    expected = [-1 if i in missing else int(i in (63, 67)) for i in range(63, 68)]
    assert market.a["lhb"][63:68, 0].tolist() == expected
    features = MarketDay(market, market.days[68]).features
    assert features["lhb"].tolist() == counts
    assert any("龙虎榜" in text for text in market.warnings) is warning


def test_attach_keeps_decoded_lhb_history(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    store = lhb_store(missing=(64,))
    day = store.days[68]
    market = Market(store)
    quotes = {k: dict(o=10, pc=10, st=False, halt=False) for k in store.codes}
    market.attach(SimpleNamespace(day=day, quotes=quotes))
    assert market.days == store.days[3:69]
    assert market.a["lhb"][-6:-1, 0].tolist() == [1, -1, 0, 0, 1]
    assert MarketDay(market, day, 925).features["lhb"].tolist() == [2, 1]
    assert any("龙虎榜" in text for text in market.warnings)
    assert "lhb" not in store.a and store.getters["lhb"](64, 0) is None


@pytest.fixture
def market(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    return Market(sample())


def order(k, kind="底仓·强股", pct=0.08, t=925):
    return dict(code=k, rule=kind, at=t, group="试仓", budget=pct, can_extend=pct >= 0.3)


@pytest.mark.parametrize(
    "invalid",
    [
        {"slots": True},
        {"slots": 6},
        {"scales": [0, 0, 0, 0]},
        {"scales": [1, 1, 0.2, 1]},
        {"capital": float("nan")},
        {"review": 944},
        {"target": 60, "addCap": 50},
        {"add": 1},
        {"addTypes": [1, True, False]},
        {"addTypes": [False, False, False]},
        {"slippageBps": 11},
    ],
)
def test_bad_settings(invalid):
    with pytest.raises(ValueError):
        settings(invalid)


def test_three_slots_and_t_plus_one(market):
    x = MarketDay(market, market.days[65])
    x.prefetch(CODES)
    a = Account(settings({}))
    a.process(x, [order(k, pct=0.45) for k in CODES])
    assert len(a.positions) == 3 and a.cash >= 0 and a.curve[-1]["position_pct"] < 95
    assert a.skips[-1]["why"] == "持仓名额已满"
    k = CODES[0]
    assert not a.fill(k, 950, "同日卖出", qty=a.positions[k]["shares"])
    assert lots("688001", 199) == 0 and lots("688001", 221) == 221
    assert lots("600001", 199) == 100


@pytest.mark.parametrize("promote", [True, False])
def test_competing_promotions_then_reduce(market, promote):
    x = MarketDay(market, market.days[65])
    x.prefetch(CODES)
    a = Account(settings({"addTypes": [promote, True, True], "slippageBps": 20}))
    a.process(x, [order(k) for k in CODES[:2]])
    assert a.trades[0]["price"] == 10.02
    y = MarketDay(market, market.days[66])
    y.prefetch(CODES)
    for i, k in enumerate(CODES[:2]):
        y.grades[k] = dict(lb=3 + i, r5=30, r20=51, n5=2, r=2, ar=1, g=1, gap=3, ap=1, ag=1)
        y.daily(k)["o"] = 10.3
        y.bars[k] = tape(10.3)
    a.process(y, [])
    added = [t for t in a.trades if t["why"] == "确认增持"]
    if not promote:
        assert not added and any(x["reason"] == "已关闭晋级" for x in a.decisions)
        return
    assert len(added) == 1 and added[0]["code"] == CODES[0]
    assert added[0]["addKind"] == "晋级"
    assert any(x["reason"] == "今日增持名额已用" for x in a.decisions)
    assert added[0]["at"] == 930 and added[0]["decision"] == 925
    h = a.positions[CODES[0]]["shares"]
    z = MarketDay(market, market.days[67])
    a.process(z, [])
    assert 0 < a.positions[CODES[0]]["shares"] < h and a.trades[-1]["at"] == 951
    summary = a.report([])["summary"]
    assert summary["contribution"]["试仓"] == pytest.approx(summary["ret"], abs=0.00051)
    assert sum(summary["contribution"].values()) == summary["contribution"]["试仓"]


def test_wait_and_liquidity(market):
    k = CODES[0]
    for cutoff, expected in [(945, 0), (946, 100)]:
        x = MarketDay(market, market.days[65], cutoff)
        x.bars[k] = tape(10, 15)
        a = Account(settings({}))
        a.process(x, [order(k, t=945)])
        assert sum(t["qty"] for t in a.trades) == expected
        if not expected:
            assert a.skips[0]["why"] == "等待下一分钟"
    x.bars[k] = tape(11)
    a = Account(settings({}))
    a.process(x, [order(k, t=945)])
    assert not a.trades and "涨跌停" in a.skips[0]["why"]


def test_replay_no_close_leak_or_missing_minutes(market):
    k = CODES[0]
    d = market.days[-1]
    market.store.minute = lambda d: None
    assert not market.minutes(d, {k})[k]
    market.store.a["c"][-1, :] = 99
    market.store.a["c"][-2, :] = 12
    market.attach(SimpleNamespace(day=d, quotes={k: dict(o=10, pc=10, st=False, halt=False)}))
    assert market.days[-2] < d and market.days.count(d) == 1 and market.a["c"][-2, 0] == 12
    assert market.a["c"][-1, 0] == 0 and market.store.a["c"][-1, 0] == 99


def test_intraday_selection_recomputes_from_quotes(market):
    # 一只昨日连板股，行业成交额第一，竞价高开 4%，达到竞价接力条件。
    i = 65
    k = CODES[0]
    market.a["o"][i, 0] = 10.4
    market.a["amt"][i - 1, 0] = 20e8
    market.a["zt"][i - 2 : i, 0] = 1
    market.a["touch"][i - 2 : i, 0] = 1
    market.a["lb"][i - 1, 0] = 3
    market.store.minute = lambda d: {k: tape(10.4, 100000)}
    # 成交价 × 竞价手数 ÷ 100 万，为亿元。
    b = tape(10.4)
    b["auc"] = [10.4, 300000]
    market.store.minute = lambda d: {k: b}
    x = MarketDay(market, market.days[i], 925)
    signals, _ = x.select(set(), [1] * 4, 0.55)
    assert [(q["code"], q["rule"], q["at"]) for q in signals] == [(k, "竞价接力", 925)]
    assert x.select(set(), [1, 1, 1, 0], 0.55)[0] == []
    b["c"][-1] = 100
    assert x.select(set(), [1] * 4, 0.55)[0] == signals
    b["auc"][1] = 1
    assert x.select(set(), [1] * 4, 0.55)[0] == []


def test_market_context_bounds(market):
    with pytest.raises(ValueError, match="65"):
        MarketDay(market, market.days[64])
    day = MarketDay(market, market.days[65])
    day.bars["600001"] = tape()
    assert day.point("600001", 945)["g"] == 0
    day.bars["600001"]["c"][-1] = 100
    assert day.point("600001", 945)["g"] == 0


def test_live_auction_to_trade_uses_only_previous_history(market, monkeypatch):
    from backtest.tactics import intraday_mode as engine, intraday_prepare

    s = market.store
    k = CODES[0]
    today = s.days[-1]
    s.a["amt"][-2, 0] = 20e8
    s.a["zt"][-3:-1, 0] = s.a["touch"][-3:-1, 0] = 1
    s.a["lb"][-2, 0] = 3
    s.a["c"][-1, :] = 99  # 已有的收盘面板不能带入盘中
    monkeypatch.setattr(engine.panel, "ready_days", lambda: s.days)
    monkeypatch.setattr(engine.columnar, "ready", lambda *a, **kw: s)
    monkeypatch.setattr(intraday_prepare, "prepare_context", lambda *a, **kw: None)
    bars = {code: tape(10.4 if code == k else 10) for code in CODES}
    bars[k]["auc"] = [10.4, 300000]
    quotes = {code: dict(market.quote(today, code), o=b["auc"][0], c=b["auc"][0]) for code, b in bars.items()}
    status = dict(minutes=4, missing_minutes=0, warnings=[], source="合成行情", as_of=today)
    live = SimpleNamespace(day=today, quotes=quotes, minutes=lambda codes: bars, status=lambda: status, cutoff=925)

    def feed(day, codes, **kw):
        assert day == today and set(codes) == set(CODES)
        assert kw["previous_day"] == s.days[-2] and kw["previous_close"][k] == 10
        return live

    def run(clock):
        return engine.compute(dict(action="live", start=today), feed=feed,
                              now=datetime.fromisoformat(today + "T" + clock + "+08:00"))

    early = run("09:26")
    assert early["signals"][0]["code"] == k and not early["trades"]
    assert early["skips"][0]["why"] == "等待下一分钟"
    live.cutoff = 930
    later = run("09:31")
    assert early["signals"] == later["signals"] and later["trades"][0]["at"] == 930
    assert later["summary"]["final"] < 200000  # 未用收盘面板中的 99 估值
    status["missing_minutes"] = 1
    with pytest.raises(engine.FeedUnavailable, match="缺失超过"):
        run("09:31")


def test_trial_and_rival_rank():
    l = [
        dict(leg="强股", code="600001", ind=False, themed=False),
        dict(leg="强股", code="600002", ind=False, themed=True),
        dict(leg="弹性", code="600002", ind=True),
        dict(leg="弹性", code="600003", ind=False, themed=False),
    ]
    assert [x["code"] for x in trial_winners(l)] == ["600002", "600003"]
    base = dict(
        rule="竞价接力",
        amt=5,
        g=4,
        breadth=50,
        premium=1,
        auction=3,
        prev=20,
        nzt=3,
        at=925,
        linked=0,
        industry_count=0,
        industry_n=10,
        sector_alpha=0,
        lhb=0,
    )
    assert initial([dict(base, code="600002"), dict(base, code="600001")])[0]["code"] == "600001"
