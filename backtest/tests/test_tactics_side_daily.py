"""每天收盘后那一趟旁路回补：股本只重取新股和除权除息的股票、每 7 天一轮全量兜底；当天还没发布的龙虎榜不落空文件；
回补完面板把变了的日子重算。不联网：通达信和东财都换成替身。"""
from __future__ import annotations

from datetime import date, datetime
from functools import partial
from typing import Any

import pytest

from backtest.tactics import columnar, panel
from backtest.tactics.sources import backfill, capital, lhb, store, themes
from backtest.tests.test_tactics_support import lhb_get as lhb_board


class Frame:
    def __init__(self, records: list[dict]):
        self.records = records

    def __len__(self) -> int:
        return len(self.records)

    def to_dict(self, _orient: str) -> list[dict]:
        return self.records


class Client:
    """记下取过哪些代码；div 里写了的代码返回一条除权除息记录。"""

    def __init__(self, div: dict[str, tuple[int, int, int, float]] | None = None, fail: set[str] | None = None):
        self.asked: list[str] = []
        self.div = div or {}
        self.fail = fail or set()

    def xdxr(self, symbol: str) -> Frame:
        self.asked.append(symbol)
        if symbol in self.fail:
            raise OSError("连不上")
        rows = [{"year": 2020, "month": 1, "day": 2, "category": 5, "panhouliutong": 1000.0, "houzongguben": 2000.0,
                 "panqianliutong": 900.0, "qianzongguben": 2000.0}]
        if symbol in self.div:
            y, m, d, cash = self.div[symbol]
            rows.append({"year": y, "month": m, "day": d, "category": 1, "fenhong": cash, "songzhuangu": 0, "peigu": 0, "peigujia": 0})
        return Frame(rows)


CODES = ["600001", "600002", "600003", "600004"]


def seed(tmp_path: Any, *, at: str = "2026-12-01", full_at: str | None = "2026-12-01", codes: list[str] = CODES) -> None:
    data: dict[str, Any] = {"codes": {c: {"cap": [["2020-01-02", 1000.0, 2000.0]], "div": [], "before": None, "at": at} for c in codes},
                            "fetched_at": f"{at}T16:00:00"}
    if full_at:
        data["full_at"] = full_at
    store.write_json(capital.path(tmp_path), data)


def test_daily_plan_picks_only_new_and_ex_right_codes():
    data = {"codes": {c: {"at": "2026-12-01"} for c in CODES[:3]}, "full_at": "2026-12-01"}
    plan = capital.daily_plan(CODES, data, {"600002": "2026-12-03", "600003": "2026-12-01"}, "2026-12-03")
    # 600004 是新股；600002 上次取数早于除权日；600003 除权日当天已经取过，不重取；600001 没事
    assert plan["todo"] == ["600004", "600002"] and (plan["new"], plan["ex"], plan["full"]) == (1, 1, 0)
    assert plan["full_due"] is False


def test_daily_plan_full_round_after_seven_days_and_resumes():
    data = {"codes": {c: {"at": "2026-12-01"} for c in CODES}, "full_at": "2026-12-01"}
    assert capital.daily_plan(CODES, data, {}, "2026-12-07")["todo"] == []          # 第 6 天还不到
    plan = capital.daily_plan(CODES, data, {}, "2026-12-08")
    assert plan["full_due"] and plan["todo"] == CODES and plan["full_started"] == "2026-12-08"
    # 这一轮跑到一半断了：第二天接着来，只取这一轮开始以来还没取过的
    data["full_started"] = "2026-12-08"
    data["codes"]["600001"]["at"] = "2026-12-08"
    data["codes"]["600002"]["at"] = "2026-12-08"
    again = capital.daily_plan(CODES, data, {}, "2026-12-09")
    assert again["todo"] == ["600003", "600004"] and again["full_started"] == "2026-12-08"
    # 这一趟不许做全量：只剩新股和除权的
    assert capital.daily_plan(CODES, data, {}, "2026-12-09", allow_full=False)["todo"] == []


