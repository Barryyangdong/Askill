"""短线复盘的公共底座:涨跌幅制度、三池明细、昨日涨停股的定稿表现、交易日历。

移植自 Vibe AStock v2.0.0 的 duanxian/market_facts.py、data.py、trade_calendar.py,改了三处:
- 取数从 akshare 换成本仓库的池子层(`limit_pools.get`:东财 push2ex 为主,同花顺核对和候补,原文照常落盘);字段口径与 akshare 一致(同一个接口),
  涨跌幅保留原始精度,不先四舍五入 —— 赚钱效应的均值是逐只平均出来的,先截两位再平均会和旧版对不上。
- 交易日历用深交所官方日历(`astock_ported.trading_calendar`),不再拿参考股 K 线推。
- 主板 ST 的涨跌幅按 2026 年修订版交易规则:**2026-07-06 起 10%**,之前 5%(VA 原来一律 5%,新规施行后会把
  ST 跌 6% 当成跌停)。创业板 2020-08-24 起 20%,之前 10%(ST 5%)。

取数层是一次一用的子进程,没有持久缓存;同一进程里按日期记住取到的池子,省掉重复请求(失败不记)。
"""
from __future__ import annotations

import math
import os
import re
import sys
import time
import unicodedata
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Callable, Optional

import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import TZ_SH  # noqa: E402
from sources import astock_ported as P  # noqa: E402
from sources import eastmoney as em  # noqa: E402
from sources import limit_pools as LP  # noqa: E402
from sources._http import DataNotAvailable, current_capture  # noqa: E402
from sources.tencent import tencent_quotes  # noqa: E402

ST_10PCT_FROM = "2026-07-06"
CHINEXT_20PCT_FROM = "2020-08-24"
_CLOSE_HM = (15, 5)   # 收盘后 5 分钟才认这一场已结束(收盘集合竞价的成交要回写)


def now_sh() -> datetime:
    return datetime.now(TZ_SH)


def today_sh() -> str:
    return now_sh().strftime("%Y-%m-%d")


_ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_COMPACT_RE = re.compile(r"^\d{8}$")


def iso(day: Any) -> str:
    """YYYYMMDD / YYYY-MM-DD → YYYY-MM-DD;别的写法当场报错(写法挑错时上游只会安静地返回空池)。"""
    s = str(day or "").strip()
    if _COMPACT_RE.match(s):
        s = f"{s[:4]}-{s[4:6]}-{s[6:]}"
    if not _ISO_RE.match(s):
        raise ValueError(f"日期要写成 YYYYMMDD 或 YYYY-MM-DD，收到 {day!r}")
    datetime.strptime(s, "%Y-%m-%d")
    return s


def compact(day: Any) -> str:
    return iso(day).replace("-", "")


# ---------------------------------------------------------------- 交易日历
_MONTHS: dict[tuple[int, int], list[str]] = {}


def _open_days_month(year: int, month: int) -> list[str]:
    key = (year, month)
    if key not in _MONTHS:
        try:
            frame = P.trading_calendar(year, month)
        except requests.exceptions.ConnectionError:
            frame = P.trading_calendar(year, month)   # 断一下线的当场再问一次:短线各块都靠它,不为这一下整块空着
        _MONTHS[key] = sorted(str(d) for d, is_open in zip(frame["date"], frame["is_open"]) if bool(is_open))
    return _MONTHS[key]


def open_days_between(start: str, end: str) -> list[str]:
    """[start, end] 内的交易日(升序)。深交所还没发布的月份会抛错,不猜。"""
    start, end = iso(start), iso(end)
    y, m = int(start[:4]), int(start[5:7])
    out: list[str] = []
    while (y, m) <= (int(end[:4]), int(end[5:7])):
        out += [d for d in _open_days_month(y, m) if start <= d <= end]
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def is_trade_day(day: str) -> bool:
    d = iso(day)
    return d in open_days_between(d, d)


def is_settled(day: str) -> bool:
    """这一场收完了没有(收盘后 5 分钟)。已收盘不代表上游此后不会修订。"""
    d, today = iso(day), today_sh()
    if d < today:
        return True
    if d > today:
        return False
    n = now_sh()
    return (n.hour, n.minute) >= _CLOSE_HM and is_trade_day(d)


