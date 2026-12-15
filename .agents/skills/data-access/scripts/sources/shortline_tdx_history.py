"""东财保留期以外的每日六项读数:用通达信每日盘后包按收盘价推算。

为什么要它:东财涨停 / 炸板 / 昨日涨停池只留最近 20 多个自然日(2026-12-09 实测只剩 20 天),情绪历史 30 / 60 天的窗口里更早的日子,
本机开始用之前没存过的就永远是缺口。通达信官网的每日盘后包(`astock_ported.tdx_daily_package`,
沪深北全部证券当天的昨收、最高、收盘、成交额,实测 2021-08 以后的都还能下)能把这些日子按规则推算出来。

口径(和东财原生的差别都写在 `DIFF_NOTE` 里,页面原样显示;2026-11-19 ~ 12-08 逐日对照的结果在
docs/handoff/worklog/node-history-keep-done.md):
- 涨停 = 收盘价等于按昨收和这只票当天的涨跌幅制度算出的涨停价(逐分比:沪深四舍五入到分,`shortline.limit_prices`;
  北交所涨停价向下、跌停价向上取到分);创业板 / 科创板 20%、北交所 30%、创业板改革前都按日期判。
  炸板 = 最高价摸到涨停价、收盘没封住;跌停 = 收盘价等于跌停价。
- 不收 ST(东财三张池都不收,对照时多出来的大半是 ST);停牌(成交额为 0)的不算;
  新股不设涨跌幅的那几天收盘几乎不会正好落在涨停价上,自然不进。
- 连板数 = 往前数连续收在涨停价的交易日(停牌那天算断,东财可能接着数);最多往前看 `CHAIN_MAX` 个交易日。
- 昨日涨停股当日表现、跌超 5%、1进2 都从同两张表算,和东财原生同一套定义;涨跌幅按收盘价 ÷ 昨收现算,保留两位。
- 封板时间、首封、炸板次数、行业这些日线里没有的信息一律没有,不编。

只给东财保留期以外的日子用;保留期里有东财原生的就用东财的,两份存在不同的快照里,补的这份不会盖掉东财的。
"""
from __future__ import annotations

import os
import sys
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal
from statistics import median
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources import astock_ported as P  # noqa: E402
from sources import shortline as S  # noqa: E402
from sources._http import DataNotAvailable, capture, dump_json_bytes, record_raw  # noqa: E402
from sources.shortline_watch import is_a_share  # noqa: E402

ORIGIN = "tdx_package"
# 连板最多往前追多少个交易日(A 股历史上极少超过 20 连板;追满了就按追到的算,不往下猜)
CHAIN_MAX = 30
DIFF_NOTE = ("通达信每日盘后包按收盘价推算(东财只留最近 20 多天,这一天已经取不到):涨停 = 收盘价等于涨停价(不含 ST,同东财),"
             "炸板 = 最高价摸到涨停价、收盘没封住;没有封板时间。和东财原生的差别:东财把收在涨停价但没封住的算炸板、"
             "只摸到涨停价没封过的不算炸板,所以这里涨停家数偶尔多几家、炸板率偏高几个百分点;停牌后复牌的连板数可能少算")

# 同一进程里按日期记住收盘涨停的票(代码 → 名称,一天几 KB):补数子进程按日推进时,连板要往前追,前几天的包不用重下。
# 只记成功解析出来的;整张包不留(几十 MB,常驻会撑大内存)
_ZT_MEMO: dict[str, dict[str, str]] = {}
_MEMO_MAX = 400
# 最近下过的几天的整张判定(一天几千行、约 2MB)留 _FULL_MAX 份:补数按日从新到旧推进,下一个要补的日子
# 多半刚才当「前一天」或连板往前追时下过,省得再下一遍;再多就挤掉最早的
_FULL: dict[str, dict[str, dict]] = {}
_FULL_MAX = 12
# 每天的盘后包下载地址和哈希(原文不落盘,摘录里写明出处)
_SOURCES: dict[str, list[dict]] = {}


