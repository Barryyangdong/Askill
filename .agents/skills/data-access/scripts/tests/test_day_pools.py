"""定稿池子:同一交易日定稿后,所有用到东财涨停 / 炸板 / 跌停 / 昨日涨停池的面板读同一份名单。全程不联网。

复现 2026-12-09:好当家(600467)炸板 8 次后 15:00:00 收盘那一刻回封。15:28 的涨停池里还没有它(还在炸板池),
之后才挪进涨停池;常驻取数进程把 15:28 那份一直缓存着,复盘侧栏(连板天梯 total_limit_up)52、盘面(晋级率 limit_up_count)53。
"""
from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime

import pytest

from sources import eastmoney as em
from sources import limit_pools as LP
from sources import shortline as S
from sources import shortline_boards as B
from sources import shortline_emotion as E
from sources import shortline_themes as T
from sources._http import capture

DAY, PREV = "2026-12-09", "2026-12-08"
LATE = "600467"   # 好当家


def _zt(code: str, boards: int = 1, lbt: int = 93000) -> dict:
    return {"c": code, "n": f"股{code}", "p": 1100, "zdp": 10.0, "hs": 3.0, "amount": 1e8 + int(code), "ltsz": 5e9, "fund": 2e7,
            "fbt": 93000, "lbt": lbt, "zbc": 0, "lbc": boards, "hybk": "甲", "zttj": {"days": boards, "ct": boards}}


def _zb(code: str) -> dict:
    return {"c": code, "n": f"股{code}", "p": 1050, "zdp": 5.0, "ztp": 1100, "fbt": 93000, "zbc": 8, "zf": 10.0, "hybk": "甲"}


def _yzt(code: str, boards: int = 1) -> dict:
    return {"c": code, "n": f"股{code}", "p": 1100, "zdp": 3.0, "ylbc": boards, "ztp": 1100, "yfbt": 93000}


TODAY_BASE = [_zt(f"6000{i:02d}", 2 if i < 3 else 1) for i in range(52)]
PREV_ZT = [_zt(f"6000{i:02d}") for i in range(3)] + [_zt(LATE), _zt("600999")]


class Upstream:
    """东财 push2ex:按接口、日期回池子;`late_in` 决定好当家在涨停池还是炸板池。记下每次请求。"""

    def __init__(self) -> None:
        self.late_in = "zb"
        self.calls: list[tuple[str, str]] = []

    def __call__(self, url: str, params=None, **kw):
        api, d = url.rsplit("/", 1)[1], str(params["date"])
        self.calls.append((api, d))
        if d == PREV.replace("-", ""):
            pool = {"getTopicZTPool": PREV_ZT, "getTopicZBPool": [], "getTopicDTPool": [], "getYesterdayZTPool": [_yzt("600100")]}[api]
        else:
            zt = TODAY_BASE + ([_zt(LATE, 2, lbt=150000)] if self.late_in == "zt" else [])
            pool = {"getTopicZTPool": zt, "getTopicZBPool": [_zb(LATE)] if self.late_in == "zb" else [], "getTopicDTPool": [],
                    "getYesterdayZTPool": [_yzt(r["c"]) for r in PREV_ZT]}[api]
        return {"rc": 0, "data": {"qdate": "20261209", "pool": pool}}

    def calls_for(self, day: str) -> list[str]:
        return [api for api, d in self.calls if d == day.replace("-", "")]


class Clock:
    def __init__(self, monkeypatch) -> None:
        self.hm, self.mono = (15, 28), 1000.0
        monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 12, 9, *self.hm, tzinfo=S.TZ_SH))
        monkeypatch.setattr(S, "now_sh", lambda: datetime(2026, 12, 9, *self.hm, tzinfo=S.TZ_SH))
        monkeypatch.setattr(S.time, "monotonic", lambda: self.mono)

    def at(self, h: int, m: int, later_s: float = 1.0) -> None:
        self.hm, self.mono = (h, m), self.mono + later_s


def _new_process() -> None:
    """另一个取数进程:进程内的缓存都是空的,只有磁盘上的存档是共用的。"""
    for c in (S._MAPPED, S._FIELDS, S._SETTLED, LP._CACHE, LP._DOWN):
        c.clear()