def test_daily_plan_reads_legacy_file_without_per_code_dates():
    data = {"codes": {c: {} for c in CODES}, "fetched_at": "2026-12-04T02:09:34"}
    assert capital.daily_plan(CODES, data, {"600001": "2026-12-04"}, "2026-12-04")["todo"] == []
    assert capital.daily_plan(CODES, data, {"600001": "2026-12-07"}, "2026-12-07")["todo"] == ["600001"]
    assert capital.daily_plan(CODES, data, {}, "2026-12-11")["todo"] == CODES        # 满 7 天：全量


def test_capital_daily_backfill_fetches_few_and_marks_dates(tmp_path):
    seed(tmp_path)
    client = Client(div={"600002": (2026, 12, 3, 5.0)})
    out = capital.backfill(CODES + ["600005"], root=tmp_path, pause=0, client=client, ex_days={"600002": "2026-12-03"}, today="2026-12-03")
    assert client.asked == ["600005", "600002"]                                      # 全市场只取了两只
    assert (out["fetched"], out["new"], out["ex"], out["full"]) == (2, 1, 1, 0)
    assert out["changed_ex"] == {"600002": "2026-12-03"}                             # 这一天的分红明细是这次才取到的
    data = store.read_json(capital.path(tmp_path))
    assert data["codes"]["600002"]["at"] == "2026-12-03" and data["codes"]["600001"]["at"] == "2026-12-01"
    assert data["codes"]["600002"]["div"] == [["2026-12-03", 5.0, 0.0, 0.0, 0.0]] and data["full_at"] == "2026-12-01"
    # 同一天再跑：除权日当天已经取过，一只都不取，也不用连服务器
    quiet = Client()
    again = capital.backfill(CODES + ["600005"], root=tmp_path, pause=0, client=quiet, ex_days={"600002": "2026-12-03"}, today="2026-12-03")
    assert quiet.asked == [] and again["fetched"] == 0 and again["changed_ex"] == {}


def test_capital_weekly_full_round_marks_done_only_when_complete(tmp_path, monkeypatch):
    monkeypatch.setattr(capital.tdx, "connect", lambda **_: Client())
    seed(tmp_path)
    flaky = Client(fail={"600003"})
    out = capital.backfill(CODES, root=tmp_path, pause=0, client=flaky, ex_days={}, today="2026-12-08")
    assert out["failed"] == 1 and out["full"] == 4
    data = store.read_json(capital.path(tmp_path))
    assert data["full_at"] == "2026-12-01" and data["full_started"] == "2026-12-08"   # 没取齐：这一轮不算完
    ok = Client()
    done = capital.backfill(CODES, root=tmp_path, pause=0, client=ok, ex_days={}, today="2026-12-09")
    assert ok.asked == ["600003"] and done["full_at"] == "2026-12-09"                # 接着取剩下的，取齐才记
    assert "full_started" not in store.read_json(capital.path(tmp_path))
    # light：到了该全量的日子也不做
    seed(tmp_path)
    light = Client()
    capital.backfill(CODES, root=tmp_path, pause=0, client=light, ex_days={}, today="2026-12-20", allow_full=False)
    assert light.asked == []


def test_capital_refresh_still_fetches_everything(tmp_path):
    seed(tmp_path)
    client = Client()
    out = capital.backfill(CODES, root=tmp_path, pause=0, client=client, refresh=True, today="2026-12-02")
    assert client.asked == CODES and out["fetched"] == 4
    assert store.read_json(capital.path(tmp_path))["full_at"] == "2026-12-02"


def lhb_get(published: set[str], codes: tuple[str, ...] = ("600001", "000001"), asked: list | None = None):
    return lhb_board({day: {code: {"seats": [("0", "机构专用", 100, 40)]} for code in codes} for day in published}, asked)


LATE = lambda: datetime(2026, 12, 15, 20, 0, tzinfo=lhb.TZ_SH)   # noqa: E731 - 出全以后


