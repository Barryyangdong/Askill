"""涨停 / 炸板 / 跌停 / 昨日涨停池的取数层(limit_pools):定稿前和同花顺核对、东财没取到改用同花顺、
冷却、过了东财保留期按同花顺定稿、昨日涨停池本机推算、一份读数里各池子范围不一样时整份按沪深算。全程不联网。"""
from __future__ import annotations

import json
import os
from datetime import datetime, timedelta

import pytest

import fetch_endpoint as FE
from sources import eastmoney as em
from sources import limit_pools as LP
from sources import shortline as S
from sources._http import capture

pytestmark = pytest.mark.real_pool_check

DAYS = ["2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]
TZ = S.TZ_SH


def _ts(day: str, hms: str) -> str:
    """同花顺的时间戳写法:unix 秒(字符串)。"""
    return str(int(datetime.strptime(f"{day} {hms}", "%Y-%m-%d %H:%M:%S").replace(tzinfo=TZ).timestamp()))


def _em_zt(code: str, boards: int = 1, name: str = "") -> dict:
    return {"c": code, "n": name or f"股{code}", "p": 11000, "zdp": 10.0, "hs": 3.0, "amount": 1e8 + int(code), "ltsz": 5e9, "fund": 2e7,
            "fbt": 93000, "lbt": 93000, "zbc": 0, "lbc": boards, "hybk": "甲", "zttj": {"days": boards, "ct": boards}}


def _em_zb(code: str) -> dict:
    return {"c": code, "n": f"股{code}", "p": 10500, "zdp": 5.0, "ztp": 11000, "fbt": 93000, "zbc": 2, "zf": 10.0, "zs": 0.1, "hybk": "甲"}


def _ths(code: str, day: str) -> dict:
    return {"code": code, "name": f"股{code}", "latest": 11.0, "change_rate": 10.01, "turnover_rate": 3.0, "currency_value": 5e9,
            "first_limit_up_time": _ts(day, "09:31:00"), "last_limit_up_time": _ts(day, "09:45:00"), "open_num": 1, "order_amount": 2e7,
            "high_days": "首板", "high_days_value": 65537}


class World:
    """东财 push2ex、同花顺 limit_up 接口、交易日历、时钟。每个接口按 (池, 日期) 回名单,记下每次请求。"""

    def __init__(self, monkeypatch) -> None:
        self.now = datetime(2026, 12, 9, 17, 30, tzinfo=TZ)
        self.em: dict[tuple[str, str], object] = {}      # (接口, 日期) → 名单 / Exception
        self.ths: dict[tuple[str, str], object] = {}
        self.em_calls: list[tuple[str, str]] = []
        self.ths_calls: list[tuple[str, str]] = []
        monkeypatch.setattr(em, "em_json", self._em)
        monkeypatch.setattr(LP, "http_json", self._ths)
        monkeypatch.setattr(em, "_now_sh", lambda: self.now)
        monkeypatch.setattr(S, "open_days_between", lambda a, b: [d for d in DAYS if S.iso(a) <= d <= S.iso(b)])
        monkeypatch.setattr(S, "prev_trade_date", lambda d: max((x for x in DAYS if x < S.iso(d)), default=None))

    def _em(self, url, params=None, **kw):
        api, d = url.rsplit("/", 1)[1], str(params["date"])
        self.em_calls.append((api, d))
        got = self.em.get((api, d), [])
        if isinstance(got, Exception):
            raise got
        return {"rc": 0, "data": {"qdate": self.now.strftime("%Y%m%d"), "pool": got}}

    def _ths(self, url, params=None, **kw):
        path, d = url.rsplit("/", 1)[1], str(params["date"])
        self.ths_calls.append((path, d))
        got = self.ths.get((path, d), [])
        if isinstance(got, Exception):
            raise got
        rows = list(got)  # type: ignore[arg-type]
        page, limit = int(params["page"]), int(params["limit"])
        return {"status_code": 0, "data": {"date": d, "page": {"total": len(rows), "page": page, "limit": limit},
                                           "info": rows[(page - 1) * limit: page * limit]}}

    def advance(self, seconds: float) -> None:
        self.now += timedelta(seconds=seconds)

    def em_count(self, api: str, d8: str) -> int:
        return self.em_calls.count((api, d8))


@pytest.fixture()
def w(monkeypatch):
    return World(monkeypatch)


def _codes(pool: LP.Pool) -> list[str]:
    return sorted(str(r["c"]) for r in pool.rows)


def _saved(kind: str, d8: str) -> dict | None:
    path = em.day_pool_file(LP.KINDS[kind].em_endpoint, d8)
    return json.load(open(path, encoding="utf-8")) if os.path.exists(path) else None


def _forget() -> None:
    """另一个取数进程:进程里的缓存、冷却都是空的,只有磁盘上的存档 / 待核对是共用的。"""
    for c in (LP._CACHE, LP._THS_LISTS, LP._DOWN, S._MAPPED, S._SETTLED):
        c.clear()


# ---------------------------------------------------------------- 定稿前核对
class TestFinalCheck:
    def test_matching_lists_are_saved_with_the_check(self, w):
        w.em[("getTopicZTPool", "20261209")] = [_em_zt("600001"), _em_zt("600002"), _em_zt("920001")]
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09"), _ths("600002", "2026-12-09")]
        pool = LP.get("zt", "2026-12-09")
        assert pool.final and pool.complete and pool.source == LP.EM and len(pool.rows) == 3, "北交所同花顺没有,不算对不上"
        doc = _saved("zt", "20261209")
        assert doc["version"] == 3 and doc["source"] == LP.EM and doc["checked"]["result"] == "ok" and doc["checked"]["ths"] == 2
        assert w.em_count("getTopicZTPool", "20261209") == 3, "收盘后取三份合并"

    def test_em_short_is_not_final_and_rechecked_after_ten_minutes(self, w):
        full = [_em_zt(f"60000{i}") for i in range(4)]
        w.em[("getTopicZTPool", "20261209")] = full[:3]
        w.ths[("limit_up_pool", "20261209")] = [_ths(r["c"], "2026-12-09") for r in full]
        pool = LP.get("zt", "2026-12-09")
        assert not pool.final and not pool.complete and len(pool.rows) == 3
        assert any("少 1 只" in n and "600003" in n for n in pool.notes)
        assert _saved("zt", "20261209") is None
        pend = LP.pending_days()
        assert len(pend) == 1 and pend[0]["verdict"] == "em_short" and pend[0]["date"] == "20261209"
        # 另一个进程、10 分钟内:读同一份待核对的名单,不再去上游
        _forget()
        n_em, n_ths = len(w.em_calls), len(w.ths_calls)
        again = LP.get("zt", "2026-12-09")
        assert again.how == "pending" and not again.complete and len(again.rows) == 3
        assert (len(w.em_calls), len(w.ths_calls)) == (n_em, n_ths)
        # 10 分钟后东财补全了:重取、核对上了就定稿,待核对的记录删掉
        _forget()
        w.advance(LP.RECHECK_S + 1)
        w.em[("getTopicZTPool", "20261209")] = full
        done = LP.get("zt", "2026-12-09")
        assert done.final and done.complete and len(done.rows) == 4
        assert LP.pending_days() == []

    def test_em_more_than_ths_keeps_em(self, w):
        w.em[("getTopicZTPool", "20261209")] = [_em_zt("600001"), _em_zt("600002")]
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09")]
        pool = LP.get("zt", "2026-12-09")
        assert pool.final and len(pool.rows) == 2 and pool.checked["result"] == "em_more"
        assert any("东财多 1 只" in n for n in pool.notes)

    def test_ths_down_waits_until_next_trading_morning_then_finalizes_unchecked(self, w):
        w.em[("getTopicZTPool", "20261209")] = [_em_zt("600001")]
        w.ths[("limit_up_pool", "20261209")] = RuntimeError("同花顺连不上")
        pool = LP.get("zt", "2026-12-09")
        assert not pool.final and not pool.complete and any("还没核对" in n for n in pool.notes)
        assert _saved("zt", "20261209") is None
        # 下一个交易日 9:00 之后:按东财的名单定稿,写明没核对
        _forget()
        w.now = datetime(2026, 12, 10, 9, 5, tzinfo=TZ)
        done = LP.get("zt", "2026-12-09")
        assert done.final and done.complete and done.checked["result"] == "unchecked"
        assert any("未核对" in n for n in done.notes) and _saved("zt", "20261209")["checked"]["result"] == "unchecked"

    def test_yesterday_pool_is_checked_against_the_saved_previous_zt(self, w):
        w.em[("getTopicZTPool", "20261208")] = [_em_zt("600001"), _em_zt("600002")]
        w.ths[("limit_up_pool", "20261208")] = [_ths("600001", "2026-12-08"), _ths("600002", "2026-12-08")]
        LP.get("zt", "2026-12-08")
        yz = {"c": "600001", "n": "甲", "p": 11500, "zdp": 4.0, "hs": 2.0, "ylbc": 1, "yfbt": 93000, "ztp": 12100}
        w.em[("getYesterdayZTPool", "20261209")] = [yz]
        ok = LP.get("yzt", "2026-12-09")
        assert ok.final, "600002 这天停牌不在昨日涨停池里,不算对不上"
        _forget()
        os.unlink(em.day_pool_file("getYesterdayZTPool", "20261209"))
        w.em[("getYesterdayZTPool", "20261209")] = [yz, {**yz, "c": "600009", "n": "乙"}]
        bad = LP.get("yzt", "2026-12-09")
        assert not bad.final and not bad.complete and any("不在上一交易日的涨停池里" in n for n in bad.notes)

    def test_check_downloads_are_not_evidence(self, w, tmp_path):
        w.em[("getTopicZTPool", "20261209")] = [_em_zt("600001")]
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09")]
        with capture(str(tmp_path), "eastmoney", "push2ex/getTopicZTPool") as cap:
            rows = em.em_zt_pool("20261209")
        assert [r["url"].split(":")[0] for r in cap.raws] == ["merged"], "核对用的同花顺名单不进原文,原文只有交出去的那份"
        assert {r["_raw"] for r in rows} == {cap.raws[0]["raw_ref"]}
        assert [(a["source"], a["outcome"]) for a in cap.attempts] == [(LP.EM, "ok"), (LP.THS, "ok")]


    def test_zb_first_settles_the_same_day_zt_without_recording_it(self, w, tmp_path):
        """先读炸板池:同一天的涨停池先去定稿(好决定一天三张池用哪个来源),但它不算这次取数的原文。"""
        w.em[("getTopicZTPool", "20261209")] = [_em_zt("600001")]
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09")]
        w.em[("getTopicZBPool", "20261209")] = [_em_zb("600005")]
        w.ths[("open_limit_pool", "20261209")] = [_ths("600005", "2026-12-09")]
        with capture(str(tmp_path), "eastmoney", "push2ex/getTopicZBPool") as cap:
            zb = LP.get("zb", "2026-12-09")
        assert zb.final and _saved("zt", "20261209") is not None
        assert [r["url"] for r in cap.raws] == ["merged:getTopicZBPool/20261209"]
        assert [p["kind"] for p in cap.pools] == ["zb"]

    def test_empty_dt_without_settled_zt_is_not_final(self, w):
        """同一天的涨停池还没定稿(同花顺取不到、还没核对):空的跌停池核对不了日期,不当定稿,也不当「0 只」。"""
        w.em[("getTopicZTPool", "20261209")] = [_em_zt("600001")]
        w.ths[("limit_up_pool", "20261209")] = RuntimeError("同花顺挂了")
        w.em[("getTopicDTPool", "20261209")] = []
        dt = LP.get("dt", "2026-12-09")
        assert dt.rows == [] and not dt.complete and not dt.final and _saved("dt", "20261209") is None

    def test_deadline_without_next_trading_day_in_calendar(self, w, monkeypatch):
        monkeypatch.setattr(S, "open_days_between", lambda a, b: [])
        w.now = datetime(2026, 12, 31, 18, 0, tzinfo=TZ)
        assert not LP._past_deadline("20261231")
        w.now = datetime(2027, 1, 4, 9, 0, tzinfo=TZ)
        assert LP._past_deadline("20261231")


# ---------------------------------------------------------------- 同花顺候补
class TestFallback:
    def test_em_failure_falls_back_to_ths_with_missing_columns(self, w):
        w.now = datetime(2026, 12, 9, 10, 30, tzinfo=TZ)
        w.em[("getTopicZTPool", "20261208")] = [_em_zt("600001", 2), _em_zt("600002")]
        w.ths[("limit_up_pool", "20261208")] = [_ths("600001", "2026-12-08"), _ths("600002", "2026-12-08")]
        LP.get("zt", "2026-12-08")
        w.em[("getTopicZTPool", "20261209")] = RuntimeError("连接超时")
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09"), _ths("600003", "2026-12-09")]
        pool = LP.get("zt", "2026-12-09")
        assert pool.source == LP.THS and pool.scope == "hs" and not pool.complete and not pool.final
        rows = {r["c"]: r for r in pool.rows}
        assert rows["600001"]["lbc"] == 3 and rows["600003"]["lbc"] == 1, "连板数按上一交易日定稿的名单往下数"
        assert rows["600001"]["fbt"] == 93100 and rows["600001"]["lbt"] == 94500 and rows["600001"]["p"] == 11000
        for f in ("zbc", "hybk", "amount", "zttj"):
            assert rows["600001"][f] is None and f in pool.missing_fields, f
        assert pool.notes[0].startswith("东财没取到") and pool.notes[0].endswith("用的同花顺")
        assert _saved("zt", "20261209") is None, "候补的不存定稿"
        # 整理后的行:缺的列是 None,不当 0
        r = {x["code"]: x for x in S.pool("zt", "2026-12-09")}["600001"]
        assert r["broken_times"] is None and r["sector"] is None and r["boards"] == 3
        assert S.lacks("zt", "2026-12-09", "zbc", "lbc") == "东财没取到:连接超时,用的同花顺:没有开板次数"

    def test_cooling_from_shared_status_skips_em(self, w):
        """编排器把东财的失败记进各进程共用的来源状态(source-status.json):冷却里的另一个进程直接走同花顺,到期再问东财。"""
        w.now = datetime(2026, 12, 9, 10, 30, tzinfo=TZ)
        w.ths[("open_limit_pool", "20261209")] = [_ths("600005", "2026-12-09")]
        status = os.path.join(os.path.dirname(em.day_pool_dir()), "source-status.json")
        os.makedirs(os.path.dirname(status), exist_ok=True)
        until = (w.now + timedelta(seconds=200)).isoformat()
        with open(status, "w", encoding="utf-8") as f:
            json.dump({"schema": 1, "rows": [{"source": LP.EM, "iface": LP.IFACE, "ok": False, "at": "2026-12-09T02:29:00Z", "cool_until": until}]}, f)
        with capture(None, "eastmoney", "x") as cap:
            pool = LP.get("zb", "2026-12-09")
        assert w.em_count("getTopicZBPool", "20261209") == 0 and pool.source == LP.THS
        assert (LP.EM, "cooling") in {(a["source"], a["outcome"]) for a in cap.attempts}
        LP._CACHE.clear()
        w.advance(300)
        w.em[("getTopicZBPool", "20261209")] = [_em_zb("600005")]
        assert LP.get("zb", "2026-12-09").source == LP.EM

    def test_in_process_cooldown_after_failure(self, w):
        w.now = datetime(2026, 12, 9, 10, 30, tzinfo=TZ)
        w.em[("getTopicDTPool", "20261209")] = RuntimeError("被限流")
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09")]
        w.ths[("lower_limit_pool", "20261209")] = [{**_ths("600007", "2026-12-09"), "first_limit_up_time": None, "last_limit_up_time": None}]
        LP.get("dt", "2026-12-09")
        LP._CACHE.clear()
        w.advance(LP.FIRST_COOLDOWN_S - 1)
        with capture(None, "eastmoney", "x") as cap:
            pool = LP.get("dt", "2026-12-09")
        assert w.em_count("getTopicDTPool", "20261209") == 1, "冷却里不再去问东财"
        assert (LP.EM, "cooling") in {(a["source"], a["outcome"]) for a in cap.attempts}
        assert pool.source == LP.THS and {"fund", "lbt", "days", "oc"} <= set(pool.missing_fields)
        LP._CACHE.clear()
        w.advance(1)
        LP.get("dt", "2026-12-09")
        assert w.em_count("getTopicDTPool", "20261209") == 2, "冷却过了再问东财"

    @pytest.mark.parametrize("ahead_s, rests", [(30, True), (300, True), (301, False), (8 * 3600, False)])
    def test_a_cooldown_far_in_the_future_is_not_believed(self, w, monkeypatch, ahead_s, rests):
        """电脑的钟走快过、后来校准回来了:本进程记的、各进程共用的那份,比最长的冷却还远就不认(照着等要几小时不去问东财)。"""
        w.now = datetime(2026, 12, 28, 10, 5, tzinfo=TZ)
        until = w.now + timedelta(seconds=ahead_s)
        monkeypatch.setitem(LP._DOWN, LP.EM, until.timestamp())
        assert bool(LP.cooling(LP.EM)) is rests
        monkeypatch.setitem(LP._DOWN, LP.EM, 0.0)
        assert LP.cooling(LP.EM) is None
        status = os.path.join(os.path.dirname(em.day_pool_dir()), "source-status.json")
        os.makedirs(os.path.dirname(status), exist_ok=True)
        with open(status, "w", encoding="utf-8") as f:
            json.dump({"schema": 1, "rows": [{"source": LP.EM, "iface": LP.IFACE, "ok": False, "at": "2026-12-28T10:00:00Z", "cool_until": until.isoformat()}]}, f)
        assert bool(LP.cooling(LP.EM)) is rests

    @pytest.mark.parametrize("ok, until_s, rest", [(None, None, 60), (True, None, 60), (False, 20, 60), (False, -5, 300)])
    def test_rests_longer_only_when_the_retry_fails_too(self, w, ok, until_s, rest):
        """上一次也坏了、歇完再试还坏才歇 5 分钟;没坏过、上次取到了、同一阵里跟着断的(还没歇完)都是 1 分钟。成败看各进程共用的那份。"""
        w.now = datetime(2026, 12, 28, 9, 30, tzinfo=TZ)
        if ok is not None:
            status = os.path.join(os.path.dirname(em.day_pool_dir()), "source-status.json")
            os.makedirs(os.path.dirname(status), exist_ok=True)
            until = None if until_s is None else (w.now + timedelta(seconds=until_s)).isoformat()
            with open(status, "w", encoding="utf-8") as f:
                json.dump({"schema": 1, "rows": [{"source": LP.EM, "iface": LP.IFACE, "ok": ok, "at": "2026-12-28T01:29:00Z", "cool_until": until}]}, f)
        LP._broken(LP.EM, "东财没取到:超时")
        assert LP._DOWN[LP.EM] - w.now.timestamp() == rest

    def test_both_down_is_an_error_not_an_empty_pool(self, w):
        w.now = datetime(2026, 12, 9, 10, 30, tzinfo=TZ)
        w.em[("getTopicZTPool", "20261209")] = RuntimeError("东财挂了")
        w.ths[("limit_up_pool", "20261209")] = RuntimeError("同花顺也挂了")
        with pytest.raises(RuntimeError, match="同花顺也没取到"):
            LP.get("zt", "2026-12-09")
        assert S.zt_pool("2026-12-09") is None

    def test_em_format_change_counts_as_broken(self, w):
        w.now = datetime(2026, 12, 9, 10, 30, tzinfo=TZ)
        w.em[("getTopicZTPool", "20261209")] = [{**_em_zt("600001"), "zbc": None}]
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09")]
        with capture(None, "eastmoney", "x") as cap:
            pool = LP.get("zt", "2026-12-09")
        assert pool.source == LP.THS and any("缺「zbc」" in a["note"] for a in cap.attempts if a["outcome"] == "broken")

    def test_beyond_em_retention_finalizes_with_ths_and_walks_boards_back(self, w):
        w.now = datetime(2026, 12, 30, 18, 0, tzinfo=TZ)
        for d in ("2026-12-07", "2026-12-08", "2026-12-09"):
            w.ths[("limit_up_pool", d.replace("-", ""))] = [_ths("600001", d)] + ([_ths("600002", d)] if d == "2026-12-09" else [])
        w.ths[("open_limit_pool", "20261209")] = [_ths("600008", "2026-12-09")]
        pool = LP.get("zt", "2026-12-09")
        assert pool.source == LP.THS and pool.final and pool.complete and pool.scope == "hs"
        assert {r["c"]: r["lbc"] for r in pool.rows} == {"600001": 3, "600002": 1}, "往前一天天数,数到断为止"
        assert pool.notes[0] == "东财只保留最近一个月左右,这一天已经取不到,用的同花顺"
        assert _saved("zt", "20261209")["source"] == LP.THS
        # 同一天的炸板池跟着用同花顺,不去问东财
        n = len(w.em_calls)
        zb = LP.get("zb", "2026-12-09")
        assert zb.source == LP.THS and zb.final and len(w.em_calls) == n

    def test_ths_rows_refuse_partial_or_foreign_lists(self, w):
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-08"), _ths("600002", "2026-12-08")]
        with pytest.raises(RuntimeError, match="不是这一天"):
            LP.ths_rows("zt", "20261209")
        w.ths[("limit_up_pool", "20261209")] = [{**_ths("600001", "2026-12-09"), "first_limit_up_time": "", "last_limit_up_time": "0"}]
        with pytest.raises(RuntimeError, match="不是这一天"):
            LP.ths_rows("zt", "20261209")
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09"), _ths("600001", "2026-12-09")]
        with pytest.raises(RuntimeError, match="重复"):
            LP.ths_rows("zt", "20261209")
        big = [_ths(f"6{i:05d}", "2026-12-09") for i in range(450)]
        w.ths[("limit_up_pool", "20261209")] = big
        assert len(LP.ths_rows("zt", "20261209")) == 450, "翻页取全"

    @pytest.mark.parametrize("kind,api", [("zt", "limit_up_pool"), ("zb", "open_limit_pool")])
    def test_just_sealed_row_with_unfilled_times_is_kept(self, w, kind, api):
        """刚封板的那一行头十几秒封板时间还是空的(为保险,0、别的日子一样):这一行照收,对不上的时间当没有;
        原来一行对不上整份不收,东财没取到时盘中池子跟着没有。"""
        w.ths[(api, "20261209")] = [_ths("600001", "2026-12-09"),
                                    {**_ths("600002", "2026-12-09"), "first_limit_up_time": "", "last_limit_up_time": None},
                                    {**_ths("600003", "2026-12-09"), "first_limit_up_time": _ts("2026-12-08", "14:55:00")},
                                    {**_ths("600004", "2026-12-09"), "first_limit_up_time": "0"}]
        rows = {r["code"]: r for r in LP.ths_rows(kind, "20261209")}
        assert list(rows) == ["600001", "600002", "600003", "600004"]
        assert rows["600001"]["first_limit_up_time"] == _ts("2026-12-09", "09:31:00")
        assert rows["600002"]["first_limit_up_time"] is None and rows["600002"]["last_limit_up_time"] is None
        assert rows["600003"]["first_limit_up_time"] is None, "别的日子的时刻不读成这一天的"
        assert rows["600003"]["last_limit_up_time"] == _ts("2026-12-09", "09:45:00")
        assert LP._ths_em_row(kind, rows["600003"])["fbt"] is None and LP._ths_em_row(kind, rows["600001"])["fbt"] == 93100


# ---------------------------------------------------------------- 昨日涨停池本机推算
class TestLocalYesterday:
    def test_today_uses_live_quotes_and_drops_suspended(self, w, monkeypatch):
        w.now = datetime(2026, 12, 9, 10, 30, tzinfo=TZ)
        w.em[("getTopicZTPool", "20261208")] = [_em_zt("600001", 2), _em_zt("600002"), _em_zt("600003")]
        w.ths[("limit_up_pool", "20261208")] = [_ths(c, "2026-12-08") for c in ("600001", "600002", "600003")]
        LP.get("zt", "2026-12-08")
        w.em[("getYesterdayZTPool", "20261209")] = RuntimeError("东财挂了")
        from sources import tencent

        def quotes(codes):
            q = {"600001": {"price": 12.1, "change_pct": 10.0, "turnover_pct": 5.0, "amplitude_pct": 8.0, "quote_time": "20261209103000"},
                 "600002": {"price": 9.5, "change_pct": -4.5, "turnover_pct": 6.0, "amplitude_pct": 7.0, "quote_time": "20261209103000"},
                 "600003": {"price": 11.0, "change_pct": 0.0, "turnover_pct": 0.0, "amplitude_pct": 0.0, "quote_time": "20261208150000"}}
            return {c: q[c] for c in codes if c in q}

        monkeypatch.setattr(tencent, "tencent_quotes", quotes)
        pool = LP.get("yzt", "2026-12-09")
        assert pool.source == LP.LOCAL and not pool.complete and _codes(pool) == ["600001", "600002"], "停牌(行情停在前一天)的不算"
        r = {x["c"]: x for x in pool.rows}["600001"]
        assert r["zdp"] == 10.0 and r["ylbc"] == 2 and r["p"] == 12100 and r["ztp"] is None
        rows = S.settled_pool("2026-12-09")
        assert rows and {x["code"]: x["prev_boards"] for x in rows} == {"600001": 2, "600002": 1}


    def test_beyond_retention_local_is_final_when_quotes_cover(self, w, monkeypatch):
        """东财过了保留期:昨日涨停池按上一交易日定稿的涨停名单 + 通达信盘后包本机算,取齐了就定稿、写明来源。"""
        w.now = datetime(2027, 2, 20, 18, 0, tzinfo=TZ)
        for d in ("2026-12-07", "2026-12-08"):
            w.ths[("limit_up_pool", d.replace("-", ""))] = [_ths("600001", d), _ths("600002", d)]
        from sources import shortline_tdx_history as T
        monkeypatch.setattr(T, "_full", lambda day: {"600001": {"ret": 10.0}, "600002": {"ret": -3.0}} if day == "2026-12-09" else {})
        pool = LP.get("yzt", "2026-12-09")
        assert pool.source == LP.LOCAL and pool.final and pool.complete and _codes(pool) == ["600001", "600002"]
        assert _saved("yzt", "20261209")["source"] == LP.LOCAL and "p" in pool.missing_fields
        assert pool.notes[0] == "东财只保留最近一个月左右,这一天已经取不到,用的本机推算"


# ---------------------------------------------------------------- 一份读数里各池子范围要一样
class TestScope:
    def _endpoint(self, monkeypatch):
        """一个读两天涨停池的端点(像晋级率):前一天过了东财保留期按同花顺定稿(不含北交所),这一天是东财的(含北交所)。"""
        import sys
        import types
        from sources.mappers import ev, out
        pkg, mod = types.ModuleType("fakeep"), types.ModuleType("fakeep.mix")
        mod.mix = lambda date: {"prev": [r["code"] for r in S.pool("zt", "2026-12-15")], "today": [r["code"] for r in S.pool("zt", date)]}
        mod.mapper = lambda result, ctx: out([ev(ctx, "today_count", len(result["today"]), "只", "2026-12-16", currency="n/a"),
                                              ev(ctx, "prev_count", len(result["prev"]), "只", "2026-12-15", currency="n/a")], extra={"today": result["today"]})
        monkeypatch.setitem(sys.modules, "fakeep", pkg)
        monkeypatch.setitem(sys.modules, "fakeep.mix", mod)
        return {"_by_id": {"mix": {"id": "mix", "module": "fakeep.mix", "function": "mix", "mapper": "mapper", "mapper_module": "fakeep.mix",
                                   "source": "eastmoney", "symbol_kind": "none"}}}

    def test_mixed_scope_is_recomputed_without_bse(self, w, monkeypatch, tmp_path):
        monkeypatch.setattr(S, "open_days_between", lambda a, b: [d for d in DAYS + ["2026-12-15", "2026-12-16"] if S.iso(a) <= d <= S.iso(b)])
        monkeypatch.setattr(S, "prev_trade_date", lambda d: max((x for x in DAYS + ["2026-12-15", "2026-12-16"] if x < S.iso(d)), default=None))
        w.now = datetime(2026, 12, 29, 18, 0, tzinfo=TZ)
        w.ths[("limit_up_pool", "20261215")] = [_ths("600001", "2026-12-15")]
        w.em[("getTopicZTPool", "20261216")] = [_em_zt("600001", 2), _em_zt("920001")]
        w.ths[("limit_up_pool", "20261216")] = [_ths("600001", "2026-12-16")]
        res = FE.run_request("mix", "MARKET", json.dumps({"date": "2026-12-16"}), str(tmp_path), registry=self._endpoint(monkeypatch))
        assert res["status"] == "ok", res["errors"]
        assert res["extra"]["today"] == ["600001"], "这一天的东财名单里北交所那只去掉,和前一天同花顺的同一个范围"
        assert "ths" in res["used_sources"] and any("北交所" in n for n in res["extra"]["pool_notes"])
        assert any("同花顺" in n and "2026-12-15" in n for n in res["extra"]["pool_notes"]), "按同花顺定稿的那天写明来源"

    def test_ths_fallback_is_partial_and_named(self, w, tmp_path):
        w.now = datetime(2026, 12, 9, 10, 30, tzinfo=TZ)
        w.em[("getTopicZTPool", "20261208")] = [_em_zt("600001")]
        w.ths[("limit_up_pool", "20261208")] = [_ths("600001", "2026-12-08")]
        LP.get("zt", "2026-12-08")
        LP._CACHE.clear()
        w.em[("getTopicZTPool", "20261209")] = RuntimeError("东财挂了")
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09"), _ths("600002", "2026-12-09")]
        res = FE.run_request("em_zt_pool", "MARKET", json.dumps({"date": "20261209"}), str(tmp_path))
        assert res["status"] == "partial" and "ths" in res["used_sources"]
        gap = [m for m in res["missing"] if m["field"] == "zt_pool"]
        assert gap and "东财没取到" in gap[0]["reason"] and "同花顺" in gap[0]["reason"]
        notes = {e["note"] for e in res["evidence"] if e.get("record_key") == "600002"}
        assert notes and all(n.startswith("600002 股600002 行业缺") and "来源 同花顺" in n for n in notes)
        attempts = {(a["source"], a["outcome"]) for a in res["extra"]["source_attempts"]}
        assert {(LP.EM, "broken"), (LP.THS, "ok")} <= attempts
        assert res["extra"]["fallback_notes"] == ["2026-12-09 涨停池:东财没取到:东财挂了,用的同花顺(只有沪深,不含北交所)"], "页面更新时间那里的一句"

    def test_single_scope_is_left_alone(self, w, tmp_path):
        w.em[("getTopicZTPool", "20261209")] = [_em_zt("600001"), _em_zt("920001")]
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09")]
        res = FE.run_request("em_zt_pool", "MARKET", json.dumps({"date": "20261209"}), str(tmp_path))
        assert res["status"] == "ok" and {e["record_key"] for e in res["evidence"] if e["field"] == "pool_change_pct"} == {"600001", "920001"}
        assert "pool_notes" not in res["extra"] and "fallback_notes" not in res["extra"] and res["used_sources"] == ["eastmoney"]


# ---------------------------------------------------------------- 读数:候补缺的列写缺,不当 0
class TestReadingsOnFallback:
    def _fallback_day(self, w):
        """12-09 盘中东财挂了:涨停 / 炸板 / 跌停池都用同花顺(没有开板次数、行业、连续跌停天数)。"""
        w.now = datetime(2026, 12, 9, 10, 30, tzinfo=TZ)
        w.em[("getTopicZTPool", "20261208")] = [_em_zt("600001", 2), _em_zt("600002")]
        w.ths[("limit_up_pool", "20261208")] = [_ths("600001", "2026-12-08"), _ths("600002", "2026-12-08")]
        LP.get("zt", "2026-12-08")
        for api in ("getTopicZTPool", "getTopicZBPool", "getTopicDTPool"):
            w.em[(api, "20261209")] = RuntimeError("东财挂了")
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09"), _ths("600003", "2026-12-09")]
        w.ths[("open_limit_pool", "20261209")] = [_ths("600002", "2026-12-09")]
        w.ths[("lower_limit_pool", "20261209")] = [{**_ths("600009", "2026-12-09"), "first_limit_up_time": None, "last_limit_up_time": None,
                                                    "change_rate": -10.0}]

    def test_seal_quality_and_sector_groups_say_missing(self, w):
        from sources import shortline_facts as F
        self._fallback_day(w)
        sq = F.seal_quality("2026-12-09")
        assert sq["available"] and sq["total"] == 2 and sq["never_broken"] is None and sq["avg_broken_times"] is None
        assert "没有开板次数" in sq["lacks"]["seal_never_broken"] and sq["late_seal"] == 0 and sq["broken_pool"] == 1
        th = F.theme_structure("2026-12-09")
        assert th["themes"] == [] and th["theme_count"] is None and "没有行业" in th["lacks"]["themes"]
        assert sum(s["count"] for s in th["timeline"]) == 2, "按首封时间的分布照出"

    def test_events_do_not_invent_counts(self, w):
        from sources import shortline_facts as F
        self._fallback_day(w)
        ev = F.event_ledger("2026-12-09")
        notes = {e["tag"]: e["note"] for e in ev["events"]}
        assert notes["最高标"] == "今日最高 3 板"
        assert "炸板" in notes or "连板断板" in notes
        assert all("0 次" not in n and "1 天" not in n for n in notes.values()), notes
        assert notes.get("跌停", "跌停").startswith("跌停")
        assert set(ev["lacks"]) == {"event_reopened", "event_theme_first"}

    def test_by_board_drops_bse_with_a_note(self, w):
        from sources import shortline_facts as F
        self._fallback_day(w)
        bb = F.by_board("2026-12-09")
        assert "北交所" not in bb["boards"] and "不含北交所" in bb["note"] and bb["lacks"]["board_bse"]

    def test_mapper_turns_lacks_into_gaps(self, w, tmp_path):
        self._fallback_day(w)
        w.em[("getYesterdayZTPool", "20261209")] = [{"c": "600001", "n": "甲", "p": 12100, "zdp": 10.0, "hs": 2.0, "ylbc": 2, "yfbt": 93000, "ztp": 12100},
                                                     {"c": "600002", "n": "乙", "p": 10000, "zdp": -2.0, "hs": 2.0, "ylbc": 1, "yfbt": 93000, "ztp": 11000}]
        res = FE.run_request("cn_shortline_facts", "MARKET", json.dumps({"date": "2026-12-09"}), str(tmp_path))
        gaps = {m["field"]: m["reason"] for m in res["missing"]}
        assert res["status"] == "partial"
        assert "没有开板次数" in gaps["seal_never_broken"] and "没有行业" in gaps["themes"]
        fields = {e["field"] for e in res["evidence"]}
        assert "seal_total" in fields and "seal_never_broken" not in fields and "seal_avg_broken_times" not in fields


class TestSuspendedRows:
    """东财把停牌的票留在当天池子里(2026-12-22 的 603360:涨跌幅 -100、成交额 0、没有封板时间)。"""

    @staticmethod
    def _halted(code: str) -> dict:
        return {**_em_zt(code, 2), "zdp": -100.0, "amount": 0, "hs": 0.0, "fbt": 0, "lbt": 0, "fund": 0}

    def test_dropped_from_the_list_and_remembered(self, w):
        w.em[("getTopicZTPool", "20261209")] = [_em_zt("600001"), self._halted("603360")]
        w.ths[("limit_up_pool", "20261209")] = [_ths("600001", "2026-12-09")]
        pool = LP.get("zt", "2026-12-09")
        assert _codes(pool) == ["600001"] and pool.suspended == ("603360",)
        assert pool.final and pool.checked["result"] == "ok", "去掉停牌的以后和同花顺一致"
        assert LP.suspended_on("2026-12-09") == {"603360"}
        LP._CACHE.clear()
        again = LP.get("zt", "2026-12-09")
        assert again.how == "day_pool" and again.suspended == ("603360",), "定稿里记着是谁停牌"

    def test_old_saved_pool_is_cleaned_on_read(self, w):
        path = em.day_pool_file("getTopicZTPool", "20261209")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"version": 3, "endpoint": "getTopicZTPool", "date": "20261209", "source": LP.EM, "pool": [_em_zt("600001"), self._halted("603360")]}, f)
        pool = LP.read_saved("zt", "20261209")
        assert pool is not None and _codes(pool) == ["600001"] and pool.suspended == ("603360",)

    def test_missing_from_yesterday_pool_is_checked_against_todays_quote(self, w, monkeypatch):
        """盘中东财的昨日涨停池不给停牌的那一行:看腾讯报价,没成交、价格是昨收才算;有成交的、报价停在前一天的、没取到的都不猜。"""
        from sources import tencent
        w.now = datetime(2026, 12, 9, 10, 30, tzinfo=TZ)
        quotes = {"603360": {"is_stale": True, "quote_time": "20261209103000"}, "600002": {"is_stale": False, "quote_time": "20261209103000"},
                  "600003": {"is_stale": True, "quote_time": "20261208150000"}}
        monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: quotes[c] for c in codes if c in quotes})
        assert LP.suspended_on("2026-12-09", ["603360", "600002", "600003", "600004"]) == {"603360"}

        def boom(codes):
            raise RuntimeError("连不上")
        monkeypatch.setattr(tencent, "tencent_quotes", boom)
        assert LP.suspended_on("2026-12-09", ["603360"]) == frozenset()
        w.now = datetime(2026, 12, 9, 9, 26, tzinfo=TZ)
        monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: quotes[c] for c in codes})
        assert LP.suspended_on("2026-12-09", ["603360"]) == frozenset(), "没开盘谁都没成交,不判"

    def test_past_day_uses_the_final_yesterday_pool(self, w):
        w.em[("getTopicZTPool", "20261208")] = [_em_zt("600001"), _em_zt("603360")]
        w.ths[("limit_up_pool", "20261208")] = [_ths("600001", "2026-12-08"), _ths("603360", "2026-12-08")]
        w.em[("getYesterdayZTPool", "20261209")] = [{"c": "600001", "n": "甲", "p": 11000, "zdp": 1.0, "amount": 1e8, "ylbc": 1, "yfbt": 93000}]
        w.now = datetime(2026, 12, 10, 10, 0, tzinfo=TZ)
        assert LP.get("yzt", "2026-12-09").final
        assert LP.suspended_on("2026-12-09", ["603360"]) == {"603360"}

    def test_real_rows_are_never_dropped(self, w):
        rows = [_em_zt("600001"), {**_em_zt("600002"), "zdp": -20.0}, {**_em_zt("600003"), "zdp": None, "amount": None}, {**_em_zt("600004"), "amount": 0}]
        assert LP._drop_suspended(rows) == (rows, ())