def limit_prices(prev_close: float, code: str, name: str, day: str) -> tuple[float, float]:
    """(跌停价, 涨停价)。沪深按四舍五入到分(`shortline.limit_prices`);北交所的涨停价向下、跌停价向上取到分 ——
    2026-11 / 12 实测对照东财涨停池:前收 21.76 的票涨停价是 28.28(21.76 × 1.3 = 28.288),四舍五入会多出一分、一只都对不上。"""
    if S.board_of(code, name) != "北交所":
        return S.limit_prices(prev_close, code, name, day)
    pct, pc, cent = Decimal(str(S.limit_pct(code, name, day))) / 100, Decimal(str(prev_close)), Decimal("0.01")
    return float((pc * (1 - pct)).quantize(cent, ROUND_CEILING)), float((pc * (1 + pct)).quantize(cent, ROUND_FLOOR))


def classify(rows: list[dict], day: str) -> dict[str, dict]:
    """一张盘后包 → 每只 A 股当天的涨停 / 炸板 / 跌停判定和涨跌幅。停牌、没昨收的不收。"""
    out: dict[str, dict] = {}
    for r in rows:
        code = str(r.get("code") or "")
        if not is_a_share(r.get("market"), code):
            continue
        nums = [r.get(k) for k in ("prev_close", "close", "high", "amount")]
        if not all(isinstance(v, (int, float)) and v > 0 for v in nums):
            continue
        prev, close, high = float(nums[0]), float(nums[1]), float(nums[2])  # type: ignore[arg-type]
        name = r.get("name") or ""
        if S._is_st(name):
            continue        # 东财三张池都不收 ST(2026-12 实测对照),这里跟着不收,两边的家数才能比
        down, up = limit_prices(prev, code, name, day)
        c, h, u = round(close * 100), round(high * 100), round(up * 100)
        out[code] = {"name": name, "ret": round((close / prev - 1) * 100, 2),
                     "zt": c == u, "zb": h >= u and c < u, "dt": c == round(down * 100)}
    return out


def _package(day: str) -> dict[str, dict]:
    # 盘后包原文(约 2.7MB 的 zip)不落盘:这份快照要永久留着,它引用的原文也跟着永久留,一天好几个包很快就是几百 MB。
    # 只记下载地址和哈希(进 _SOURCES),推算用到的那部分另存一份小的摘录(build_daily_tdx 里 record_raw)
    try:
        with capture(None, "tdx", "daily_package") as cap:
            frame = P.tdx_daily_package(day)
    except ValueError as exc:      # 官网 404:非交易日、包还没发布、或早于官网保留范围
        raise DataNotAvailable(str(exc)) from exc
    _SOURCES[day] = [{"url": r.get("url"), "sha256": r.get("sha256")} for r in cap.raws]
    if set(frame["date"]) != {day}:
        raise DataNotAvailable(f"{day} 的通达信盘后包日期对不上")
    rows = frame[["market", "code", "name", "prev_close", "high", "close", "amount"]].to_dict("records")
    del frame
    return classify(rows, day)


def _remember(day: str, cls: dict[str, dict]) -> dict[str, str]:
    zt = {c: v["name"] for c, v in cls.items() if v["zt"]}
    if len(_ZT_MEMO) >= _MEMO_MAX:
        _ZT_MEMO.pop(next(iter(_ZT_MEMO)))
    _ZT_MEMO[day] = zt
    return zt


def _full(day: str) -> dict[str, dict]:
    """某天的整张判定;最近下过的直接用。"""
    cls = _FULL.pop(day, None)
    if cls is None:
        cls = _package(day)
        _remember(day, cls)
    _FULL[day] = cls
    while len(_FULL) > _FULL_MAX:
        _FULL.pop(next(iter(_FULL)))
    return cls


def zt_of(day: str) -> dict[str, str]:
    """某天收盘涨停的票(代码 → 名称)。"""
    if day not in _ZT_MEMO:
        _full(day)
    return _ZT_MEMO[day]


def boards_of(codes: set[str], day: str, earlier: list[str]) -> dict[str, int]:
    """`codes` 在 `day` 的连板数:往前(`earlier` 从近到远)数连续收在涨停价的交易日。"""
    boards = dict.fromkeys(codes, 1)
    alive = set(codes)
    for d in earlier[:CHAIN_MAX]:
        if not alive:
            break
        alive &= set(zt_of(d))
        for c in alive:
            boards[c] += 1
    return boards