def test_lhb_does_not_store_empty_board_for_recent_days(tmp_path):
    days = ["2026-11-30", "2026-12-02", "2026-12-03"]
    out = lhb.backfill(days, root=tmp_path, pause=0, get=lhb_get({"2026-12-02"}), sleep=lambda _s: None, today="2026-12-03", now=LATE)
    # 12-03 是今天、查到空榜：当成还没发布，不落盘；11-30 是老日子，空榜照落（查过，没有）
    assert out["pending"] == ["2026-12-03"] and out["fetched"] == 2
    assert store.list_days("lhb", tmp_path) == ["2026-11-30", "2026-12-02"]
    assert lhb.load("2026-11-30", tmp_path) == {} and lhb.load("2026-12-03", tmp_path) is None
    later = lhb.backfill(days, root=tmp_path, pause=0, get=lhb_get({"2026-12-02", "2026-12-03"}), sleep=lambda _s: None, today="2026-12-03", now=LATE)
    assert later["pending"] == [] and store.list_days("lhb", tmp_path)[-1] == "2026-12-03"


def test_lhb_half_board_is_pending_and_an_old_half_board_is_refetched(tmp_path):
    """🔴 深交所先出、上交所晚一个多小时：只有深市的半张榜不落盘、写明哪边没公布；以前落下的半张榜不因为文件在就跳过。"""
    day = "2026-12-15"
    out = lhb.backfill([day], root=tmp_path, pause=0, get=lhb_get({day}, codes=("000001", "920001")), sleep=lambda _s: None, today=day, now=LATE)
    assert out["pending"] == [day] and out["pending_reasons"] == {day: "上交所龙虎榜还没公布"} and out["fetched"] == 0
    assert store.list_days("lhb", tmp_path) == []
    # 旧版本落下的半张榜（只有沪市）：下次回补照样重取；还是半张就撤掉，用到龙虎榜的条件这天按缺数据算
    store.write_json(store.day_file("lhb", day, tmp_path), {"date": day, "stocks": {"600001": {"reasons": [], "seats": [], "hot": [], "net": 0.0}}})
    assert not lhb.final(day, tmp_path)
    asked: list[str] = []
    out = lhb.backfill([day], root=tmp_path, pause=0, get=lhb_get({day}, codes=("600001",), asked=asked), sleep=lambda _s: None, today=day, now=LATE)
    assert asked == [day] and out["pending_reasons"] == {day: "深交所龙虎榜还没公布"} and store.list_days("lhb", tmp_path) == []
    out = lhb.backfill([day], root=tmp_path, pause=0, get=lhb_get({day}), sleep=lambda _s: None, today=day, now=LATE)
    assert out["pending"] == [] and out["fetched"] == 1 and lhb.final(day, tmp_path)
    assert set(lhb.load(day, tmp_path)) == {"600001", "000001"}


def test_lhb_taken_before_settle_is_rechecked_without_touching_an_unchanged_file(tmp_path):
    """当天 18:30 前取的（2026-12-14 17:31 那份上交所还差两只）：照样落盘给当晚用，下次回补再核对；
    没变不重写 —— 文件时间一变，面板和模式账本会当成龙虎榜晚到、从那天起重算。"""
    day = "2026-12-14"
    early = lambda: datetime(2026, 12, 14, 17, 31, tzinfo=lhb.TZ_SH)   # noqa: E731
    out = lhb.backfill([day], root=tmp_path, pause=0, get=lhb_get({day}), sleep=lambda _s: None, today=day, now=early)
    assert out["fetched"] == 1 and out["provisional"] == [day] and not lhb.final(day, tmp_path)
    path = store.day_file("lhb", day, tmp_path)
    stamp = path.stat().st_mtime_ns
    out = lhb.backfill([day], root=tmp_path, pause=0, get=lhb_get({day}), sleep=lambda _s: None, today="2026-12-15", now=LATE)
    assert out["fetched"] == 0 and out["provisional"] == [] and path.stat().st_mtime_ns == stamp and lhb.final(day, tmp_path)
    asked: list[str] = []
    lhb.backfill([day], root=tmp_path, pause=0, get=lhb_get({day}, asked=asked), sleep=lambda _s: None, today="2026-12-15", now=LATE)
    assert asked == [], "核对过的不再取"
    # 晚到的上交所那两只：核对时变了就重写
    other = "2026-12-11"
    lhb.backfill([other], root=tmp_path, pause=0, get=lhb_get({other}), sleep=lambda _s: None, today=other,
                 now=lambda: datetime(2026, 12, 11, 17, 31, tzinfo=lhb.TZ_SH))
    out = lhb.backfill([other], root=tmp_path, pause=0, get=lhb_get({other}, codes=("600001", "603359", "000001")), sleep=lambda _s: None, today="2026-12-15", now=LATE)
    assert out["fetched"] == 1 and set(lhb.load(other, tmp_path)) == {"600001", "603359", "000001"} and lhb.final(other, tmp_path)