class TestOldSavedPools:
    """2026-12-25 以前按老办法存下的东财名单(第 2 版):存坏的那几份也并了进来,可能混着拼错的行。用到时重取,东财不给了的留着原来那份。"""

    D8, DAY = "20261207", "2026-12-07"
    CHECKED = {"by": LP.THS, "result": "ok", "at": "2026-12-07T17:05:00+08:00"}

    def _put(self, kind: str, rows: list, **over) -> None:
        path = em.day_pool_file(LP.KINDS[kind].em_endpoint, self.D8)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        doc = {"version": 2, "endpoint": LP.KINDS[kind].em_endpoint, "date": self.D8, "saved_at": "2026-12-07T17:05:00+08:00", "source": LP.EM,
               "scope": "all", "missing_fields": [], "checked": self.CHECKED, "pool": rows, **over}
        with open(path, "w", encoding="utf-8") as f:
            json.dump(doc, f)

    @staticmethod
    def _fixed() -> list[str]:
        root = os.path.join(em.day_pool_dir(), "fixed")
        return sorted(os.listdir(root)) if os.path.isdir(root) else []

    def test_wrong_rows_are_replaced_and_the_days_that_use_them_are_noted(self, w):
        good = [_em_zt("600001"), _em_zt("600002")]
        self._put("zt", [*good, {**good[0], "c": "000847"}])
        w.em[("getTopicZTPool", self.D8)] = good
        w.ths[("limit_up_pool", self.D8)] = [_ths(r["c"], self.DAY) for r in good]
        pool = LP.get("zt", self.DAY)
        assert pool.final and pool.rows == good
        doc = _saved("zt", self.D8)
        assert doc["version"] == 3 and doc["pool"] == good and doc["checked"]["result"] == "ok" and doc["saved_at"] > "2026-12-09"
        assert self._fixed() == ["20261207", "20261208", "20261209"], "后两个交易日用到这天的名单,一起重算"
        n = len(w.em_calls)
        _forget()
        assert LP.get("zt", self.DAY).how == "day_pool" and len(w.em_calls) == n, "换过以后直接读"

    def test_days_after_today_are_not_noted(self, w):
        w.now = datetime(2026, 12, 7, 20, 0, tzinfo=TZ)
        self._put("zt", [_em_zt("600001"), _em_zt("000847")])
        w.em[("getTopicZTPool", self.D8)] = [_em_zt("600001")]
        w.ths[("limit_up_pool", self.D8)] = [_ths("600001", self.DAY)]
        assert LP.get("zt", self.DAY).final and self._fixed() == ["20261207"]

    def test_same_readings_keep_the_old_check(self, w):
        """名单上的票没变:当时核对过的照旧算数,不再问同花顺。东财事后更正的股本、改的行业不算读数变了。"""
        self._put("zt", [_em_zt("600001"), _em_zt("600002")])
        w.em[("getTopicZTPool", self.D8)] = [_em_zt("600001"), {**_em_zt("600002"), "ltsz": 5.1e9, "hs": 2.9, "hybk": "乙"}]
        w.ths[("limit_up_pool", self.D8)] = RuntimeError("同花顺挂了")
        pool = LP.get("zt", self.DAY)
        assert pool.final and pool.checked == self.CHECKED and not pool.notes and w.ths_calls == []
        assert _saved("zt", self.D8)["version"] == 3 and _saved("zt", self.D8)["pool"][1]["hybk"] == "乙"
        assert self._fixed() == []

    def test_day_eastmoney_no_longer_serves_keeps_what_was_saved(self, w):
        """过了保留期,东财几张池子都回空的、不报错:原来存的留着用,尤其不能把炸板、跌停换成「0 只」。"""
        w.now = datetime(2026, 12, 28, 20, 0, tzinfo=TZ)
        zt, zb, dt = [_em_zt("600001"), {**_em_zt("600001"), "c": "000847"}], [_em_zb("600002")], [_em_zt("600003")]
        for kind, rows in (("zt", zt), ("zb", zb), ("dt", dt)):
            self._put(kind, rows)
        for kind, rows in (("dt", dt), ("zb", zb), ("zt", zt)):
            pool = LP.get(kind, self.DAY)
            assert pool.final and pool.complete and pool.rows == rows, kind
            doc = _saved(kind, self.D8)
            assert doc["version"] == 3 and doc["pool"] == rows and doc["saved_at"] == "2026-12-07T17:05:00+08:00", kind
        assert any("拼错" in n and "600001 和 000847" in n for n in _saved("zt", self.D8)["notes"]) and "notes" not in _saved("zb", self.D8)
        assert self._fixed() == [] and w.ths_calls == []
        n = len(w.em_calls)
        _forget()
        assert LP.get("zb", self.DAY).how == "day_pool" and len(w.em_calls) == n, "定下来以后不再问"

    @pytest.mark.parametrize("reply, cools", [(RuntimeError("连不上"), True), ([_em_zt("600001"), _em_zt("600001")], False)])
    def test_miss_uses_the_old_copy_and_asks_again(self, w, reply, cools):
        self._put("zt", [_em_zt("600001"), _em_zt("000847")])
        w.em[("getTopicZTPool", self.D8)] = reply
        pool = LP.get("zt", self.DAY)
        assert pool.how == "old_rule" and pool.final and _codes(pool) == ["000847", "600001"], "比候补齐全,先用着"
        assert _saved("zt", self.D8)["version"] == 2 and bool(LP.cooling(LP.EM)) is cools
        w.em[("getTopicZTPool", self.D8)] = [_em_zt("600001")]
        w.ths[("limit_up_pool", self.D8)] = [_ths("600001", self.DAY)]
        assert LP.cached("zt", self.DAY) is pool, "一次取数里各处读同一份"
        _forget()
        assert _codes(LP.get("zt", self.DAY)) == ["600001"]

    def test_first_version_has_no_source_and_was_never_checked(self, w):
        self._put("zt", [_em_zt("600001")], version=1)
        path = em.day_pool_file("getTopicZTPool", self.D8)
        doc = json.load(open(path, encoding="utf-8"))
        for f in ("source", "scope", "missing_fields", "checked"):
            doc.pop(f)
        json.dump(doc, open(path, "w", encoding="utf-8"))
        w.em[("getTopicZTPool", self.D8)] = [_em_zt("600001")]
        w.ths[("limit_up_pool", self.D8)] = [_ths("600001", self.DAY)]
        pool = LP.get("zt", self.DAY)
        assert pool.final and pool.checked["result"] == "ok" and self._fixed() == []

    @pytest.mark.parametrize("source", [LP.THS, LP.LOCAL])
    def test_other_sources_are_left_alone(self, w, source):
        self._put("zt", [_em_zt("600001")], source=source)
        assert LP.get("zt", self.DAY).how == "day_pool" and w.em_calls == []