def prev_trade_date(day: str) -> Optional[str]:
    d = iso(day)
    start = (datetime.strptime(d, "%Y-%m-%d") - timedelta(days=20)).strftime("%Y-%m-%d")
    earlier = [x for x in open_days_between(start, d) if x < d]
    return earlier[-1] if earlier else None


def trade_dates_ending_at(end: str, n: int = 10) -> list[str]:
    """以 end 为终点往前 n 个交易日(升序,含 end 本身若是交易日);还没收盘的今天不算。"""
    e = iso(end)
    start = (datetime.strptime(e, "%Y-%m-%d") - timedelta(days=n * 3 + 16)).strftime("%Y-%m-%d")
    dates = [x for x in open_days_between(start, e) if x <= e]
    if dates and dates[-1] == today_sh() and not is_settled(dates[-1]):
        dates = dates[:-1]
    return dates[-n:]


def latest_settled_session() -> Optional[str]:
    today = today_sh()
    if is_settled(today):
        return today
    return prev_trade_date(today)


def review_day(day: Optional[str]) -> str:
    """端点要算哪一天:不给 = 最近一个已收盘交易日(盘中不拿半天的数冒充复盘);给了就校验。
    🔴 未来日期和非交易日直接拒:上游对它们返回空池,下游会如实算出「涨停 0 家」,读起来像真实行情。"""
    if not day:
        d = latest_settled_session()
        if not d:
            raise DataNotAvailable("交易日历里找不到最近的已收盘交易日")
        return d
    d = iso(day)
    if d > today_sh():
        raise ValueError(f"{d} 还没到")
    if not is_trade_day(d):
        raise DataNotAvailable(f"{d} 不是交易日")
    return d


# ---------------------------------------------------------------- 涨跌幅制度
def _is_st(name: Any) -> bool:
    # 东财名称里有全角字符(实测「张  裕Ａ」),先 NFKC 归一,别让全角 ＳＴ 漏掉
    return "ST" in unicodedata.normalize("NFKC", str(name or "")).upper()


def board_of(code: Any, name: Any = "") -> str:
    """这只票属于哪种涨跌幅制度。号段与回测引擎(backtest/engines/china_a.py)一致。"""
    c = str(code).zfill(6)
    st = _is_st(name)
    if c.startswith(("43", "83", "87", "88", "92")):
        return "北交所"
    if c.startswith(("30", "688", "689")):
        return "20cm(ST)" if st else "20cm"     # 创业板 / 科创板:ST 也是 20%
    return "主板ST" if st else "10cm"


_LIMIT_PCT = {"北交所": 30.0, "20cm": 20.0, "20cm(ST)": 20.0, "10cm": 10.0}


def limit_pct(code: Any, name: Any = "", day: Optional[str] = None) -> float:
    """这只票在 `day` 的涨跌幅限制(%)。不给日期按现行规则。"""
    b = board_of(code, name)
    d = iso(day) if day else None
    if b == "主板ST":
        return 5.0 if (d and d < ST_10PCT_FROM) else 10.0
    if b.startswith("20cm") and str(code).zfill(6).startswith("30") and d and d < CHINEXT_20PCT_FROM:
        # 创业板改革前按深交所主板口径:普通 10%,ST 5%(与回测引擎 _price_limit 一致)
        return 5.0 if b == "20cm(ST)" else 10.0
    return _LIMIT_PCT[b]


def is_limit_up_ret(ret: float, code: Any, name: Any = "", day: Optional[str] = None, tol: float = 0.3) -> bool:
    """按各自的涨停幅度判是否涨停。tol 容忍四舍五入与除权误差。别再用统一的 ret >= 9.8。"""
    return ret >= limit_pct(code, name, day) - tol


def limit_prices(prev_close: float, code: Any, name: Any = "", day: Optional[str] = None) -> tuple[float, float]:
    """(跌停价, 涨停价):前收 ×(1 ± 限幅),Decimal 四舍五入到分 —— 与回测引擎 ``_exchange_band`` 同一算法。
    浮点里 1.15 × 1.1 = 1.2649…,会舍成 1.26,交易所是 1.27。"""
    pct = Decimal(str(limit_pct(code, name, day))) / 100
    pc, cent = Decimal(str(prev_close)), Decimal("0.01")
    return (float((pc * (1 - pct)).quantize(cent, ROUND_HALF_UP)), float((pc * (1 + pct)).quantize(cent, ROUND_HALF_UP)))