def raw_rows(prev_close: dict[str, float]) -> list[dict]:
    rows = [{"market": "sh", "code": "000001", "name": "上证指数", "prev_close": 3000.0, "open": 3000.0, "high": 3010.0,
             "low": 2990.0, "close": 3005.0, "volume": 1, "amount": 1e11}]
    for i in range(3000):
        code = f"60{i:04d}" if i < 2000 else f"688{i - 2000:03d}"
        pc = prev_close.get(code, 10.0)
        rows.append({"market": "sh", "code": code, "name": f"股{i}", "prev_close": pc, "open": pc, "high": pc, "low": pc,
                     "close": 10.0 if code not in prev_close else pc, "volume": 100, "amount": 1000.0})
    return rows


def test_ex_right_days_and_daily_rederive_after_late_dividend(tmp_path, monkeypatch):
    days = ["2026-03-02", "2026-03-03", "2026-03-04"]
    # 600007 在 03-04 除权：前收 9.5，不等于前一天的收盘 10
    panel.build(days[0], days[-1], root=tmp_path, today=date(2026, 3, 10), sleep=lambda _s: None,
                fetcher=lambda day: raw_rows({"600007": 9.5} if day == days[2] else {}))
    assert backfill.ex_right_days(tmp_path) == {"600007": "2026-03-04"}
    assert panel.read_day(days[2], tmp_path)["xdiv"] == {}                           # 派生时股本表里还没有这条明细

    codes = backfill.all_codes(tmp_path)
    seed(tmp_path, at="2026-03-01", full_at="2026-03-01", codes=codes)
    client = Client(div={"600007": (2026, 3, 4, 5.0)})
    monkeypatch.setattr(capital.tdx, "connect", lambda *a, **k: client)
    monkeypatch.setattr(backfill.themes, "snapshot_days", lambda root=None: [themes.current_day()])
    monkeypatch.setattr(backfill.lhb, "backfill", lambda days, **k: {"fetched": 0, "stopped": None, "pending": [], "days": 0})
    monkeypatch.setattr(backfill, "run_minute", lambda *a, **k: {"fetched": 0, "stopped": None, "left": 0, "days": 0})
    panel.rederive(root=tmp_path)                                                   # 股本表从无到有：先让指纹对上
    out = backfill.run("daily", root=tmp_path)
    assert client.asked == ["600007"]                                                # 只取了除权的那一只
    assert out["capital"]["changed_ex"] == {"600007": "2026-03-04"}
    assert out["panel"]["rederived_since"] == "2026-03-04"
    assert panel.read_day(days[2], tmp_path)["xdiv"] == {"600007": [5.0, 0.0, 0.0, 0.0]}
    # 面板重算完，回测读的列式文件跟着补到最新：不用等第一个回测的人来重建
    assert out["columnar"]["ok"] and out["columnar"]["panel"]["days"] == 3
    assert columnar.Store.open(tmp_path).covers(days, tmp_path)
    # 再跑一趟：没有新东西，面板不重算，列式文件也不重建
    again = backfill.run("daily", root=tmp_path)
    assert again["capital"]["fetched"] == 0 and again["panel"] == {"rederived_since": None}
    assert again["columnar"]["ok"] and "panel" not in again["columnar"]