def readings_from(day: str, cur: dict[str, dict], prev_zt: dict[str, str], prev_boards: dict[str, int], boards: dict[str, int]) -> dict:
    """六项读数,形状和 `shortline_emotion.daily_readings` 一致(每项单独可缺,缺了写原因、不补零)。"""
    out: dict = {"reasons": {}}
    zt = [c for c, v in cur.items() if v["zt"]]
    zb = sum(1 for v in cur.values() if v["zb"])
    if zt:
        out.update(limit_up=len(zt), highest_board=max(boards.get(c, 1) for c in zt), broken_rate=round(zb / (zb + len(zt)), 3))
    else:
        out.update(limit_up=None, highest_board=None, broken_rate=None)
        out["reasons"]["summary"] = "盘后包里这一天没有收在涨停价的 A 股(多半是包有问题),不当 0 家"

    vals = [cur[c]["ret"] for c in prev_zt if c in cur]
    if vals:
        # 有几只这一天停牌、没有收盘价:样本就是少这几只,以后也不会变,不算缺口(否则这一天永远存不下来),说明放在 sample_note
        out.update(money_effect=round(median(vals), 2), deep_loss=sum(1 for v in vals if v <= -5), sample=len(vals))
    else:
        out.update(money_effect=None, deep_loss=None, sample=None)
        out["reasons"]["settled"] = "前一交易日没有收在涨停价的票,或这一天都没有收盘价"

    first = [c for c in prev_zt if prev_boards.get(c, 1) == 1]
    if first:
        promoted = sum(1 for c in first if cur.get(c, {}).get("zt"))
        out.update(promotion_1to2=round(promoted / len(first), 3), promotion_base=len(first), promotion_promoted=promoted)
    else:
        out.update(promotion_1to2=None, promotion_base=None, promotion_promoted=None)
        out["reasons"]["promotion"] = "前一交易日没有首板"
    return out


def build_daily_tdx(date: Optional[str] = None) -> dict:
    """端点 `cn_shortline_daily_tdx` 的入口:形状同 `cn_shortline_daily`,多一个 `origin` 和口径说明。"""
    if not date:
        raise ValueError("要给 date(YYYY-MM-DD):这个端点只补历史上的某一天")
    d = S.iso(date)
    if not S.is_trade_day(d):
        raise DataNotAvailable(f"{d} 不是交易日")
    if not S.is_settled(d):
        raise DataNotAvailable(f"{d} 还没收盘,盘后包要收盘几小时后才有")
    days = S.trade_dates_ending_at(d, CHAIN_MAX + 2)
    if not days or days[-1] != d or len(days) < 3:
        raise DataNotAvailable(f"{d} 之前的交易日列不出来")
    earlier = days[-2::-1]          # 从前一天往前,由近到远
    prev = earlier[0]
    cur = _full(d)
    zt = {c for c, v in cur.items() if v["zt"]}
    prev_zt = zt_of(prev)
    boards = boards_of(zt, d, earlier)
    prev_boards = boards_of(set(prev_zt), prev, earlier[1:])
    readings = readings_from(d, cur, prev_zt, prev_boards, boards)
    lost = sorted(c for c in prev_zt if c not in cur)
    note = f"昨日涨停股有 {len(lost)} 只这一天停牌或没有收盘价,样本 {len(prev_zt) - len(lost)}/{len(prev_zt)}" if lost and readings["sample"] else ""
    # 推算用到的那部分存一份小摘录当原文(盘后包本身不落盘),写明出处,事后能对着复算
    record_raw(dump_json_bytes({
        "date": d, "prev_date": prev, "sources": {d: _SOURCES.get(d, []), prev: _SOURCES.get(prev, [])},
        "limit_up": sorted([c, cur[c]["name"], boards.get(c, 1)] for c in zt),
        "broken": sorted([c, v["name"]] for c, v in cur.items() if v["zb"]),
        "limit_down": sorted([c, v["name"]] for c, v in cur.items() if v["dt"]),
        "prev_limit_up": sorted([c, n, prev_boards.get(c, 1), cur[c]["ret"] if c in cur else None] for c, n in prev_zt.items()),
    }), "json", url="tdx_daily_package", kind="extracted")
    return {"date": d, "prev_date": prev, "settled": True, "origin": ORIGIN, "diff_note": DIFF_NOTE,
            **({"sample_note": note} if note else {}), "readings": readings}