def _prev_close_of(row: dict) -> Optional[float]:
    """由收盘价和(原始精度的)涨跌幅反推昨收,取到分;推不出返回 None。"""
    close, ret = row.get("close"), row.get("ret")
    if not isinstance(close, (int, float)) or not isinstance(ret, (int, float)) or close <= 0 or ret <= -100:
        return None
    prev = round(close / (1 + ret / 100), 2)
    return prev if prev > 0 else None


def is_limit_up_row(row: dict, day: Optional[str] = None) -> Optional[bool]:
    """这一行当天涨停了吗:优先「现价 == 涨停价」;没给涨停价时按反推的昨收算涨停价逐分比;都不行才按制度推定;
    涨跌幅也没有就是不知道。"""
    close, limit = row.get("close"), row.get("limit_price")
    if isinstance(close, (int, float)) and isinstance(limit, (int, float)) and limit > 0:
        # 按分比:差一分钱(10.99 对 11.00)就是没封住。原来 abs(差) < 0.011 会把差一分算成涨停
        return round(close * 100) == round(limit * 100)
    prev = _prev_close_of(row)
    if prev is not None and isinstance(close, (int, float)):  # 反推得出昨收时现价一定是数
        return round(close * 100) == round(limit_prices(prev, row.get("code", ""), row.get("name", ""), day)[1] * 100)
    ret = row.get("ret")
    if ret is None:
        return None
    return is_limit_up_ret(ret, row.get("code", ""), row.get("name", ""), day)


def is_limit_down_row(row: dict, day: Optional[str] = None, dt_codes: Optional[set] = None) -> bool:
    """这一行当天跌停了吗(审查 D #6):有当天跌停池就以池为准;否则按反推的昨收算跌停价、和收盘价逐分比;
    都没有才按「跌幅 ≤ −(限幅 − 0.3)」推定。原来只按跌幅推定,低价股(前收 1.04 → 0.94 只跌 9.6%)和 ST 会漏。"""
    if dt_codes is not None:
        return row.get("code") in dt_codes
    ret = row.get("ret")
    prev = _prev_close_of(row)
    if prev is not None:
        close_cents = round(row["close"] * 100)
        down_cents = round(limit_prices(prev, row.get("code", ""), row.get("name", ""), day)[0] * 100)
        if close_cents == down_cents:
            return True
        # 涨跌幅只有 2 位小数时,反推的昨收可能差 1 分,跌停价随之差 1 分:只差 1 分时再用跌幅余量兜底
        if abs(close_cents - down_cents) > 1 or ret is None:
            return False
    if ret is None:
        return False
    return ret <= -(limit_pct(row.get("code", ""), row.get("name", ""), day) - 0.3)


_STAT_RE = re.compile(r"^\s*(\d+)\s*(?:天|/)\s*(\d+)\s*板?\s*$")


def _parse_stat(zt_stat: Any) -> Optional[tuple[int, int]]:
    m = _STAT_RE.match(str(zt_stat or ""))
    return (int(m.group(1)), int(m.group(2))) if m else None


def board_label(boards: Any, zt_stat: Any = None) -> str:
    """连板标注:普通连板写「N板」;断板后反包的(涨停统计 N 天 M 板,N > M)写「N天M板」。

    东财「连板数」对反包票只给 1(今天重新涨停),单看它会写成「1板」,把回流反包结构抹掉 —— 所以优先用涨停统计。
    认两种写法:本仓库东财源的「N天M板」和 akshare 的「N/M」。
    """
    p = _parse_stat(zt_stat)
    if p:
        d, b = p
        if b > 0 and d > b:
            return f"{d}天{b}板"
        if b > 0:
            return f"{b}板"
    try:
        return f"{int(boards or 1)}板"
    except (TypeError, ValueError):
        return "1板"


def stat_boards(zt_stat: Any) -> int:
    """涨停统计里的 M(有效高度)。取不到给 0。"""
    p = _parse_stat(zt_stat)
    return p[1] if p else 0


# ---------------------------------------------------------------- 三池明细
def hhmmss(t: Any) -> str:
    """封板时间统一成 6 位 HHMMSS(东财给整数 92500 / 本仓库别处写 09:25:00);0 和缺失都当没有。"""
    s = str(t if t is not None else "").strip().replace(":", "")
    if not s.isdigit() or int(s) == 0:
        return ""
    return s.zfill(6)