def test_capital_reconnect_failure_retries_unfinished_codes(tmp_path, monkeypatch):
    def unavailable(**kwargs):
        raise RuntimeError("测试断线")
    monkeypatch.setattr(capital.tdx, "connect", unavailable)
    seed(tmp_path)
    failed = Client(fail={"600003"})
    capital.backfill(CODES, root=tmp_path, pause=0, client=failed, ex_days={}, today="2026-12-08")
    again = Client()
    capital.backfill(CODES, root=tmp_path, pause=0, client=again, ex_days={}, today="2026-12-09")
    assert again.asked == ["600003", "600004"]


def test_revision_from_effective_day_and_reproducible_snapshot(tmp_path):
    code = "600001"
    for day in ("2026-03-02", "2026-03-03"):
        row = [code, "样例", "sh", 10, 10, 10, 10, 10, 1000000, 10000000]
        panel.write_day({"date": day, "cols": panel.RAW_COLS, "rows": [row]}, tmp_path)
    seed(tmp_path, at="2026-03-02", full_at="2026-03-02")
    panel.rederive(root=tmp_path)
    original = panel.status(tmp_path)["snapshot"]
    data = store.read_json(capital.path(tmp_path))
    data["codes"][code]["cap"].append(["2026-03-03", 2000.0, 2000.0])
    store.write_json(capital.path(tmp_path), data)
    assert backfill.stale_since(tmp_path) == "2026-03-03"
    panel.rederive(root=tmp_path)
    corrected = panel.status(tmp_path)["snapshot"]
    assert corrected != original
    assert panel.rows_as_dicts(panel.read_day("2026-03-03", tmp_path))[code]["fs"] == 2000
    panel.rederive(root=tmp_path, since="2026-03-02")
    assert panel.status(tmp_path)["snapshot"] == corrected


def test_theme_snapshot_rejects_past_and_future_days_before_any_fetch(tmp_path, monkeypatch):
    monkeypatch.setattr(themes, "current_day", lambda: "2026-12-18")
    for day in ("2026-12-17", "2026-12-19"):
        with pytest.raises(themes.SnapshotDateError, match="当前板块成分"):
            themes.snapshot(day, root=tmp_path, get=lambda *_: pytest.fail("不能下载今天的成分"))
    assert themes.snapshot_days(tmp_path) == []


def test_theme_history_skips_backdated_and_future_memberships(tmp_path):
    for day, fetched in (("2026-12-02", "2026-12-02"), ("2026-12-03", "2026-12-08"), ("2026-12-07", "2026-12-07")):
        store.write_json(store.side_dir(tmp_path) / "themes" / f"{day}.json.gz", {
            "date": day, "fetched_at": fetched + "T17:30:00",
            "themes": {day: {"kind": "industry", "members": ["600001"]}},
        })
    assert themes.membership("2026-12-01", tmp_path) is None
    current = themes.membership("2026-12-04", tmp_path)
    assert current and current["ref"] == "2026-12-02" and current["by_code"] == {"600001": ["2026-12-02"]}
    latest = themes.membership("2026-12-07", tmp_path)
    assert latest and latest["ref"] == "2026-12-07"


def test_theme_coverage_distinguishes_first_snapshot_and_first_usable_session(tmp_path):
    store.write_json(store.side_dir(tmp_path) / "themes" / "2026-03-03.json.gz", {
        "date": "2026-03-03", "fetched_at": "2026-03-03T17:30:00+08:00",
        "themes": {"行业": {"kind": "industry", "members": ["600001", "600002"]}},
    })
    panel.build("2026-03-02", "2026-03-05", root=tmp_path, today=date(2026, 3, 10), sleep=lambda _: None,
                fetcher=lambda day: raw_rows({}))
    assert panel.read_day("2026-03-02", tmp_path)["themes"] is None
    assert panel.read_day("2026-03-05", tmp_path)["themes"]["ref"] == "2026-03-03"
    col = panel.status(tmp_path)["columns"]["theme"]
    assert col["exact_from"] == "2026-03-03" and col["start"] == "2026-03-04" and col["days"] == 2