@pytest.fixture()
def world(monkeypatch):
    up = Upstream()
    monkeypatch.setattr(em, "em_json", up)
    clock = Clock(monkeypatch)
    monkeypatch.setattr(T, "limit_reasons", lambda d: ({}, "来源：测试"))
    monkeypatch.setattr(S, "review_day", lambda d: d or DAY)
    monkeypatch.setattr(S, "prev_trade_date", lambda d: PREV if S.iso(d) == DAY else None)
    monkeypatch.setattr(S, "is_settled", lambda d: True)
    _new_process()
    yield up, clock
    _new_process()


def _sidebar() -> int:
    return B.build_board_ladder(DAY)["ladder"]["total_limit_up"]


def _board() -> int:
    return E.promotion_rates(DAY)["limit_up_count"]


def _codes(rows) -> set[str]:
    return {r["code"] for r in rows}


class TestFinalDayPools:
    def test_sidebar_and_board_agree_once_the_day_is_final(self, world):
        up, clock = world
        # 15:28:上游还没把好当家挪进涨停池;这时的名单不定稿、不存
        assert _sidebar() == 52 and _board() == 52
        assert not os.path.exists(em.day_pool_file("getTopicZTPool", DAY)), "定稿前取的名单不存"
        # 16:07 另一个进程:上游已经挪进来了,但还没到定稿时刻,各取各的(这段时间上游还在变)
        up.late_in = "zt"
        clock.at(16, 7, later_s=3600)
        assert _board() == 53
        # 17:05:跨过定稿时刻,进程里 15:28 那份立即作废(不等它过期),重取后按日期存下
        clock.at(17, 5, later_s=1)
        assert _sidebar() == 53 and _board() == 53
        doc = json.load(open(em.day_pool_file("getTopicZTPool", DAY), encoding="utf-8"))
        assert doc["date"] == "20261209" and len(doc["pool"]) == 53
        # 之后上游又回了不带它的那份,别的进程也只读存档:侧栏、盘面、每日复盘的涨停池都是同一份 53 只
        up.late_in = "zb"
        before = len(up.calls_for(DAY))
        for _ in range(2):
            _new_process()
            assert _sidebar() == 53 and _board() == 53
            assert len(em.em_zt_pool(DAY.replace("-", ""))) == 53
            assert _codes(S.zt_pool(DAY) or []) == _codes(S.pool("zt", DAY))
        assert up.calls_for(DAY)[before:] == [], "定稿后不再去上游取当天的涨停 / 炸板 / 跌停 / 昨日涨停池"

    def test_ladder_fell_list_uses_the_same_final_zb_pool(self, world):
        """天梯「没接上的票」看炸板池:好当家定稿在涨停池,就不能再被记成「炸板」。"""
        up, clock = world
        up.late_in = "zt"
        clock.at(17, 5)
        lad = B.build_board_ladder(DAY)["ladder"]
        fell = {f["code"]: f["outcome"] for lv in lad["levels"] for f in lv["fell"]}
        assert LATE not in fell and fell == {"600999": "没涨停"}
        assert any(s["code"] == LATE for lv in lad["levels"] for s in lv["stocks"])

    def test_past_days_are_final_and_read_from_one_archive(self, world):
        up, clock = world
        assert len(S.zt_pool(PREV) or []) == 5
        assert os.path.exists(em.day_pool_file("getTopicZTPool", PREV)), "往日一律定稿"
        n = len(up.calls_for(PREV))
        _new_process()
        assert len(S.zt_pool(PREV) or []) == 5 and len(em.em_zt_pool(PREV.replace("-", ""))) == 5
        assert len(up.calls_for(PREV)) == n

    def test_same_final_pool_is_fetched_by_one_process_at_a_time(self, world, monkeypatch, tmp_path):
        """2026-12-25 收盘后第一次打开:两个后台进程各把近五天的涨停池取了一遍,东财那条全机的队长了一倍。
        别的进程正在取的那张,等它存好直接用;它没取成的(进程没了、源站没给),轮到自己再取。"""
        locks = tmp_path / "locks"
        locks.mkdir()
        monkeypatch.setenv("VRA_THROTTLE_DIR", str(locks))
        up, clock = world
        up.late_in = "zt"
        clock.at(17, 5)
        doc = LP.get("zt", "20261209")
        path = em.day_pool_file("getTopicZTPool", DAY)
        saved = open(path, "rb").read()
        assert doc.final and not [f for f in os.listdir(locks) if "-pool-" in f], "用完不留锁文件"

        def other_process(writes: bool, held: threading.Event) -> None:
            with LP._only_one("zt", "20261209"):
                held.set()
                time.sleep(0.2)
                if writes:
                    open(path, "wb").write(saved)

        for writes in (True, False):
            os.remove(path)
            _new_process()
            held, before = threading.Event(), len(up.calls_for(DAY))
            other = threading.Thread(target=other_process, args=(writes, held))
            other.start()
            assert held.wait(5)
            pool = LP.get("zt", "20261209")
            other.join()
            assert pool.final and len(pool.rows) == 53
            assert (len(up.calls_for(DAY)) == before) is writes

    def test_pool_lock_unavailable_falls_back_to_plain_fetch(self, world, monkeypatch, tmp_path):
        up, clock = world
        clock.at(17, 5)
        monkeypatch.setattr(LP, "throttle_dir", lambda: str(tmp_path / "没有这个目录"))
        assert len(LP.get("zt", "20261209").rows) == 52

    def test_pool_lock_unsupported_falls_back_to_plain_fetch(self, world, monkeypatch, tmp_path):
        up, clock = world
        clock.at(17, 5)
        monkeypatch.setenv("VRA_THROTTLE_DIR", str(tmp_path))

        def refuse(_f):
            raise OSError("这块盘不支持文件锁")

        monkeypatch.setattr(LP, "_lock_em_file", refuse)
        assert len(LP.get("zt", "20261209").rows) == 52

    def test_empty_pools_are_not_frozen_as_final(self, world, monkeypatch):
        """涨停池空 = 非交易日或数据没出,不存;炸板 / 跌停池真可能空,只在当天涨停池已存过时才存空池。"""
        up, clock = world
        clock.at(17, 5)
        monkeypatch.setattr(em, "em_json", lambda url, params=None, **kw: {"rc": 0, "data": {"qdate": "20261209", "pool": []}})
        assert LP.get("zt", "20261209").rows == []
        assert LP.get("dt", "20261209").rows == []
        assert not os.path.exists(em.day_pool_file("getTopicZTPool", DAY))
        assert not os.path.exists(em.day_pool_file("getTopicDTPool", DAY)), "当天涨停池没存过:空的跌停池也不存"
        monkeypatch.setattr(em, "em_json", up)
        up.late_in = "zt"
        _new_process()
        assert len(LP.get("zt", "20261209").rows) == 53
        assert LP.get("dt", "20261209").rows == []
        assert os.path.exists(em.day_pool_file("getTopicDTPool", DAY))

    def test_unfinal_pools_are_reused_only_briefly(self, world):
        """盘中 / 定稿前:一次请求里各面板读同一份(进程内复用 _LIVE_TTL 秒),过了就重新取,不再一直缓存。"""
        up, clock = world
        clock.at(14, 0)
        S.pool("zt", DAY)
        clock.at(14, 0, later_s=LP._LIVE_TTL / 2)
        S.pool("zt", DAY)
        assert up.calls_for(DAY).count("getTopicZTPool") == 1
        clock.at(14, 1, later_s=LP._LIVE_TTL)
        S.pool("zt", DAY)
        assert up.calls_for(DAY).count("getTopicZTPool") == 2

    def test_archive_read_is_recorded_as_evidence_raw(self, world, tmp_path):
        """读存档也给证据留一份可查的原文(标成中间产物,不冒充上游响应),外形和东财原文一样(data.pool)。
        复现 2026-12-16:原来记的是存档本身(顶层 pool),涨停分档、消息台、交易日志环境按 data.pool 读,一律读成空池。"""
        up, clock = world
        clock.at(17, 5)
        LP.get("zt", "20261209")
        _new_process()
        with capture(str(tmp_path), "eastmoney", "push2ex/getTopicZTPool") as cap:
            rows = em.em_zt_pool("20261209")
        assert len(rows) == 52
        assert len(cap.raws) == 1 and cap.raws[0]["kind"] == "extracted" and cap.raws[0]["url"] == "day_pool:getTopicZTPool/20261209"
        assert {r["_raw"] for r in rows} == {cap.raws[0]["raw_ref"]}, "逐只明细指向的就是这份名单"
        doc = json.load(open(os.path.join(str(tmp_path), cap.raws[0]["raw_ref"]), encoding="utf-8"))
        assert len(doc["data"]["pool"]) == 52 and {p["c"] for p in doc["data"]["pool"]} == _codes(rows)
        meta = doc["pool_meta"]
        assert meta["how"] == "day_pool" and meta["source"] == "em_push2ex" and meta["saved_at"] and meta["final"] and meta["complete"]

    def test_settled_merge_is_recorded_as_the_last_raw(self, world, tmp_path, monkeypatch):
        """收盘后到定稿前取三份合并:最后一条原文是三份的并集,不是最后那一次上游响应(恰好少给时下游就少算)。"""
        up, clock = world
        clock.at(16, 0)
        n = {"i": 0}

        def flaky(url, params=None, **kw):   # 第三次少给:只回前 40 只
            doc = up(url, params, **kw)
            n["i"] += 1
            if n["i"] == 3:
                doc["data"]["pool"] = doc["data"]["pool"][:40]
            return doc

        monkeypatch.setattr(em, "em_json", flaky)
        with capture(str(tmp_path), "eastmoney", "push2ex/getTopicZTPool") as cap:
            rows = em.em_zt_pool("20261209")
        assert len(rows) == 52 and n["i"] == 3
        last = cap.raws[-1]
        assert last["kind"] == "extracted" and last["url"] == "merged:getTopicZTPool/20261209"
        assert {r["_raw"] for r in rows} == {last["raw_ref"]}
        doc = json.load(open(os.path.join(str(tmp_path), last["raw_ref"]), encoding="utf-8"))
        assert len(doc["data"]["pool"]) == 52 and doc["pool_meta"]["how"] == "merged" and not doc["pool_meta"]["final"]
        assert not os.path.exists(em.day_pool_file("getTopicZTPool", DAY)), "定稿前合并的名单不存"

    def test_intraday_single_fetch_is_recorded_once_per_request(self, world, tmp_path):
        """盘中只取一次上游;交出去的名单在一次取数里只记一份(各处读同一份,不重复落盘)。"""
        up, clock = world
        clock.at(10, 0)
        with capture(str(tmp_path), "eastmoney", "push2ex/getTopicZTPool") as cap:
            for _ in range(3):
                LP.get("zt", "20261209")
        assert [r["url"] for r in cap.raws] == ["once:getTopicZTPool/20261209"]
        assert up.calls_for(DAY).count("getTopicZTPool") == 1

    def test_broken_or_foreign_archive_is_ignored(self, world):
        up, clock = world
        clock.at(17, 5)
        path = em.day_pool_file("getTopicZTPool", DAY)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        for bad in ("不是 JSON", json.dumps({"version": 1, "endpoint": "getTopicZBPool", "date": "20261209", "pool": []}),
                    json.dumps({"version": 1, "endpoint": "getTopicZTPool", "date": "20261208", "pool": [_zt("600001")]})):
            with open(path, "w", encoding="utf-8") as f:
                f.write(bad)
            _new_process()
            assert len(LP.get("zt", "20261209").rows) == 52, bad[:20]

    def test_archive_lives_under_the_shared_data_root(self, monkeypatch, tmp_path):
        monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
        assert em.day_pool_file("getTopicZTPool", "2026-12-09") == os.path.join(str(tmp_path), "shortline", "day-pools", "2026", "20261209-getTopicZTPool.json")
        monkeypatch.delenv("VRA_DATA_ROOT")
        assert em.day_pool_dir().endswith(os.path.join(".local", "shortline", "day-pools"))

    @pytest.mark.parametrize("hm, final", [((15, 28), False), ((16, 59), False), ((17, 0), True)])
    def test_final_moment(self, monkeypatch, hm, final):
        monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 12, 9, *hm, tzinfo=S.TZ_SH))
        assert em.pool_is_final("2026-12-09") is final and S.pool_is_final("20261209") is final
        assert em.pool_is_final("2026-12-08") is True and em.pool_is_final("20261210") is False