def _num(v: Any) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _price(v: Any) -> Optional[float]:
    f = _num(v)
    return None if f is None else f / 1000


def _int(v: Any) -> Optional[int]:
    f = _num(v)
    return None if f is None else int(f)


def _stat(p: dict) -> Optional[str]:
    z = p.get("zttj") or {}
    days, ct = _int(z.get("days")), _int(z.get("ct"))
    return f"{days}天{ct}板" if days is not None and ct is not None else None


def _base(p: dict) -> Optional[dict]:
    code = str(p.get("c") or "").strip().zfill(6)
    if not code.strip("0"):
        return None
    name = str(p.get("n") or "")
    sector = p.get("hybk")
    return {"code": code, "name": name, "board": board_of(code, name), "ret": _num(p.get("zdp")),
            "close": _price(p.get("p")), "turnover": _num(p.get("hs")), "sector": None if sector is None else str(sector)}


def _at_least_one(v: Any) -> Optional[int]:
    """连板数一类的计数:东财给 0 当 1;没有(候补来源缺这一列)= None,不当首板。"""
    n = _int(v)
    return None if n is None else (n or 1)


# 🔴 候补来源(同花顺、本机推算)没有的列是 None,这里不补 0 / 1:开板次数缺了算成「一次没炸过」、连板数缺了算成首板,
#    读出来像真的。哪几列缺见 limit_pools.THS_MISSING,用到它们的读数自己写「缺」。
def _zt_row(p: dict) -> Optional[dict]:
    r = _base(p)
    if r is None:
        return None
    r.update({"amount": _num(p.get("amount")), "float_cap": _num(p.get("ltsz")), "seal_fund": _num(p.get("fund")),
              "first_seal": hhmmss(p.get("fbt")), "last_seal": hhmmss(p.get("lbt")), "broken_times": _int(p.get("zbc")),
              "boards": _at_least_one(p.get("lbc")), "zt_stat": _stat(p)})
    return r


def _zb_row(p: dict) -> Optional[dict]:
    r = _base(p)
    if r is None:
        return None
    r.update({"limit_price": _price(p.get("ztp")), "first_seal": hhmmss(p.get("fbt")), "broken_times": _int(p.get("zbc")),
              "amplitude": _num(p.get("zf")), "zt_stat": _stat(p),
              # tshare = 收盘总市值(元)。2026-12-24 的 23 只逐只和腾讯收盘总市值比,差都在 0.05% 以内(腾讯只给到 0.01 亿)
              "total_cap": _num(p.get("tshare"))})
    return r


def _dt_row(p: dict) -> Optional[dict]:
    r = _base(p)
    if r is None:
        return None
    r.update({"seal_fund": _num(p.get("fund")), "last_seal": hhmmss(p.get("lbt")), "consec_dt": _at_least_one(p.get("days")),
              "open_times": _int(p.get("oc"))})
    return r


_ROW = {"zt": _zt_row, "zb": _zb_row, "dt": _dt_row}


# ---------------------------------------------------------------- 池子:同一交易日所有面板读同一份名单
# 名单都经 limit_pools.get(东财为主,同花顺核对和候补,定稿后所有进程读同一份存档;没定稿的在进程里只复用几十秒;
# 东财原文缺关键列也在那里拦下、改用候补)。这里只把东财原文口径的行整理成各读数用的字段;同一份名单只整理一次。
_MAPPED: dict[tuple[str, str], tuple[LP.Pool, list[dict]]] = {}
_FIELDS: dict[tuple[str, str], list[str]] = {}


def pool_is_final(day: str) -> bool:
    """这一天的池子是否到了定稿时刻(定稿后所有面板读同一份存档)。"""
    return em.pool_is_final(compact(day))


def _keys(raw: list) -> list[str]:
    """上游原始行的键(带一层子键,如 zttj.days),所有行取并集、排序。用来看数据源改没改字段。"""
    ks: set[str] = set()
    for p in raw:
        if isinstance(p, dict):
            for k, v in p.items():
                ks.add(str(k))
                if isinstance(v, dict):
                    ks.update(f"{k}.{s}" for s in v)
    return sorted(ks)


def raw_fields(kind: str, day: str) -> Optional[list[str]]:
    """本进程里取过的某张池子的东财原始字段清单(zt / zb / dt / yzt 昨日涨停);没取过、池子为空或用的候补 = None(不知道)。"""
    return _FIELDS.get((kind, compact(day)))