def test_prepanel_refreshes_calendar_and_takes_todays_theme_snapshot_once(tmp_path, monkeypatch):
    taken: list[str] = []
    have: list[str] = []
    monkeypatch.setattr(backfill.calendar, "refresh", lambda **k: {"through": "2026-12-31"})
    monkeypatch.setattr(backfill.themes, "snapshot_days", lambda root=None: list(have))

    def snap(day, **_k):
        taken.append(day)
        have.append(day)
        return {"themes": 500}
    monkeypatch.setattr(backfill.themes, "snapshot", snap)
    out = backfill.run("prepanel", root=tmp_path)
    assert out == {"calendar": {"through": "2026-12-31"}, "themes": {"themes": 500}} and taken == [themes.current_day()]
    # 同一天再跑（21:00 夜间补齐的 daily 里也有这一步）：已有快照就跳过
    assert backfill.run("prepanel", root=tmp_path)["themes"] == {"skipped": "今天已有快照"} and len(taken) == 1
    # 一项失败不挡另一项
    monkeypatch.setattr(backfill.calendar, "refresh", lambda **k: (_ for _ in ()).throw(ConnectionError("深交所连不上")))
    assert backfill.run("prepanel", root=tmp_path)["calendar"] == {"error": "ConnectionError: 深交所连不上"}


def test_derive_version_change_never_mixes_old_and_new_days(tmp_path, monkeypatch):
    days = ["2026-03-02", "2026-03-03", "2026-03-04"]
    panel.build(days[0], days[1], root=tmp_path, today=date(2026, 3, 10), sleep=lambda _s: None, fetcher=lambda day: raw_rows({}))
    seed(tmp_path, at="2026-03-10", full_at="2026-03-10", codes=backfill.all_codes(tmp_path))
    panel.rederive(root=tmp_path)                                                   # 股本表从无到有：先让指纹对上
    # 派生口径升级了：已有的日子都是按旧版本算的
    meta = panel.read_meta(tmp_path)
    for d in days[:2]:
        meta["day_info"][d]["v"] = panel.DERIVE_VERSION - 1
    panel.write_meta(meta, tmp_path)
    before = {d: panel.day_path(d, tmp_path).read_bytes() for d in days[:2]}
    assert panel.rederive_due(tmp_path)["since"] == days[0]

    # 17:30 的面板更新：新的一天只下载不派生（接在旧口径的前一天上算就是新旧混算），旧日子不动；回测读到的仍是全旧的那一段
    panel.build(days[2], days[2], root=tmp_path, today=date(2026, 3, 10), sleep=lambda _s: None, fetcher=lambda day: raw_rows({}),
                incremental=True)
    assert panel.list_days(tmp_path) == days and panel.ready_days(tmp_path) == days[:2]
    assert {d: panel.day_path(d, tmp_path).read_bytes() for d in days[:2]} == before
    info = panel.read_meta(tmp_path)["day_info"]
    assert days[2] not in info and [info[d]["v"] for d in days[:2]] == [panel.DERIVE_VERSION - 1] * 2
    st = panel.status(tmp_path)
    assert st["rederive_due"]["since"] == days[0] and st["last"] == days[1]
    assert st["pending"]["first"] == days[2] and "整条重算" in st["pending"]["reason"]
    # 面板更新再点一次（已到今天）也一样不算
    panel.update(root=tmp_path, today=date(2026, 3, 4), incremental=True)
    assert panel.ready_days(tmp_path) == days[:2]

    # 这时候的 daily：旁路数据照补，面板一天都不重算，把待重算原样报出来
    monkeypatch.setattr(backfill.themes, "snapshot_days", lambda root=None: [themes.current_day()])
    monkeypatch.setattr(backfill.lhb, "backfill", lambda days, **k: {"fetched": 0, "stopped": None, "pending": [], "days": 0})
    monkeypatch.setattr(backfill, "run_minute", lambda *a, **k: {"fetched": 0, "stopped": None, "left": 0, "days": 0})
    monkeypatch.setattr(capital.tdx, "connect", lambda *a, **k: Client())
    monkeypatch.setattr(capital.time, "sleep", lambda _s: None)                     # 夜里那趟股本全量逐只取，测试里不停顿
    out = backfill.run("daily", root=tmp_path)
    assert out["panel"]["rederived_since"] is None and out["panel"]["deferred"]["since"] == days[0]
    assert panel.ready_days(tmp_path) == days[:2]

    # 21:00 夜间补齐开头的整条重算：三天一起按新口径算好，列式文件同步
    fixed = backfill.run("rederive", root=tmp_path)
    assert fixed["panel"]["rederived_since"] == days[0] and "deferred" not in fixed["panel"] and fixed["columnar"]["ok"]
    assert panel.rederive_due(tmp_path) is None and panel.ready_days(tmp_path) == days
    assert [panel.read_meta(tmp_path)["day_info"][d]["v"] for d in days] == [panel.DERIVE_VERSION] * 3
    assert backfill.run("rederive", root=tmp_path)["panel"] == {"rederived_since": None}   # 没活就不重算

    # 夜里 02:00：整条重算只是兜底，这里已经没活；列式文件同步、清理照做
    night = backfill.run("nightly", root=tmp_path)
    assert night["panel"] == {"rederived_since": None}
    assert night["columnar"]["ok"] and night["sweep"]["ok"]