def test_empty_zb_of_a_day_eastmoney_no_longer_serves_is_not_zero(w):
    """涨停池当时存了、炸板池没存,过了保留期再来取:东财回空的不是「0 家炸板」,改用同花顺。"""
    w.em[("getTopicZTPool", "20261207")] = [_em_zt("600001")]
    w.ths[("limit_up_pool", "20261207")] = [_ths("600001", "2026-12-07")]
    assert LP.get("zt", "2026-12-07").final
    w.now = datetime(2026, 12, 28, 20, 0, tzinfo=TZ)
    w.em[("getTopicZTPool", "20261207")] = []
    w.ths[("open_limit_pool", "20261207")] = [_ths("600002", "2026-12-07")]
    _forget()
    zb = LP.get("zb", "2026-12-07")
    assert zb.source == LP.THS and _codes(zb) == ["600002"]


def test_a_day_without_any_limit_down_is_really_zero(w):
    """东财还给这一天的涨停名单:跌停池空的就是一只都没有。"""
    w.em[("getTopicZTPool", "20261207")] = [_em_zt("600001")]
    w.ths[("limit_up_pool", "20261207")] = [_ths("600001", "2026-12-07")]
    dt = LP.get("dt", "2026-12-07")
    assert dt.final and dt.rows == [] and dt.source == LP.EM and _saved("dt", "20261207")["pool"] == []