def _scoped(p: LP.Pool, rows: list[dict]) -> list[dict]:
    """这次取数要整份按沪深算(用到的池子有的不含北交所)时去掉北交所(见 fetch_endpoint 的重算)。"""
    cap = current_capture()
    if cap is not None and cap.hs_only and p.scope == "all":
        return [r for r in rows if r["board"] != "北交所"]
    return rows


def pool_info(kind: str, day: str) -> LP.Pool:
    """某天某一池的名单和它的来源、缺哪些列、齐不齐(取不到照样抛出)。"""
    return LP.get(kind, compact(day))


def _known_pool(kind: str, day: str) -> Optional[LP.Pool]:
    """本进程里读过的那一份(读数的行就是从它整理出来的);没读过 = None。只看,不取数。"""
    d = compact(day)
    hit = _SETTLED.get(d) if kind == "yzt" else _MAPPED.get((kind, d))
    return hit[0] if hit is not None else LP.cached(kind, d)


def missing_of(kind: str, day: str) -> tuple[str, ...]:
    """某天某一池缺的列(东财原文字段名,如 zbc 开板次数、hybk 行业);东财原文的 = ()。没读过 = ()(只看读过的那份,不取数)。"""
    p = _known_pool(kind, day)
    return p.missing_fields if p is not None else ()


def lacks(kind: str, day: str, *fields: str) -> Optional[str]:
    """这几列里有缺的 → 一句「东财没取到,用的同花顺:没有开板次数」式的原因;都有 = None。读了池子、用这几列之前问一句,缺了就写缺。"""
    p = _known_pool(kind, day)
    gone = [f for f in fields if p is not None and f in p.missing_fields]
    if p is None or not gone:
        return None
    head = p.notes[0] if p.notes else f"用的{LP.SOURCE_LABEL.get(p.source, p.source)}"
    return f"{head}:没有{'、'.join(dict.fromkeys(LP.FIELD_LABEL.get(f, f) for f in gone))}"


def opt_int(v: Any) -> Optional[int]:
    """计数列(开板次数、连续跌停天数):缺 = None,不当 0。"""
    return None if v is None else int(v)


def hs_scope(day: str, kinds: tuple[str, ...] = ("zt", "zb", "dt")) -> bool:
    """这一天这几张池子是不是只有沪深(用的同花顺,或这次取数整份按沪深算):北交所那一档要写「没算」,不能写 0。"""
    cap = current_capture()
    if cap is not None and cap.hs_only:
        return True
    return any((p := _known_pool(k, day)) is not None and p.scope == "hs" for k in kinds)


def pool(kind: str, day: str) -> list[dict]:
    """某日某一池的明细(zt 涨停 / zb 炸板 / dt 跌停)。取数失败照样抛出,空池返回 [](由调用方决定空意味着什么)。"""
    d = compact(day)
    p = LP.get(kind, d)
    hit = _MAPPED.get((kind, d))
    if hit is None or hit[0] is not p:
        if p.source == LP.EM and p.rows:
            _FIELDS[(kind, d)] = _keys(p.rows)
        hit = (p, [r for r in (_ROW[kind](x) for x in p.rows) if r is not None])
        _MAPPED[(kind, d)] = hit
    return _scoped(p, hit[1])


def pools(day: str) -> Optional[dict]:
    """某日三池的明细。任一池取数失败,或涨停池为空(非交易日 / 数据还没出),返回 None —— 不把失败伪装成空表。"""
    try:
        zt = pool("zt", day)
        if not zt:
            return None
        return {"zt": zt, "zb": pool("zb", day), "dt": pool("dt", day)}
    except Exception:  # noqa: BLE001  取不到就是取不到,由调用方如实报原因
        return None


def zt_pool(day: str) -> Optional[list[dict]]:
    """只要涨停池(晋级率 / 梯队 / 周期只用它);失败或为空返回 None。"""
    try:
        return pool("zt", day) or None
    except Exception:  # noqa: BLE001
        return None


_SETTLED: dict[str, tuple[LP.Pool, list[dict], list[dict]]] = {}   # 日期 → (名单, 有涨跌幅的行, 代码有效但当天涨跌幅缺的行)