def quiet_night(monkeypatch, published: tuple[str, ...] = ()) -> list[str]:
    """夜里那趟联网的都换成替身：股本逐只取的不停顿，龙虎榜只有 published 这几天有人上榜。返回问过东财的日子。"""
    asked: list[str] = []
    monkeypatch.setattr(capital.tdx, "connect", lambda *a, **k: Client())
    monkeypatch.setattr(capital.time, "sleep", lambda _s: None)
    monkeypatch.setattr(backfill.lhb, "backfill", partial(lhb.backfill, pause=0, get=lhb_get(set(published), asked=asked), sleep=lambda _s: None))
    return asked


def test_nightly_still_does_the_full_rederive_when_the_evening_run_did_not(tmp_path, monkeypatch):
    days = ["2026-03-02", "2026-03-03"]
    panel.build(days[0], days[1], root=tmp_path, today=date(2026, 3, 10), sleep=lambda _s: None, fetcher=lambda day: raw_rows({}))
    seed(tmp_path, at="2026-03-10", full_at="2026-03-10", codes=backfill.all_codes(tmp_path))
    panel.rederive(root=tmp_path)
    meta = panel.read_meta(tmp_path)
    meta["day_info"][days[1]]["v"] = panel.DERIVE_VERSION - 1
    panel.write_meta(meta, tmp_path)
    quiet_night(monkeypatch)
    monkeypatch.setattr(backfill.lhb, "backfill", lambda days, **k: {"fetched": 0, "stopped": None, "pending": [], "days": 0})
    night = backfill.run("nightly", root=tmp_path)
    assert night["panel"]["rederived_since"] == days[1] and panel.rederive_due(tmp_path) is None


def seat_panel(tmp_path) -> list[str]:
    """三天的面板，股本表已经对上指纹；龙虎榜还一天都没有。"""
    days = ["2026-03-02", "2026-03-03", "2026-03-04"]
    panel.build(days[0], days[-1], root=tmp_path, today=date(2026, 3, 10), sleep=lambda _s: None, fetcher=lambda day: raw_rows({}))
    seed(tmp_path, at="2026-03-10", full_at="2026-03-10", codes=backfill.all_codes(tmp_path))
    panel.rederive(root=tmp_path)
    return days


def old_lhb(tmp_path, day: str) -> None:
    """2026-12-25 以前落的那种文件：只有旧名单分出来的结果。"""
    store.write_json(store.day_file("lhb", day, tmp_path), {"date": day, "stocks": {
        code: {"reasons": ["x"], "seats": ["hot"], "hot": ["T王"], "net": 1.0} for code in ("600001", "000001")}})


