"""涨停 / 炸板 / 跌停 / 昨日涨停四个池子:东财为主,同花顺核对和候补,昨日涨停池东财没取到时本机推算。

所有读这几个池子的地方(短线读数、复盘各面板、盯盘、东财池子端点)都经 `get(kind, date)` 拿同一份名单。
行一律是东财原文的字段口径(c 代码 / n 名称 / p 价格×1000 / zdp 涨跌幅 / hs 换手 / ltsz 流通市值 / fund 封单 /
fbt 首封 / lbt 最后封板 / zbc 开板次数 / lbc 连板数 / hybk 行业 / zttj 几天几板 …);候补来源没有的字段值是 None,
`Pool.missing_fields` 列出来,读的人写「缺」,不补 0、不拿别家补。

路由(取数路由表的七条规矩在这里落地):
- 主用东财 push2ex:往日的几台服务器逐行核对,当天收盘后取 3 份合起来(eastmoney.fetch_pool);定稿(17:00 起,往日一律)前和同花顺的沪深名单逐只核对:
  同花顺有、东财没有 = 东财这份不全,不存定稿、标「不全」,10 分钟后再取再核对(期间各处读同一份,写进 pending/);
  同花顺没取到 = 还没核对,等到下一个交易日 9:00 再按「未核对」定稿;核对一致(或东财只是多了几只)就存定稿。
  昨日涨停池不找同花顺:和上一交易日定稿的涨停名单比(停牌的不算缺)。
- 东财没取到(连不上、业务错误、在冷却里):涨停 / 炸板 / 跌停池改用同花顺,只有沪深(不含北交所),
  连板数按上一交易日定稿的涨停名单往下数;同花顺口径对不上东财的列(开板次数、几天几板)和它没有的列(行业、成交额)写缺。
  候补的结果「不齐」:不存定稿,东财恢复后重新取。
- 昨日涨停池东财没取到:上一交易日定稿的涨停名单 + 这一天的行情(今天用腾讯实时行情,往日用通达信盘后包)本机算。
- 东财只保留最近一个月左右(更早的日子回空名单、不报错):过了保留期的往日改用同花顺并按同花顺定稿,标明来源。
- 2026-12-25 以前存下的东财定稿没有核对过,可能混着东财存坏的行(见 _old_rule):用到时重取一遍,读数和原来不一样的
  那天记进 fixed/,编排器(pool_recheck.ts)把那几天的复盘重算。东财已经不给的老日子,留着原来那份用。
- 冷却:东财坏了先歇 1 分钟再问,歇完还坏才歇 5 分钟,歇着的时候直接走候补(编排器 source_fallback.ts 记在
  <数据根>/shortline/source-status.json,本进程里也记一份)。每次尝试经 `note_source` 进信封,后台「数据源」一栏和来源健康按它记。

逐只比对的依据(2026-11-20 ~ 12-16 共 19 个交易日,东财定稿 vs 同花顺):涨停 / 炸板 / 跌停的沪深名单逐日一致
(炸板池有 2 天东财多 1 只);首封时间 1667/1671 一致(其余差几秒);封单金额 1669/1671 差 2% 以内;流通市值、换手率、
价格、涨跌幅全部一致;连板数按前一天定稿名单推 1524/1526 一致;开板次数 334/1671、几天几板 79/1671 对不上。
盘中(2026-12-17 09:24–10:05,两家每 10 秒各取一次):新出现的 59 只里 56 只同花顺晚 11 秒以内、2 只晚 20 秒,
所以盘中东财没取到也用同花顺顶上;封板不到 10 秒就开板的票,同花顺的涨停名单里没有、炸板名单里和东财同时有。
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import TZ_SH, UA, _lock_em_file, _unlock_em_file, atomic_write_json  # noqa: E402
from shared_throttle import throttle_dir  # noqa: E402
from sources import eastmoney as em  # noqa: E402
from sources._http import DataNotAvailable, aside, current_capture, http_json, note_source  # noqa: E402

EM, THS, LOCAL = "em_push2ex", "ths", "local"
IFACE = "limit_pools"
SOURCE_LABEL = {EM: "东财", THS: "同花顺", LOCAL: "本机推算"}


@dataclass(frozen=True)
class Kind:
    key: str
    em_endpoint: str
    em_sort: str
    ths_path: Optional[str]
    label: str


KINDS: dict[str, Kind] = {
    "zt": Kind("zt", "getTopicZTPool", "fbt:asc", "limit_up_pool", "涨停池"),
    "zb": Kind("zb", "getTopicZBPool", "fbt:asc", "open_limit_pool", "炸板池"),
    "dt": Kind("dt", "getTopicDTPool", "fund:asc", "lower_limit_pool", "跌停池"),
    "yzt": Kind("yzt", "getYesterdayZTPool", "zs:desc", None, "昨日涨停池"),
}
BY_ENDPOINT = {k.em_endpoint: k for k in KINDS.values()}

# 东财原文缺这些列就整池不用(当东财坏了,改用候补):上游格式可能变了。缺开板次数会被算成「一次没炸过」、
# 缺连板数会被算成首板(10-11 实测这几列都在)
EM_REQUIRED: dict[str, tuple[str, ...]] = {"zt": ("zbc", "lbc"), "zb": ("zbc",), "dt": (), "yzt": ("ylbc",)}

# 候补行缺的字段(东财原文字段名)。见模块说明里的逐只比对。
THS_MISSING: dict[str, tuple[str, ...]] = {
    "zt": ("amount", "hybk", "zbc", "zttj"),
    "zb": ("hybk", "zbc", "zttj", "ztp", "zf", "zs"),
    "dt": ("hybk", "fund", "lbt", "days", "oc", "fba", "pe"),
}
FIELD_LABEL = {"amount": "成交额", "hybk": "行业", "zbc": "开板次数", "zttj": "几天几板", "ztp": "涨停价", "zf": "振幅", "zs": "涨速",
               "fund": "封单金额", "lbt": "最后封板时间", "days": "连续跌停天数", "oc": "开板次数", "fba": "板上成交额", "pe": "市盈率",
               "lbc": "连板数", "hs": "换手率", "ylbc": "昨日连板数", "yfbt": "昨日最后封板时间"}

FIRST_COOLDOWN_S = 60          # 第一次坏先歇这么久,歇完再试还坏才歇 COOLDOWN_S(和编排器 source_fallback.ts 同一条规则、同两个数)
COOLDOWN_S = 5 * 60
RECHECK_S = 10 * 60            # 核对对不上:隔这么久再取再核对
RETENTION_GUARD_DAYS = 14      # 东财对这么多个自然日以前的交易日回空涨停池,才当是过了保留期(近的回空当它出错)
EM_SURELY_GONE_DAYS = 45       # 这么多个自然日以前的不再去问东财(2026-10 实测保留 29 天,12 月只剩 20 多天)
CHECK_DEADLINE_HM = "09:00"    # 同花顺一直没取到:到下一个交易日这个时刻按「未核对」定稿
LOCAL_MIN_COVER = 0.9          # 本机推算昨日涨停池:行情至少取到上一交易日涨停名单的这么多(其余多是停牌)才算取齐
_DAY_POOL_VERSION = 3          # 3 = 东财存坏的行不收了;1、2 的东财名单里可能混着拼错的行(见 _old_rule),候补和本机推算的没变
_THS_URL = "https://data.10jqka.com.cn/dataapi/limit_up/"
_THS_FIELDS = "199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004"
_THS_PAGE = 200
_THS_PAGES = 20


@dataclass
class Pool:
    """某天某一池的名单。complete=False:不全或不齐(候补、核对对不上、还没核对),不能当定稿。"""
    kind: str
    date: str
    rows: list[dict]
    source: str
    final: bool = False
    complete: bool = True
    scope: str = "all"                     # all = 沪深北;hs = 沪深(不含北交所)
    missing_fields: tuple[str, ...] = ()
    notes: list[str] = field(default_factory=list)
    checked: Optional[dict] = None         # 定稿前的核对结果 {by, result, at, …}
    saved_at: Optional[str] = None
    how: str = "once"                      # once / merged / day_pool / pending / fallback / local / old_rule(见 _old_rule)
    suspended: tuple[str, ...] = ()        # 这一天停牌、东财却留在名单里的(已经从 rows 去掉,见 _drop_suspended)

    def meta(self) -> dict:
        m: dict[str, Any] = {"endpoint": KINDS[self.kind].em_endpoint, "date": self.date, "source": self.source, "how": self.how,
                             "final": self.final, "complete": self.complete, "scope": self.scope, "missing_fields": list(self.missing_fields)}
        if self.suspended:
            m["suspended"] = list(self.suspended)
        if self.notes:
            m["notes"] = self.notes
        if self.checked:
            m["checked"] = self.checked
        if self.saved_at:
            m["saved_at"] = self.saved_at
        return m


# ---------------------------------------------------------------- 小工具
def _now() -> datetime:
    return em._now_sh()


def compact(day: Any) -> str:
    return str(day).replace("-", "")[:8]


def iso(d8: str) -> str:
    return f"{d8[:4]}-{d8[4:6]}-{d8[6:8]}"


def is_bse(code: Any) -> bool:
    return str(code).zfill(6).startswith(("43", "83", "87", "88", "92"))


def _hms(ts: Any) -> Optional[int]:
    """同花顺的 unix 秒 → 北京时间 HHMMSS 整数(东财 fbt / lbt 的写法);没有或不合法 = None。"""
    try:
        t = int(float(ts))
    except (TypeError, ValueError):
        return None
    if t <= 0:
        return None
    return int(datetime.fromtimestamp(t, TZ_SH).strftime("%H%M%S"))


def _day_of(ts: Any) -> Optional[str]:
    try:
        return datetime.fromtimestamp(int(float(ts)), TZ_SH).strftime("%Y%m%d")
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def _num(v: Any) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def _S():
    from sources import shortline as S   # 延迟导入:shortline 也导入本模块
    return S


def _next_trade_day(d8: str) -> Optional[str]:
    S = _S()
    start = datetime.strptime(d8, "%Y%m%d")
    try:
        days = S.open_days_between((start + timedelta(days=1)).strftime("%Y-%m-%d"), (start + timedelta(days=20)).strftime("%Y-%m-%d"))
    except Exception:  # noqa: BLE001  深交所还没发布下个月的日历
        return None
    return compact(days[0]) if days else None


def _prev_trade_day(d8: str) -> Optional[str]:
    try:
        p = _S().prev_trade_date(iso(d8))
    except Exception:  # noqa: BLE001
        return None
    return compact(p) if p else None


def _drop_suspended(rows: list) -> tuple[list[dict], tuple[str, ...]]:
    """去掉这一天停牌、东财却留在池子里的票 → (名单, 停牌的代码)。
    🔴 停牌的票东财偶尔照旧留在当天的池子里:涨跌幅 -100、成交额 0、没有封板时间(2026-12-22 的 603360,涨停池、昨日涨停池都有,
    同花顺没有)。不去掉的话涨停家数多算一只、昨日涨停股的平均涨跌幅被 -100% 拉下来、第二天的天梯还当它「没接上」。
    价格不可能跌 100%,所以只认「-100 且没有成交」这个组合,不会误伤真的在交易的票。"""
    keep: list[dict] = []
    gone: list[str] = []
    for p in rows:
        zdp = _num(p.get("zdp")) if isinstance(p, dict) else None
        if zdp is not None and zdp <= -99.99 and not _num(p.get("amount")):
            gone.append(str(p.get("c") or "").zfill(6))
        else:
            keep.append(p)
    return keep, tuple(gone)


# ---------------------------------------------------------------- 冷却(各进程共用一份 + 本进程)
_DOWN: dict[str, float] = {}


def _wall() -> float:
    """冷却、再核对都按北京时间这一个钟(测试替换 em._now_sh 就能走时间)。"""
    return _now().timestamp()


def _status_file() -> str:
    return os.path.join(os.path.dirname(em.day_pool_dir()), "source-status.json")


def _shared_until(source: str) -> Optional[float]:
    """编排器记的:这个来源的池子接口最近一次坏了、歇到几点(可能已经过了);最近一次取到了、没坏过、读不了 = None。"""
    try:
        with open(_status_file(), "rb") as f:
            rows = (json.loads(f.read()) or {}).get("rows") or []
    except (OSError, ValueError, AttributeError):
        return None
    for r in rows:
        if not isinstance(r, dict) or r.get("source") != source or r.get("iface") != IFACE or r.get("ok") is not False:
            continue
        try:
            return datetime.fromisoformat(str(r.get("cool_until")).replace("Z", "+00:00")).timestamp()
        except ValueError:
            continue
    return None


def cooling(source: str) -> Optional[str]:
    """这个来源的池子接口还在冷却里 → 冷却到几点(HH:MM);不在 = None。"""
    now = _wall()
    for until in (_DOWN.get(source), _shared_until(source)):
        # 比最长的冷却还远的不认:电脑的钟走快过、后来校准回来了,照着等就是几小时不去取
        if until is not None and now < until <= now + COOLDOWN_S:
            return datetime.fromtimestamp(until, TZ_SH).strftime("%H:%M")
    return None


def _em_format_problem(kind: str, rows: list) -> Optional[str]:
    for f in EM_REQUIRED[kind]:
        bad = sum(1 for p in rows if isinstance(p, dict) and str(p.get("c") or "").strip().strip("0") and p.get(f) in (None, "", "-"))
        if bad:
            return f"东财{KINDS[kind].label}有 {bad} 行缺「{f}」,上游格式可能变了;不按默认值补"
    return None


def _broken(source: str, why: str) -> None:
    # 上一次也坏了、歇完再试还坏的才歇久一点。看各进程共用的那份:本进程记的可能是早就好了的那次
    was = _shared_until(source)
    _DOWN[source] = _wall() + (COOLDOWN_S if was is not None and was <= _wall() else FIRST_COOLDOWN_S)
    note_source(source, IFACE, "broken", why)


def _ok(source: str) -> None:
    _DOWN.pop(source, None)
    note_source(source, IFACE, "ok")


# ---------------------------------------------------------------- 定稿存档 / 待核对
def _pending_file(endpoint: str, d8: str) -> str:
    return os.path.join(em.day_pool_dir(), "pending", f"{d8}-{endpoint}.json")


def _read_doc(kind: str, d8: str) -> Optional[dict]:
    """存下的那份原样读出来;没有、读不了、对不上 = None。"""
    k = KINDS[kind]
    try:
        with open(em.day_pool_file(k.em_endpoint, d8), "rb") as f:
            doc = json.loads(f.read())
    except (OSError, ValueError):
        return None
    if not isinstance(doc, dict) or doc.get("endpoint") != k.em_endpoint or doc.get("date") != d8 or not isinstance(doc.get("pool"), list):
        return None
    if doc.get("version") == 1:
        doc["source"] = EM   # v1(2026-12-16 以前)只有东财的,没写来源
    return doc if doc.get("version") in (1, 2, _DAY_POOL_VERSION) and doc.get("source") in (EM, THS, LOCAL) else None


def _doc_pool(kind: str, d8: str, doc: dict) -> Pool:
    rows, gone = _drop_suspended(doc["pool"])   # 2026-12-23 以前存的里还留着停牌的
    return Pool(kind, d8, rows, str(doc["source"]), final=True, scope=str(doc.get("scope") or "all"),
                missing_fields=tuple(str(x) for x in doc.get("missing_fields") or []), notes=[str(n) for n in doc.get("notes") or [] if n],
                checked=doc.get("checked") if isinstance(doc.get("checked"), dict) else None, saved_at=doc.get("saved_at"), how="day_pool",
                suspended=tuple(dict.fromkeys([*(str(c) for c in doc.get("suspended") or []), *gone])))


def _by_old_rule(doc: dict) -> bool:
    return doc["source"] == EM and doc["version"] != _DAY_POOL_VERSION


def read_saved(kind: str, d8: str) -> Optional[Pool]:
    """存下的定稿 → Pool;没有、读不了、对不上 = None。按老办法存的东财名单不算定稿,见 _old_rule。"""
    doc = _read_doc(kind, d8)
    return None if doc is None or _by_old_rule(doc) else _doc_pool(kind, d8, doc)


def _old_rule(kind: str, d8: str) -> Optional[Pool]:
    """2026-12-25 以前按老办法存下的东财名单:存坏的那几份去了重就并进来,可能混着拼错的行(见 eastmoney._SETTLED_READS)。
    重取到了就换掉;东财不给这一天了、这次没取到,才用它。"""
    doc = _read_doc(kind, d8)
    if doc is None or not _by_old_rule(doc):
        return None
    pool = _doc_pool(kind, d8, doc)
    pool.how = "old_rule"
    return pool


def _note_fixed(d8: str) -> None:
    """往日的名单换成对的了:在 fixed/ 里按日期记下时刻,编排器(pool_recheck.ts)据此把这几天的复盘重算。
    后两个交易日也记:它们用到前一天、前两天的名单(晋级、昨日涨停、涨停分档)。"""
    root = os.path.join(em.day_pool_dir(), "fixed")
    at, today = _now().isoformat(timespec="seconds"), _now().strftime("%Y%m%d")
    day: Optional[str] = d8
    try:
        os.makedirs(root, exist_ok=True)
        for _ in range(3):
            if not day or day > today:
                break
            with open(os.path.join(root, day), "w", encoding="utf-8") as f:
                f.write(at)
            day = _next_trade_day(day)
    except OSError:
        pass


# 变了也不算原来那份有错的几列:东财事后会改的(流通股本更正、行业改分类),和各台有零头差、哪里都没用到的板上成交额
_REVISED = ("ltsz", "tshare", "hs", "hybk", "pe", "fba")


def _readings(rows: list[dict]) -> dict[str, dict]:
    return {str(p.get("c") or "").zfill(6): {f: v for f, v in p.items() if f not in _REVISED} for p in rows}


def _replace_old(old: Pool, pool: Pool) -> Pool:
    """按老办法存的那份换成刚取到的。名单上的票没变,当时核对过的照旧算数,不再去问同花顺;读数变了的那天记下来。"""
    was, now = _readings(old.rows), _readings(pool.rows)
    if old.checked and was.keys() == now.keys():
        pool.checked, pool.notes = old.checked, [*old.notes]
        _save(pool)
    else:
        pool = _finalize_em(pool)
    if pool.final and was != now:
        _note_fixed(pool.date)
    return pool


def _save(pool: Pool, saved_at: Optional[str] = None) -> None:
    k = KINDS[pool.kind]
    pool.saved_at = saved_at or _now().isoformat(timespec="seconds")
    doc: dict[str, Any] = {"version": _DAY_POOL_VERSION, "endpoint": k.em_endpoint, "date": pool.date, "saved_at": pool.saved_at,
                           "source": pool.source, "scope": pool.scope, "missing_fields": list(pool.missing_fields), "pool": pool.rows}
    if pool.suspended:
        doc["suspended"] = list(pool.suspended)
    if pool.checked:
        doc["checked"] = pool.checked
    if pool.notes:
        doc["notes"] = pool.notes
    try:
        atomic_write_json(em.day_pool_file(k.em_endpoint, pool.date), doc)
    except OSError:
        return
    pool.final = True
    try:
        os.unlink(_pending_file(k.em_endpoint, pool.date))
    except OSError:
        pass


def _read_pending(kind: str, d8: str) -> Optional[dict]:
    try:
        with open(_pending_file(KINDS[kind].em_endpoint, d8), "rb") as f:
            doc = json.loads(f.read())
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) and doc.get("version") == 1 and isinstance(doc.get("pool"), list) else None


def _write_pending(pool: Pool, verdict: str, detail: dict) -> None:
    k = KINDS[pool.kind]
    now = _now()
    old = _read_pending(pool.kind, pool.date) or {}
    doc = {"version": 1, "endpoint": k.em_endpoint, "date": pool.date, "verdict": verdict, "since": old.get("since") or now.isoformat(timespec="seconds"),
           "checked_at": now.isoformat(timespec="seconds"), "retry_after": (now + timedelta(seconds=RECHECK_S)).isoformat(timespec="seconds"),
           "notes": pool.notes, "detail": detail, "pool": pool.rows, "suspended": list(pool.suspended)}
    try:
        atomic_write_json(_pending_file(k.em_endpoint, pool.date), doc)
    except OSError:
        pass


def pending_days() -> list[dict]:
    """还没定稿的池子(核对对不上 / 还没核对),给自检和后台看:[{endpoint, date, verdict, since, checked_at, notes}]。"""
    root = os.path.join(em.day_pool_dir(), "pending")
    out: list[dict] = []
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return out
    for name in names:
        try:
            with open(os.path.join(root, name), "rb") as f:
                doc = json.loads(f.read())
        except (OSError, ValueError):
            continue
        if isinstance(doc, dict):
            out.append({k: doc.get(k) for k in ("endpoint", "date", "verdict", "since", "checked_at", "notes", "detail")})
    return out


# ---------------------------------------------------------------- 同花顺
def ths_rows(kind: str, d8: str) -> list[dict]:
    """同花顺某天某一池的沪深名单(翻页取全)。涨停 / 炸板按封板时间核对是这一天的(见 _ths_dated);跌停池没有时间,
    靠同一天的涨停池先核对过日期(上游对没数据的日子回空名单,不拿别的日子顶)。取不全、对不上一律抛错,不交半份。"""
    k = KINDS[kind]
    if not k.ths_path:
        raise ValueError(f"同花顺没有{k.label}")
    seen: set[str] = set()
    out: list[dict] = []
    total: Optional[int] = None
    for page in range(1, _THS_PAGES + 1):
        env = http_json(_THS_URL + k.ths_path, params={"page": page, "limit": _THS_PAGE, "field": _THS_FIELDS, "filter": "HS,GEM2STAR",
                                                         "order_field": "330324", "order_type": "0", "date": d8},
                        headers={"User-Agent": UA}, timeout=12)
        if not isinstance(env, dict) or env.get("status_code") != 0:
            raise RuntimeError(f"同花顺{k.label}没有成功返回")
        data = env.get("data") or {}
        if str(data.get("date") or "") != d8:
            raise RuntimeError(f"同花顺{k.label}回的日期对不上(要 {d8})")
        rows = data.get("info") or []
        count = int((data.get("page") or {}).get("total") or 0)
        if total is not None and total != count:
            raise RuntimeError(f"同花顺{k.label}翻页期间名单变了")
        total = count
        if not rows and len(seen) < total:
            raise RuntimeError(f"同花顺{k.label}分页缺失")
        for row in rows:
            code = str((row or {}).get("code") or "")
            if len(code) != 6 or not code.isdigit() or code in seen:
                raise RuntimeError(f"同花顺{k.label}有重复或无效代码,分页不完整")
            seen.add(code)
            out.append(row)
        if len(seen) >= total:
            if len(seen) != total:
                raise RuntimeError(f"同花顺{k.label}分页数量对不上")
            break
    else:
        raise RuntimeError(f"同花顺{k.label}翻页超过上限,不交半份名单")
    return _ths_dated(k.label, out, d8) if kind in ("zt", "zb") else out


_THS_STAMPS = ("first_limit_up_time", "last_limit_up_time")


def _ths_dated(label: str, rows: list[dict], d8: str) -> list[dict]:
    """同花顺涨停 / 炸板名单是不是这一天的(请求参数不算日期证据):有一只的封板时间在这一天就是 —— 上游拿别的日子顶的话,
    整份都是那天的,不会混进一只这一天的。刚封板的那一行头十几秒封板时间还是空的(2026-12-17 盘中每 10 秒取一次,
    41 分钟里碰上 7 次;10:38 抓到 000678:首封、末封、开板次数、板型都是 null。原来逐行核对,一行对不上整份不收),
    这一行照收,封板时间当没有;为保险,0 或别的日子的时刻一样当没有,不读成别的时刻。
    一只都不在这一天(都是别的日子,或者都没有时间),整份不收。"""
    if rows and not any(_day_of(r.get(f)) == d8 for r in rows for f in _THS_STAMPS):
        raise RuntimeError(f"同花顺{label}里没有一只的封板时间在 {d8},不是这一天的名单")
    return [r if all(_day_of(r.get(f)) == d8 for f in _THS_STAMPS)
            else {**r, **{f: None for f in _THS_STAMPS if _day_of(r.get(f)) != d8}} for r in rows]


def _ths_em_row(kind: str, r: dict) -> dict:
    """同花顺一行 → 东财原文口径;同花顺没有或口径对不上的列是 None(列名见 THS_MISSING)。"""
    price = _num(r.get("latest"))
    row: dict[str, Any] = {"c": str(r.get("code")), "n": str(r.get("name") or ""), "p": round(price * 1000) if price is not None else None,
                           "zdp": _num(r.get("change_rate")), "hs": _num(r.get("turnover_rate")), "ltsz": _num(r.get("currency_value"))}
    if kind == "zt":
        row.update(fund=_num(r.get("order_amount")), fbt=_hms(r.get("first_limit_up_time")), lbt=_hms(r.get("last_limit_up_time")), lbc=None)
    elif kind == "zb":
        row.update(fbt=_hms(r.get("first_limit_up_time")))
    for f in THS_MISSING[kind]:
        row[f] = None
    return row


CHAIN_MAX = 30          # 连板数往前数的上限(交易日);A 股历史上极少超过 20 连板
_THS_LISTS: dict[str, frozenset[str]] = {}   # 往前数连板时取过的同花顺涨停名单(日期 → 代码),一天几 KB


def _zt_codes_before(d8: str) -> tuple[Optional[Pool], Optional[frozenset[str]]]:
    """往前数连板用的某一天涨停名单:定稿的(带连板数)优先;没有就取同花顺那天的名单(只要代码,不记进这次取数的原文)。"""
    saved = read_saved("zt", d8)
    if saved is not None:
        return saved, frozenset(str(p.get("c") or "").zfill(6) for p in saved.rows if isinstance(p, dict))
    if d8 not in _THS_LISTS:
        with aside():
            _THS_LISTS[d8] = frozenset(str(r.get("code")) for r in ths_rows("zt", d8))
    return None, _THS_LISTS[d8]


def _with_boards(rows: list[dict], d8: str) -> tuple[list[dict], Optional[str]]:
    """候补的涨停名单补连板数:往前一天天数这只票连续在涨停名单里的天数;接上一份带连板数的定稿名单就直接加上它的连板数。
    只要还有票的连板没断就接着往前(最多 CHAIN_MAX 天),全断了就停。名单取不到就不算(返回原因),连板数整列写缺。
    停牌那天算断(东财可能接着数)。"""
    codes = [r["c"] for r in rows]
    boards = dict.fromkeys(codes, 1)
    alive = set(codes)
    day = d8
    for _ in range(CHAIN_MAX):
        if not alive:
            break
        prev = _prev_trade_day(day)
        if not prev:
            return rows, "交易日历里找不到上一交易日,连板数算不了"
        try:
            saved, listed = _zt_codes_before(prev)
        except Exception as exc:  # noqa: BLE001
            return rows, f"{iso(prev)} 的涨停名单没取到,连板数算不了:{str(exc)[:80]}"
        if saved is not None and "lbc" not in saved.missing_fields:
            had = {str(p.get("c") or "").zfill(6): p.get("lbc") for p in saved.rows if isinstance(p, dict)}
            for c in alive:
                b = had.get(c)
                if b is None and c in had:
                    return rows, f"{iso(prev)} 的涨停名单里 {c} 没有连板数,连板数算不了"
                if isinstance(b, (int, float)) and b >= 1:
                    boards[c] += int(b)
            alive = set()
            break
        alive &= set(listed or ())
        for c in alive:
            boards[c] += 1
        day = prev
    else:
        if alive:
            return rows, f"有 {len(alive)} 只往前数了 {CHAIN_MAX} 个交易日连板还没断,连板数算不了"
    for r in rows:
        r["lbc"] = boards[r["c"]]
    return rows, None


def ths_pool(kind: str, d8: str) -> Pool:
    """同花顺候补的名单(沪深)。"""
    k = KINDS[kind]
    if kind == "dt":
        ths_rows("zt", d8)   # 跌停池没有时间可核对日期:同一天的涨停池先核对过(上游对没数据的日子回空)
    raw = ths_rows(kind, d8)
    if kind == "zt" and not raw:
        raise DataNotAvailable(f"同花顺还没有 {iso(d8)} 的涨停池")
    rows = [_ths_em_row(kind, r) for r in raw]
    notes: list[str] = []
    if kind == "zt":
        # 天梯、晋级率、最高板都要连板数:数不出来就当同花顺这份也没取到,不交一份连板数全缺的名单
        rows, why = _with_boards(rows, d8)
        if why:
            raise RuntimeError(why)
        notes.append("连板数按前几个交易日的涨停名单往下数")
    return Pool(kind, d8, rows, THS, complete=False, scope="hs", missing_fields=THS_MISSING[kind], notes=notes, how="fallback")


def _final_zt(d8: Optional[str]) -> Optional[Pool]:
    """某一天定稿的涨停池;还没定稿的先去取(到了定稿时刻会核对、定稿)。取的过程不记进这次取数的原文。
    取不到或还没定稿(核对对不上、还没核对)= None。"""
    if not d8:
        return None
    saved = read_saved("zt", d8)
    if saved is not None or not em.pool_is_final(d8):
        return saved
    try:
        with aside():
            pool = get("zt", d8)
    except Exception:  # noqa: BLE001
        return None
    return pool if pool.final else None


# ---------------------------------------------------------------- 昨日涨停池:本机推算
def local_yzt(d8: str) -> Pool:
    """上一交易日定稿的涨停名单 + 这一天的行情。今天用腾讯实时行情(核对成交日期),往日用通达信盘后包;
    这一天没有成交的(停牌)不算进名单(东财也不算)。"""
    prev = _prev_trade_day(d8)
    saved = _final_zt(prev)
    if saved is None:
        raise DataNotAvailable(f"上一交易日{'(' + iso(prev) + ')' if prev else ''}的涨停池还没定稿,昨日涨停股的表现算不了")
    base = [p for p in saved.rows if isinstance(p, dict) and str(p.get("c") or "").strip("0")]
    codes = [str(p["c"]).zfill(6) for p in base]
    today = _now().strftime("%Y%m%d")
    quotes: dict[str, dict] = {}
    missing = ["ztp", "zs", "zttj"]
    if d8 == today:
        from sources.tencent import tencent_quotes
        for i in range(0, len(codes), 50):
            try:
                got = tencent_quotes(codes[i:i + 50])
            except Exception:  # noqa: BLE001  单批失败只缺这一批
                continue
            for code, q in got.items():
                if str(q.get("quote_time") or "")[:8] == d8 and _num(q.get("change_pct")) is not None and not q.get("is_stale"):
                    quotes[str(code)[-6:]] = {"p": q.get("price"), "zdp": q.get("change_pct"), "hs": q.get("turnover_pct"), "zf": q.get("amplitude_pct")}
        how = "腾讯实时行情"
    else:
        from sources import shortline_tdx_history as T
        try:
            day = T._full(iso(d8))
        except DataNotAvailable:
            raise
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError(f"通达信 {iso(d8)} 盘后包没取到:{str(exc)[:120]}") from exc
        for c in codes:
            v = day.get(c)
            if v is not None:
                quotes[c] = {"p": None, "zdp": v["ret"], "hs": None, "zf": None}
        missing += ["p", "hs", "zf"]
        how = "通达信盘后包"
    if not quotes:
        raise RuntimeError(f"{how}一只都没取到")
    rows = []
    for p in base:
        c = str(p["c"]).zfill(6)
        q = quotes.get(c)
        if q is None:
            continue
        price = _num(q["p"])
        rows.append({"c": c, "n": p.get("n"), "p": round(price * 1000) if price is not None else None, "zdp": _num(q["zdp"]),
                     "hs": _num(q["hs"]), "zf": _num(q["zf"]), "ylbc": p.get("lbc"), "yfbt": p.get("lbt"), "hybk": p.get("hybk"),
                     "ztp": None, "zs": None, "zttj": None})
    notes = [f"按上一交易日({iso(prev or '')})定稿的涨停名单和这一天的{how}本机算;这一天没成交的(停牌)不算"]
    enough = len(rows) >= len(base) * LOCAL_MIN_COVER
    if not enough:
        notes.append(f"{how}只取到 {len(rows)}/{len(base)} 只")
    return Pool("yzt", d8, rows, LOCAL, complete=False, scope=saved.scope, missing_fields=tuple(dict.fromkeys(missing)), notes=notes, how="local",
                checked={"by": "local", "base": len(base), "got": len(rows), "enough": enough})


# ---------------------------------------------------------------- 定稿前核对
def _check(pool: Pool) -> tuple[str, dict, list[str]]:
    """→ (结论, 明细, 说明)。结论:ok 一致 / em_more 东财多几只(东财为准) / em_short 东财少了 / unchecked 核对不了。"""
    d8 = pool.date
    em_codes = {str(p.get("c") or "").zfill(6) for p in pool.rows if isinstance(p, dict)}
    at = _now().isoformat(timespec="seconds")
    if pool.kind == "yzt":
        prev = _prev_trade_day(d8)
        saved = _final_zt(prev)
        if saved is None:
            return "unchecked", {"by": "prev_zt", "at": at}, [f"上一交易日的涨停池还没定稿,昨日涨停池没法核对"]
        want = {str(p.get("c") or "").zfill(6) for p in saved.rows if isinstance(p, dict)}
        if saved.scope == "hs":
            em_codes = {c for c in em_codes if not is_bse(c)}
        extra = sorted(em_codes - want)
        # 上一交易日涨停、这一天停牌的不在昨日涨停池里(东财不算),只有「多出来的」才是对不上
        lacking = sorted(want - em_codes)
        detail = {"by": "prev_zt", "at": at, "prev_count": len(want), "count": len(em_codes), "not_in_prev": extra[:20], "absent": lacking[:20]}
        if extra:
            return "em_short", detail, [f"东财昨日涨停池里有 {len(extra)} 只不在上一交易日的涨停池里({'、'.join(extra[:5])}),名单对不上"]
        return "ok", detail, []
    if cooling(THS):
        note_source(THS, IFACE, "cooling", "核对时同花顺在冷却里")
        return "unchecked", {"by": THS, "at": at, "result": "unavailable"}, ["同花顺暂时取不到,还没核对"]
    try:
        with aside():
            ths = {str(r.get("code")) for r in ths_rows(pool.kind, d8)}
        _ok(THS)
    except Exception as exc:  # noqa: BLE001
        _broken(THS, f"核对{KINDS[pool.kind].label}:{str(exc)[:150]}")
        return "unchecked", {"by": THS, "at": at, "result": "unavailable"}, ["同花顺暂时取不到,还没核对"]
    hs = {c for c in em_codes if not is_bse(c)}
    lacking, extra = sorted(ths - hs), sorted(hs - ths)
    detail = {"by": THS, "at": at, "em_hs": len(hs), "ths": len(ths), "em_lacks": lacking[:20], "ths_lacks": extra[:20]}
    if lacking:
        return "em_short", detail, [f"东财{KINDS[pool.kind].label}比同花顺的沪深名单少 {len(lacking)} 只({'、'.join(lacking[:5])}),名单可能不全"]
    if extra:
        return "em_more", detail, [f"和同花顺核对:东财多 {len(extra)} 只({'、'.join(extra[:5])}),按东财的"]
    return "ok", detail, []


def _past_deadline(d8: str) -> bool:
    """到了「下一个交易日 9:00」没有。交易日历里还没有下一交易日(年底新日历没发布)时按 4 个自然日后的 9:00。"""
    nxt = _next_trade_day(d8) or (datetime.strptime(d8, "%Y%m%d") + timedelta(days=4)).strftime("%Y%m%d")
    now = _now()
    return now.strftime("%Y%m%d") > nxt or (now.strftime("%Y%m%d") == nxt and now.strftime("%H:%M") >= CHECK_DEADLINE_HM)


def _finalize_em(pool: Pool) -> Pool:
    verdict, detail, notes = _check(pool)
    pool.checked = {**detail, "result": verdict}
    if verdict in ("ok", "em_more"):
        pool.notes += notes
        _save(pool)
        return pool
    if verdict == "unchecked" and _past_deadline(pool.date):
        pool.notes += notes + ["到下一个交易日 9:00 还没核对上,按东财的名单定稿(未核对)"]
        note_source(EM, IFACE, "ok", "未核对定稿")
        _save(pool)
        return pool
    pool.complete = False
    if verdict == "em_short":
        note_source(EM, IFACE, "incomplete", notes[0] if notes else "核对对不上")
        pool.notes += notes + ["10 分钟后再取再核对"]
    else:
        pool.notes += notes + ["下一个交易日 9:00 前会再核对,核对上了才定稿"]
    _write_pending(pool, verdict, detail)
    return pool


# ---------------------------------------------------------------- 入口
_LIVE_TTL = 30.0
# (池, 日期) → (名单, 取到的时刻, 取的时候是否已到定稿时刻)。定稿的一直用;没定稿的、按老办法存的只用 _LIVE_TTL 秒(一次请求里各处读同一份),
# 取的时候还没到定稿时刻、现在到了的立即作废(好去定稿)
_CACHE: dict[tuple[str, str], tuple[Pool, float, bool]] = {}


def cached(kind: str, date: Any) -> Optional[Pool]:
    hit = _CACHE.get((kind, compact(date)))
    if hit is None:
        return None
    pool, at, was_final_time = hit
    if (pool.final and pool.how != "old_rule") or (time.monotonic() - at < _LIVE_TTL and (was_final_time or not em.pool_is_final(pool.date))):
        return pool
    return None


def _record(pool: Pool) -> Pool:
    """交出去的这份名单记进本次运行的 raw/(中间产物,同一份在一次取数里只记一次),外形和东财原文一样(data.pool),带 pool_meta;
    编排器(涨停分档、收盘消息复盘、交易日志的市场环境)读第一条证据的原文就是这一份。来源和齐不齐记进 cap.pools,
    fetch_endpoint 据此写缺口、实际来源。"""
    cap = current_capture()
    if cap is None:
        return pool
    seen = cap.memo.setdefault("pools", {})
    key = (pool.kind, pool.date)
    if seen.get(key, (None,))[0] is pool:
        return pool
    body = json.dumps({"data": {"pool": pool.rows}, "pool_meta": pool.meta()}, ensure_ascii=False).encode("utf-8")
    ref = cap.record(body, "json", url=f"{pool.how}:{KINDS[pool.kind].em_endpoint}/{pool.date}", kind="extracted")
    seen[key] = (pool, ref)
    cap.pools.append({"kind": pool.kind, "date": iso(pool.date), "source": pool.source, "complete": pool.complete, "final": pool.final,
                      "scope": pool.scope, "missing_fields": list(pool.missing_fields), "notes": list(pool.notes), "label": KINDS[pool.kind].label})
    return pool


def suspended_on(date: Any, codes: Any = ()) -> frozenset[str]:
    """`codes`(昨天涨停、今天哪张池子里都没有的)里这一天停牌的,加上池子里已经去掉的那几只。
    东财的昨日涨停池有时把停牌的整行不给(12-22 盘中)、有时给 -100%(收盘后),两种都要认:
    - 今天(09:30 起):看腾讯报价,当天的报价没有成交、价格还是昨收 = 停牌;报价没取到就不知道,不猜;
    - 往日:定稿的东财昨日涨停池里没有的就是停牌(定稿前和前一天的涨停名单比过,见 _check)。"""
    d8 = compact(date)
    out = {c for kind in ("zt", "yzt") if (hit := cached(kind, d8)) is not None for c in hit.suspended}
    ask = [c for c in dict.fromkeys(str(c).zfill(6) for c in codes) if c not in out]
    now = _now()
    if ask and d8 == now.strftime("%Y%m%d"):
        if now.strftime("%H:%M") >= "09:30":
            from sources.tencent import tencent_quotes
            try:
                with aside():
                    got = tencent_quotes(ask[:50])
            except Exception:  # noqa: BLE001  报价没取到:还是「没取到」
                got = {}
            out |= {str(c)[-6:] for c, q in got.items() if q.get("is_stale") and str(q.get("quote_time") or "")[:8] == d8}
    elif ask:
        yzt = cached("yzt", d8)
        if yzt is not None and yzt.final and yzt.source == EM and yzt.rows:
            listed = {str(p.get("c") or "").zfill(6) for p in yzt.rows if isinstance(p, dict)}
            out |= {c for c in ask if c not in listed}
    return frozenset(out)


def raw_ref_of(kind: str, date: Any) -> Optional[str]:
    """这次取数里这张池子记进 raw/ 的那份的 raw_ref(证据的 _raw 指向它)。"""
    cap = current_capture()
    hit = cap.memo.get("pools", {}).get((kind, compact(date))) if cap is not None else None
    return hit[1] if hit else None


def view(pool: Pool) -> Pool:
    """这次取数要整份按沪深算(用到的池子有的不含北交所)时,去掉北交所的那份;否则原样。"""
    cap = current_capture()
    if cap is None or not cap.hs_only or pool.scope == "hs":
        return pool
    return Pool(pool.kind, pool.date, [r for r in pool.rows if not is_bse((r or {}).get("c"))], pool.source, final=pool.final, complete=pool.complete,
                scope="hs", missing_fields=pool.missing_fields, notes=pool.notes, checked=pool.checked, saved_at=pool.saved_at, how=pool.how,
                suspended=tuple(c for c in pool.suspended if not is_bse(c)))


def get(kind: str, date: Any) -> Pool:
    """某天某一池的名单(见模块说明)。取不到抛错(DataNotAvailable = 数据没有 / 还没到;其余 = 来源坏了),不交空名单冒充 0 家。"""
    d8 = compact(date)
    hit = cached(kind, d8)
    if hit is not None:
        return _record(hit)
    was_final_time = em.pool_is_final(d8)
    pool = _get(kind, d8)
    _CACHE[(kind, d8)] = (pool, time.monotonic(), was_final_time)
    return _record(pool)


def _from_pending(kind: str, d8: str) -> Optional[Pool]:
    doc = _read_pending(kind, d8)
    if doc is None:
        return None
    try:
        retry = datetime.fromisoformat(str(doc.get("retry_after"))).timestamp()
    except ValueError:
        return None
    if retry <= _wall():
        return None
    rows, gone = _drop_suspended(doc["pool"])
    return Pool(kind, d8, rows, EM, complete=False, suspended=tuple(dict.fromkeys([*(str(c) for c in doc.get("suspended") or []), *gone])), notes=[str(n) for n in doc.get("notes") or []], how="pending",
                checked={"result": doc.get("verdict"), **(doc.get("detail") or {})})


def _beyond_retention(d8: str) -> bool:
    return (_now() - datetime.strptime(d8, "%Y%m%d").replace(tzinfo=TZ_SH)).days >= RETENTION_GUARD_DAYS


def _em_withholds(kind: str, d8: str) -> bool:
    """往日回了空名单,是东财没给这一天,还是真的一只都没有。交易日不可能没有涨停;炸板、跌停真可能一只没有,
    得看东财还给不给这一天的涨停名单(过了保留期,几张池子都回空的,不报错)。"""
    zt = KINDS["zt"]
    return kind in ("zt", "yzt") or not em.fetch_pool(zt.em_endpoint, zt.em_sort, d8)


def _same_day_source(kind: str, d8: str) -> Optional[str]:
    """炸板 / 跌停池跟着同一天定稿的涨停池走同一个来源(一天的三张池不混来源);同一天的涨停池还没定稿的先去定稿。"""
    if kind not in ("zb", "dt"):
        return None
    zt = _final_zt(d8)
    return zt.source if zt is not None else None


def _kept(kind: str, d8: str) -> Optional[Pool]:
    """存下的定稿,或者刚核对过、还没到再核对时刻的那份。"""
    return read_saved(kind, d8) or _from_pending(kind, d8)


@contextmanager
def _only_one(kind: str, d8: str) -> Iterator[None]:
    """同一天同一张定稿的池子,同一时刻只有一个进程在取。
    东财的请求全机排一条队(common._em_serial),一张要取 3 次:几个进程同时缺同一张,原来各排各的、各取一遍
    (2026-12-25 收盘后第一次打开,近五天的池子两个后台进程各取一遍,盯盘自己要的排在后面近 4 分钟)。
    用完就删掉锁文件;恰好有人在等的,最坏是多取一遍。锁文件打不开、这块盘不支持锁,就照旧各取各的。"""
    key = hashlib.sha1(f"{em.day_pool_dir()}|{kind}|{d8}".encode("utf-8")).hexdigest()[:20]
    path = os.path.join(throttle_dir(), f"vibe-research-agent-pool-{key}.lock")
    try:
        fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)   # 不跟随符号链接(同 shared_throttle)
    except OSError:
        yield
        return
    with os.fdopen(fd, "a+") as f:
        try:
            _lock_em_file(f)
            locked = True
        except OSError:
            locked = False
        try:
            yield
        finally:
            if locked:
                try:
                    os.unlink(path)
                except OSError:
                    pass   # Windows 上还开着的文件删不掉,留着下次用
                _unlock_em_file(f)


def _get(kind: str, d8: str) -> Pool:
    if not em.pool_is_final(d8):
        return _fetch(kind, d8, False)
    kept = _kept(kind, d8)
    if kept is not None:
        return kept
    with _only_one(kind, d8):
        # 等着的工夫,别的进程可能刚存好
        return _kept(kind, d8) or _fetch(kind, d8, True)


def _fetch(kind: str, d8: str, final_now: bool) -> Pool:
    k = KINDS[kind]
    em_err: Optional[str] = None
    em_gone = False
    old = _old_rule(kind, d8) if final_now else None
    follow = _same_day_source(kind, d8) if final_now else None
    cool = cooling(EM)
    if (_now() - datetime.strptime(d8, "%Y%m%d").replace(tzinfo=TZ_SH)).days >= EM_SURELY_GONE_DAYS:
        em_err = "东财只保留最近一个月左右,这一天已经取不到"
        em_gone = True
        note_source(EM, IFACE, "not_available", em_err)
    elif follow == THS:
        em_err = "这一天的涨停池是按同花顺定稿的,同一天的池子跟着用同花顺"
        em_gone = True
    elif cool:
        em_err = f"东财涨停池接口在冷却里(到 {cool})"
        note_source(EM, IFACE, "cooling", em_err)
    else:
        try:
            rows = em.fetch_pool(k.em_endpoint, k.em_sort, d8)
            withheld = not rows and d8 < _now().strftime("%Y%m%d") and _em_withholds(kind, d8)
        except em.PoolNotYet as exc:
            note_source(EM, IFACE, "not_available", str(exc))
            raise DataNotAvailable(str(exc)) from exc
        except em.PoolScrambled as exc:
            em_err = str(exc)
            note_source(EM, IFACE, "incomplete", em_err)   # 接口没坏,不进冷却
        except Exception as exc:  # noqa: BLE001
            em_err = f"东财没取到:{str(exc)[:150]}"
            _broken(EM, em_err)
        else:
            bad = _em_format_problem(kind, rows)
            if bad:
                em_err = bad
                _broken(EM, bad)
            elif withheld:
                # 往日回空名单,久的是过了东财的保留期(按候补定稿),近的当它出错(候补不定稿)
                if _beyond_retention(d8):
                    em_err = "东财只保留最近一个月左右,这一天已经取不到"
                    em_gone = True
                    note_source(EM, IFACE, "not_available", em_err)
                else:
                    em_err = f"东财{k.label}回了空名单"
                    note_source(EM, IFACE, "incomplete", em_err)
            else:
                _ok(EM)
                rows, gone = _drop_suspended(rows)
                pool = Pool(kind, d8, rows, EM, suspended=gone, how="merged" if em._settled_day(d8) else "once")
                if final_now:
                    if rows or em.empty_pool_worth_saving(k.em_endpoint, d8):
                        pool = _finalize_em(pool) if old is None else _replace_old(old, pool)
                    else:
                        # 空名单又核对不了日期(同一天的涨停池没定稿):不当定稿,也不当「0 只」
                        pool.complete = False
                        pool.notes.append(f"东财{k.label}是空的,同一天的涨停池还没定稿,先不当定稿")
                return pool
    if old is not None:
        # 本机原来存过东财这一天的名单,比候补齐全。东财不会再给的就此定下来;这次没取到的先用着,过一会儿再取
        if em_gone:
            bad = em.scrambled(old.rows)
            if bad:
                old.notes.append(f"这份名单里有几行是东财拼错的({bad}),没法重取:{em_err}")
            _save(old, old.saved_at)
        return old
    # 候补
    if kind == "yzt":
        pool = local_yzt(d8)
    else:
        if cooling(THS):
            note_source(THS, IFACE, "cooling", "同花顺也在冷却里")
            raise RuntimeError(f"{em_err};同花顺也暂时取不到")
        try:
            pool = ths_pool(kind, d8)
        except DataNotAvailable:
            note_source(THS, IFACE, "not_available", f"同花顺还没有 {iso(d8)} 的{k.label}")
            raise
        except Exception as exc:  # noqa: BLE001
            _broken(THS, f"{k.label}:{str(exc)[:150]}")
            raise RuntimeError(f"{em_err};同花顺也没取到:{str(exc)[:120]}") from exc
        _ok(THS)
    source_word = SOURCE_LABEL[pool.source]
    pool.notes.insert(0, f"{em_err},用的{source_word}" if em_err else f"用的{source_word}")
    if em_gone and final_now and (pool.source == THS or (pool.source == LOCAL and (pool.checked or {}).get("enough"))):
        # 东财已经取不到这一天(过了保留期)或同一天已按同花顺定稿:按候补定稿,来源写明。本机推算的只在行情取齐时定稿
        pool.complete = True
        _save(pool)
    return pool