def settled_pool(day: str) -> Optional[list[dict]]:
    """`day` 那一场的定稿记录:昨日涨停股在 `day` 当天的表现(东财「昨日涨停」池;东财没取到时按上一交易日定稿的涨停名单本机算)。

    每行自带 ret(该股在 day 的涨跌幅)、prev_boards、close、limit_price —— 「昨天进去的人赚不赚钱」这一整段
    不需要实时行情也算得出,而且任何历史日期都取得到。🔴 复盘类指标必须优先走这条路:实时行情一开盘就变成
    今天的价,算不了昨天那一场。
    ⚠️ 只覆盖昨日**涨停**那批,不含昨日炸板股。
    """
    d = compact(day)
    try:
        p = LP.get("yzt", d)
    except Exception:  # noqa: BLE001
        return None
    hit = _SETTLED.get(d)
    if hit is None or hit[0] is not p:
        if p.source == LP.EM and p.rows:
            _FIELDS[("yzt", d)] = _keys(p.rows)
        rows: list[dict] = []
        noret: list[dict] = []
        for x in p.rows:
            r = _base(x)
            if r is None:
                continue
            r.update({"prev_boards": _at_least_one(x.get("ylbc")), "seal_time": hhmmss(x.get("yfbt")),
                      "limit_price": _price(x.get("ztp")), "zt_stat": _stat(x)})
            (rows if r["ret"] is not None else noret).append(r)
        hit = (p, rows, noret)
        _SETTLED[d] = hit
    rows = _scoped(hit[0], hit[1])
    return rows or None


def settled_cov(day: str, n: int, scope: Optional[Callable[[dict], bool]] = None) -> dict:
    """定稿记录算出的指标的样本说明:`n` 只有涨跌幅;同一范围里缺涨跌幅的也算进名单。
    🔴 缺的行原来被悄悄丢掉、却报覆盖率 100%(partial=False 会进长期缓存)。"""
    hit = _SETTLED.get(compact(day))
    miss = sum(1 for r in (_scoped(hit[0], hit[2]) if hit else []) if scope is None or scope(r))
    total = n + miss
    return {"sample": n, "coverage": n, "expected_sample": total,
            "coverage_rate": round(n / total, 3) if total else None, "partial": miss > 0}


# ---------------------------------------------------------------- 实时行情兜底
_BATCH = 50   # 腾讯批量行情单次上限,取保守值


def live_quotes_are_close_of(day: str) -> tuple[bool, str]:
    """现在去拉实时行情,拿到的值能不能当作 `day` 的收盘涨跌幅?

    ⚠️ 只回答「实时行情这条路通不通」。为 False 不等于那一天算不出来 —— 已收盘的场次走定稿记录照样能算。
    """
    d, today = iso(day), today_sh()
    if d == today and not is_settled(d):
        return False, f"{d} 这一场还没收盘，实时行情不是它的收盘价 —— 要等收盘才有定稿数据"
    if d != latest_settled_session():
        return False, f"{d} 不是最近一个已收盘交易日；实时行情只有当前值，不能冒充历史收盘"
    if d < today and is_trade_day(today) and (now_sh().hour, now_sh().minute) >= (9, 15):
        return False, f"实时行情已经属于 {today} 这一场，不能当作 {d} 的收盘表现（已收盘场次改用定稿记录）"
    return True, ""


def batch_pct(codes: list, day: str, *, opening: bool = False) -> dict[str, float]:
    """批量取 `day` 那一场的涨跌幅 {code: pct};opening=True 取开盘价相对昨收的涨跌(竞价读数)。

    每条行情都核对成交时间属于 `day`(停牌股、节假日停在旧日期的行情直接丢掉);单批失败只丢该批。
    """
    d = compact(day)
    out: dict[str, float] = {}
    uniq = list(dict.fromkeys(str(c).zfill(6) for c in codes if c))
    for i in range(0, len(uniq), _BATCH):
        try:
            quotes = tencent_quotes(uniq[i:i + _BATCH])
        except Exception:  # noqa: BLE001  单批失败不拖累整体
            continue
        for code, q in quotes.items():
            stamp = str(q.get("quote_time") or "")
            if stamp[:8] != d:
                continue
            if opening:
                opened, previous = _num(q.get("open")), _num(q.get("last_close"))
                if stamp[8:12] < "0925" or not opened or not previous or opened <= 0 or previous <= 0:
                    continue
                out[str(code)[-6:]] = (opened / previous - 1) * 100
            else:
                v = _num(q.get("change_pct"))
                if v is not None:
                    out[str(code)[-6:]] = v
    return out