def seat_of(tmp_path, day: str, code: str = "600001") -> tuple:
    row = panel.rows_as_dicts(panel.read_day(day, tmp_path))[code]
    return row["lhb"], row["seat"], row["hot"]


def starts(tmp_path) -> tuple:
    st = panel.status(tmp_path)
    assert (st["columns"]["seat"]["start"], st["columns"]["seat"]["days"]) == (next(iter(st["coverage"]["seat"]), None), len(st["coverage"]["seat"]))
    return st["columns"]["lhb"]["start"], st["columns"]["seat"]["start"]


def test_old_seat_files_are_never_mixed_with_the_new_table(tmp_path, monkeypatch):
    """🔴 旧文件里「T王」也算游资：重取之前，用到席位的条件在那些日子按缺数据，是否上龙虎榜照算；
    取到一天、席位条件的起点就往前挪一天，新旧两张表分出来的不会拼在一起。"""
    days = seat_panel(tmp_path)
    for day in days:
        old_lhb(tmp_path, day)
    panel.rederive(root=tmp_path)
    assert starts(tmp_path) == (days[0], None) and seat_of(tmp_path, days[2]) == (True, None, None)

    # 夜里从新到旧接着取，这一趟时间只够取到最后两天
    asked = quiet_night(monkeypatch, tuple(days))
    real = backfill.lhb.backfill
    monkeypatch.setattr(backfill.lhb, "backfill", lambda wanted, **k: {**real(wanted[-2:], **k), "left": 1})
    out = backfill.run("nightly", root=tmp_path)
    assert asked == [days[2], days[1]] and out["lhb"]["left"] == 1 and out["panel"]["rederived_since"] == days[1]
    assert starts(tmp_path) == (days[0], days[1])
    assert seat_of(tmp_path, days[0]) == (True, None, None) and seat_of(tmp_path, days[1]) == (True, ["inst"], [])

    # 下一个夜里接着取剩下的那天；全取到了再跑就没活了
    monkeypatch.setattr(backfill.lhb, "backfill", real)
    out = backfill.run("nightly", root=tmp_path)
    assert asked[2:] == [days[0]] and out["panel"]["rederived_since"] == days[0] and starts(tmp_path) == (days[0], days[0])
    again = backfill.run("nightly", root=tmp_path)
    assert len(asked) == 3 and again["panel"] == {"rederived_since": None}


def test_a_new_seat_table_is_reapplied_at_night_without_asking_the_source_again(tmp_path, monkeypatch):
    """对照表换了版：原文就在本机，夜里整条重分一遍，不重取；重分之前旧版分出来的席位不能用；白天的增量不动它。"""
    days = seat_panel(tmp_path)
    asked = quiet_night(monkeypatch, tuple(days))
    backfill.run("nightly", root=tmp_path)
    assert len(asked) == 3 and starts(tmp_path) == (days[0], days[0])
    now = lhb.seats_version()
    monkeypatch.setattr(lhb, "seats_version", lambda: now + 1)
    assert starts(tmp_path) == (days[0], None)
    assert backfill.stale_since(tmp_path) is None and backfill.stale_since(tmp_path, full=True) == days[0]
    out = backfill.run("nightly", root=tmp_path)
    assert len(asked) == 3 and out["lhb"]["fetched"] == 0 and out["panel"]["rederived_since"] == days[0]
    assert starts(tmp_path) == (days[0], days[0])
    assert {panel.read_day(d, tmp_path)["side"]["seats"] for d in days} == {now + 1}


def test_a_day_nobody_was_listed_keeps_the_seat_history_whole(tmp_path):
    """查过、没有人上榜的日子（空文件）：席位是「没有」，不是缺数据，起点不因此断开。"""
    days = seat_panel(tmp_path)
    lhb.backfill(days, root=tmp_path, pause=0, get=lhb_get({days[0], days[2]}), sleep=lambda _s: None, today="2026-12-20", now=LATE)
    panel.rederive(root=tmp_path)
    assert starts(tmp_path) == (days[0], days[0]) and seat_of(tmp_path, days[1]) == (False, [], [])
