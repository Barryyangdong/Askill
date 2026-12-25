"""面板派生时算的大盘层扩展读数、题材表和龙头名单。全是确定性算法，口径写在 CONTRACT.md 第 10 节。

要用到更早的日子的（近 250 日涨停次数、情绪周期窗口、指数均线、题材入池天数、严重异动的偏离值）由 History 带着：
History 只从已经派生好的面板日里读（push）。不管从哪天开始算，都先从面板第一天起逐日重放到前一天，所以往后加一天和整条重算
拿到的是同一份状态。
"""
from __future__ import annotations

import statistics
from array import array
from collections import deque
from typing import Any, Optional

from backtest.tactics import gate

ROLL_DAYS = 250
CLOSE_DAYS = 30
ZT, TOUCH = 1, 2          # `History.flags` 里一天一个字节：涨停、触板各占一位
POOL_SIZE = 5            # 龙头池最多几个题材
POOL_MIN_ZT = 3          # 入池门槛：题材当日涨停家数
OVERLAP = 0.8            # 一个题材的涨停股有这么大比例已在更强的入池题材里，就不再入池（同一批股票的近义题材）
RECENT = 5               # 「回流」「新出现」回看几个交易日
ABN = ((10, 100.0), (30, 200.0))   # 严重异动：10 个交易日偏离值累计 +100%、30 个交易日 +200%
INDEX_KEY = "sh000001"
THEME_COLS = ["name", "kind", "n", "pct", "cum", "zt", "dt", "up_ratio", "max_lb", "second_lb", "top_tie", "lbs",
              "in_pool", "pool_rank", "pool_day", "level", "level_chg", "stage", "vane", "vs_mkt", "entry_chg",
              "leader", "leader_lb", "leader_fading", "pool_am", "zt_ratio"]
STAGES = {"new": "新出现", "main": "主线", "secondary": "次线", "return": "回流", "fading": "退下", "none": "不在池内"}
CYCLES = {"ice": "冰点", "recover": "修复", "rise": "上升", "climax": "高潮", "ebb": "退潮"}
RHYTHMS = {"up2": "连续两日走强", "up": "今日走强", "flat": "基本走平", "down": "今日转弱", "down2": "连续两日转弱"}


def level_of(zt: int, max_lb: Optional[int]) -> int:
    lb = max_lb or 0
    if zt >= 10 and lb >= 4:
        return 5
    if zt >= 7 or (zt >= 5 and lb >= 3):
        return 4
    if zt >= 5 or (zt >= 3 and lb >= 2):
        return 3
    if zt >= 3:
        return 2
    return 1 if zt >= 1 else 0


class History:
    def __init__(self) -> None:
        self.days = 0
        # 逐只的滚动状态按字节、按双精度数紧挨着存，不存成一个个 Python 对象：五千多只 × 250 天的小对象要占约 100 MB
        # （325 天整条重算，最高占用 535 → 408 MB）。
        self.flags: dict[str, bytearray] = {}
        self.sums: dict[str, list[int]] = {}
        self.closes: dict[str, array] = {}
        self.cum: dict[str, float] = {}
        self.index: deque = deque(maxlen=30)
        self.trio: deque = deque(maxlen=9)
        self.themes: dict[str, dict] = {}
        self.lead: Optional[dict] = None
        self.last: Optional[str] = None
        # 每只股票最近一次出现那天的 {streak, seen, ld, ld_approx, c, name}：停牌的股票盘后包里整行没有，
        # 复牌那天要接着停牌前算（连板不断、除权因子照算、上市天数照数），不能当新股。
        # name 用来认进退市整理期的第一天：简称带了「退」但当天停牌的（有行、成交量为 0）不算开始，留着原来的简称。
        self.carry: dict[str, dict] = {}

    def roll(self, code: str, zt: bool, touch: bool) -> tuple[int, int, int]:
        """加上今天之后近 250 个面板日（这只股票自己在面板里的日子）的 (涨停天数, 触板天数, 天数)。"""
        flags, sums = self.flags.get(code), self.sums.get(code, [0, 0])
        a, b, n = sums[0] + int(zt), sums[1] + int(touch), (len(flags) if flags else 0) + 1
        if flags is not None and len(flags) == ROLL_DAYS:
            a, b, n = a - bool(flags[0] & ZT), b - bool(flags[0] & TOUCH), ROLL_DAYS
        return a, b, n

    def series(self, code: str, xr: Optional[float], close: float) -> list[float]:
        """加上今天之后的复权收盘序列（除权因子未知时只有今天）。"""
        if xr is None:
            return [close]
        cum = self.cum.get(code, 1.0) * xr
        return [*self.closes.get(code, ()), close * cum]

    def push(self, day: dict) -> None:
        if day.get("gap_before"):
            self.__init__()                                                     # type: ignore[misc]
        idx = {c: i for i, c in enumerate(day["cols"])}
        i_zt, i_touch, i_c, i_xr = idx["zt"], idx["touch"], idx["c"], idx["xr"]
        i_carry = [(k, idx[k]) for k in ("streak", "seen", "ld", "ld_approx", "c", "name") if k in idx]
        i_halt = idx.get("halt")
        for r in day["rows"]:
            code = r[0]
            if len(i_carry) == 6:
                state = {k: r[i] for k, i in i_carry}
                if i_halt is not None and r[i_halt] and "退" in state["name"]:
                    state["name"] = (self.carry.get(code) or {}).get("name")
                self.carry[code] = state
            flags = self.flags.get(code)
            if flags is None:
                flags = self.flags[code] = bytearray()
                self.sums[code] = [0, 0]
                self.closes[code] = array("d")
                self.cum[code] = 1.0
            sums = self.sums[code]
            if len(flags) == ROLL_DAYS:
                gone = flags.pop(0)
                sums[0] -= bool(gone & ZT)
                sums[1] -= bool(gone & TOUCH)
            zt, touch = bool(r[i_zt]), bool(r[i_touch])
            flags.append(ZT * zt | TOUCH * touch)
            sums[0] += zt
            sums[1] += touch
            xr, closes = r[i_xr], self.closes[code]
            if xr is None:
                del closes[:]
                self.cum[code] = 1.0
            else:
                self.cum[code] *= xr
            closes.append(r[i_c] * self.cum[code])
            if len(closes) > CLOSE_DAYS:
                del closes[0]
        index = (day.get("index") or {}).get(INDEX_KEY)
        if index and index.get("c"):
            self.index.append(float(index["c"]))
        market = day.get("market") or {}
        if all(market.get(k) is not None for k in ("zt_count", "max_lb", "zb_rate")):
            self.trio.append((float(market["zt_count"]), float(market["max_lb"]), float(market["zb_rate"])))
        table = day.get("themes")
        if table:
            cols = {c: i for i, c in enumerate(table["cols"])}
            seen = set()
            for row in table["rows"]:
                name = row[0]
                seen.add(name)
                st = self.themes.setdefault(name, {"cum": 1.0, "streak": 0, "entry_zt": None, "level": 0,
                                                   "recent": deque(maxlen=RECENT), "leader": None, "leader_lb": None})
                in_pool = bool(row[cols["in_pool"]])
                st["cum"] = row[cols["cum"]] if row[cols["cum"]] is not None else st["cum"]
                st["streak"] = row[cols["pool_day"]] or 0
                if in_pool and st["streak"] == 1:
                    st["entry_zt"] = row[cols["zt"]]
                elif not in_pool:
                    st["entry_zt"] = None
                st["level"] = row[cols["level"]] or 0
                st["recent"].append(in_pool)
                st["leader"], st["leader_lb"] = row[cols["leader"]], row[cols["leader_lb"]]
            for name, st in self.themes.items():
                if name not in seen:
                    st["streak"], st["entry_zt"], st["level"], st["leader"] = 0, None, 0, None
                    st["recent"].append(False)
        self.lead = day.get("lead")
        self.last = day["date"]
        self.days += 1


def _minmax(values: list[float]) -> list[float]:
    lo, hi = min(values), max(values)
    return [0.5] * len(values) if hi == lo else [(v - lo) / (hi - lo) for v in values]


def cycle_of(series: list[tuple[float, float, float]], window: int) -> tuple[Optional[str], Optional[str], Optional[float]]:
    """沿用 cn_shortline_cycle 的口径：涨停家数、最高连板、(1 − 炸板率) 在窗口内各自归一化后取平均。
    → (周期位置, 节奏, 今天的分数)。窗口不足 3 天是 None。"""
    tail = series[-window:]
    if len(tail) < 3:
        return None, None, None
    a, b, c = _minmax([s[0] for s in tail]), _minmax([s[1] for s in tail]), _minmax([s[2] for s in tail])
    scores = [(a[i] + b[i] + (1 - c[i])) / 3 for i in range(len(tail))]
    d1, d2 = scores[-1] - scores[-2], scores[-2] - scores[-3]
    eps = 0.03
    rhythm = ("up2" if d1 > eps and d2 > eps else "down2" if d1 < -eps and d2 < -eps else
              "up" if d1 > eps else "down" if d1 < -eps else "flat")
    lo, hi, now = min(scores), max(scores), scores[-1]
    if hi == lo:
        pos = "recover"
    elif now <= lo:
        pos = "ice"
    elif now >= hi:
        pos = "climax"
    elif rhythm in ("down", "down2"):
        pos = "ebb"
    else:
        pos = "recover" if (now - lo) / (hi - lo) < 0.5 else "rise"
    return pos, rhythm, round(now, 3)


def _mean(values: list[float]) -> Optional[float]:
    return round(sum(values) / len(values), 3) if values else None


def _pct(r: dict) -> float:
    return (r["c"] / r["pc"] - 1) * 100


def _vwap(r: dict) -> Optional[float]:
    return r["amt"] / r["vol"] if (r.get("vol") or 0) > 0 and (r.get("amt") or 0) > 0 else None


def theme_table(live: dict[str, dict], member: Optional[dict], hist: History, mkt_mean: Optional[float]) -> tuple[Optional[dict], dict]:
    """→ (题材表, 龙头名单的题材部分)。member 是 None（本机没有题材成分快照）时题材表是 None。"""
    if member is None:
        return None, {"pool": [], "l1": {}, "main": None, "main_zt": []}
    prev_lead = hist.lead or {}
    prev_top3 = set((prev_lead.get("pool") or [])[:3])
    rows: dict[str, dict] = {}
    for name, item in member["themes"].items():
        ms = [live[c] for c in item["members"] if c in live]
        if not ms:
            continue
        zts = [r for r in ms if r["zt"] and not r["st"]]
        pct = sum(_pct(r) for r in ms) / len(ms)
        known = all(r["lb"] is not None for r in zts)
        lbs = sorted((int(r["lb"]) for r in zts), reverse=True) if known else None
        st = hist.themes.get(name) or {}
        leader = None
        if zts and known:
            leader = min(zts, key=lambda r: (-r["lb"], r["seal"] if r["seal"] is not None else 9999, -(r.get("amt") or 0), r["code"]))
        rows[name] = {
            "name": name, "kind": item["kind"], "n": len(ms), "pct": round(pct, 3),
            "cum": round(float(st.get("cum", 1.0)) * (1 + pct / 100), 6),
            "zt": len(zts), "dt": sum(1 for r in ms if r["dt"]),
            "up_ratio": round(sum(1 for r in ms if r["c"] > r["pc"]) / len(ms) * 100, 2),
            "max_lb": (lbs[0] if lbs else 0) if known else None,
            "second_lb": (next((v for v in lbs if v < lbs[0]), 0) if lbs else 0) if lbs is not None else None,
            "top_tie": (sum(1 for v in lbs if v == lbs[0]) if lbs else 0) if lbs is not None else None,
            "lbs": lbs if lbs else None, "in_pool": False, "pool_rank": None, "pool_day": 0,
            "level": 0, "level_chg": 0, "stage": "none", "vane": "none",
            "vs_mkt": None if mkt_mean is None else round(pct - mkt_mean, 3), "entry_chg": None,
            "leader": leader["code"] if leader else None, "leader_lb": int(leader["lb"]) if leader else None,
            "leader_fading": None, "pool_am": None, "zt_ratio": round(len(zts) / len(ms) * 100, 2),
            "_zt": {r["code"] for r in zts}, "_am": sum(1 for r in zts if r["seal"] is not None and r["seal"] <= 1130),
            "_seal_known": all(r["seal"] is not None for r in zts),
        }
    order = sorted((t for t in rows.values() if t["zt"] >= POOL_MIN_ZT),
                   key=lambda t: (-t["zt"], -(t["max_lb"] or 0), -t["pct"], t["name"]))
    pool: list[dict] = []
    for t in order:
        if len(pool) >= POOL_SIZE:
            break
        covered: set[str] = set().union(*(p["_zt"] for p in pool)) if pool else set()
        if pool and len(t["_zt"] & covered) / len(t["_zt"]) >= OVERLAP:
            continue
        pool.append(t)
    for rank, t in enumerate(pool):
        t["in_pool"], t["pool_rank"] = True, rank + 1
    for name, t in rows.items():
        st = hist.themes.get(name) or {}
        recent = list(st.get("recent") or [])
        was = bool(recent and recent[-1])
        t["level"] = level_of(t["zt"], t["max_lb"])
        t["level_chg"] = t["level"] - int(st.get("level") or 0)
        if t["in_pool"]:
            t["pool_day"] = int(st.get("streak") or 0) + 1 if was else 1
            entry = st.get("entry_zt") if was else t["zt"]
            t["entry_chg"] = None if entry is None else t["zt"] - entry
            if not was:
                t["stage"] = "return" if any(recent) else "new"
                t["pool_am"] = (t["_am"] >= POOL_MIN_ZT) if t["_seal_known"] else None
            else:
                t["stage"] = "main" if t["pool_day"] >= 3 and t["pool_rank"] <= 2 else "secondary"
                t["pool_am"] = False
        else:
            t["stage"] = "fading" if was else "none"
            t["pool_am"] = False
        today_top = t["in_pool"] and t["pool_rank"] <= 3
        t["vane"] = "both" if today_top and name in prev_top3 else "today_top" if today_top else "prev_top" if name in prev_top3 else "none"
        prev_leader, prev_lb = st.get("leader"), st.get("leader_lb")
        if prev_leader and (prev_lb or 0) >= 2:
            r = live.get(prev_leader)
            t["leader_fading"] = None if r is None else (not r["zt"] and r["c"] < r["pc"])
        else:
            t["leader_fading"] = False
    table = {"cols": THEME_COLS, "ref": member["ref"], "approx": bool(member["approx"]),
             "rows": [[t[c] for c in THEME_COLS] for t in sorted(rows.values(), key=lambda t: t["name"])]}
    main = pool[0] if pool else None
    lead = {"pool": [t["name"] for t in pool], "l1": {t["name"]: t["leader"] for t in pool if t["leader"]},
            "main": main["name"] if main else None, "main_zt": sorted(main["_zt"]) if main else []}
    return table, lead


def extend(day: dict, prev: Optional[dict], hist: History, member: Optional[dict]) -> None:
    """就地给 day 加上大盘层扩展读数（day["market"]）、题材表（day["themes"]）和龙头名单（day["lead"]）。"""
    cols = day["cols"]
    market, missing = day["market"], day["market"]["missing"]
    rows = [dict(zip(cols, r)) for r in day["rows"]]
    live = {r["code"]: r for r in rows if not r["halt"] and r["pc"] > 0}
    for r in live.values():
        r["seal"] = r["first_seal"] if r["first_seal"] is not None else r.get("mfs")
    normal = [r for r in live.values() if not r["nolimit"]]
    index = (day.get("index") or {}).get(INDEX_KEY)

    market["up_count"] = sum(1 for r in normal if r["c"] > r["pc"])
    market["down_count"] = sum(1 for r in normal if r["c"] < r["pc"])
    moved = market["up_count"] + market["down_count"]
    market["bull_bear_strength"] = round((market["up_count"] - market["down_count"]) / moved * 100, 2) if moved else None
    vw = [(r, _vwap(r)) for r in normal]
    priced = [(r, v) for r, v in vw if v]
    market["above_vwap_ratio"] = round(sum(1 for r, v in priced if r["c"] > v) / len(priced) * 100, 2) if priced else None
    market["avg_pullback"] = _mean([(r["h"] - r["c"]) / r["pc"] * 100 for r in normal])
    mkt_mean = _mean([_pct(r) for r in normal])
    market["avg_pct"] = mkt_mean

    market["sh_index_pts"] = round(index["c"] - index["pc"], 2) if index and index.get("pc") else None
    sign = 0 if not index or not index.get("o") else (1 if index["c"] > index["o"] else -1 if index["c"] < index["o"] else 0)
    before = int(((prev or {}).get("market") or {}).get("sh_streak") or 0) if prev is not None else 0
    market["sh_streak"] = 0 if sign == 0 else (before + sign if before * sign > 0 else sign)
    closes = [*hist.index, float(index["c"])] if index and index.get("c") else []
    market["sh_ma20_dist"] = market["trend_outlook"] = None
    if len(closes) >= 20:
        ma5, ma20 = sum(closes[-5:]) / 5, sum(closes[-20:]) / 20
        market["sh_ma20_dist"] = round((closes[-1] / ma20 - 1) * 100, 3)
        market["trend_outlook"] = "up" if closes[-1] > ma5 > ma20 else "down" if closes[-1] < ma5 < ma20 else "range"
    else:
        missing["trend_outlook"] = missing["sh_ma20_dist"] = "上证指数不足 20 个面板日，算不出 20 日均线"

    trio = list(hist.trio)
    if all(market.get(k) is not None for k in ("zt_count", "max_lb", "zb_rate")):
        trio.append((float(market["zt_count"]), float(market["max_lb"]), float(market["zb_rate"])))
        market["market_cycle"], market["market_rhythm"], market["cycle_score"] = cycle_of(trio, 10)
        market["market_subcycle"] = cycle_of(trio, 5)[0]
    else:
        market["market_cycle"] = market["market_rhythm"] = market["market_subcycle"] = market["cycle_score"] = None
    if market["market_cycle"] is None:
        missing["market_cycle"] = missing["market_rhythm"] = missing["market_subcycle"] = "情绪周期要连续 3 个有涨停、最高连板、炸板率读数的面板日"
    up_ratio, idx_pct = market.get("up_ratio"), market.get("sh_index_pct")
    if up_ratio is None:
        market["day_type"] = None
    elif up_ratio >= 70:
        market["day_type"] = "broad_up"
    elif up_ratio <= 30:
        market["day_type"] = "broad_down"
    elif idx_pct is not None and idx_pct > 0 and up_ratio < 45:
        market["day_type"] = "index_only"
    elif idx_pct is not None and idx_pct < 0 and up_ratio > 55:
        market["day_type"] = "stocks_only"
    else:
        market["day_type"] = "mixed"

    # 昨日炸板溢价
    market["zb_premium"] = None
    if prev is None or day.get("gap_before"):
        missing["zb_premium"] = "没有前一个交易日的面板（面板起点或中间缺日）"
    else:
        pcols = {c: i for i, c in enumerate(prev["cols"])}
        codes = [r[0] for r in prev["rows"] if r[pcols["zb"]] and not r[pcols["st"]] and not r[pcols["halt"]] and not r[pcols["nolimit"]]]
        traded = [_pct(live[c]) for c in codes if c in live]
        if traded:
            market["zb_premium"] = round(statistics.median(traded), 2)
        else:
            missing["zb_premium"] = "前一交易日没有炸板股"

    table, lead = theme_table(live, member, hist, mkt_mean)
    zt = [r for r in normal if r["zt"] and not r["st"]]
    top_lb = market.get("max_lb")
    lead["top"] = sorted([r["code"], int(r["lb"])] for r in zt if top_lb and r["lb"] == top_lb)
    lead["leaders"] = sorted(set(lead["l1"].values()) | {c for c, _lb in lead["top"]})
    day["themes"], day["lead"] = table, lead

    main_rows = [live[c] for c in ((member or {}).get("themes", {}).get(lead["main"] or "", {}).get("members") or []) if c in live]
    main_row = None
    if table and lead["main"]:
        main_row = next(dict(zip(THEME_COLS, r)) for r in table["rows"] if r[0] == lead["main"])
    market["main_theme"] = lead["main"]
    market["main_zt_count"] = main_row["zt"] if main_row else (None if table is None else 0)
    market["main_dt_count"] = main_row["dt"] if main_row else (None if table is None else 0)
    market["main_pullback"] = _mean([(r["h"] - r["c"]) / r["pc"] * 100 for r in main_rows])
    market["main_surge"] = _mean([(r["h"] / r["pc"] - 1) * 100 for r in main_rows])
    market["main_vwap_dev"] = _mean([(r["c"] / v - 1) * 100 for r in main_rows for v in [_vwap(r)] if v])
    y = hist.lead
    for key in ("main_premium", "leader_dt_count", "prev_top_dt", "top_leader_fading", "theme_direction"):
        market[key] = None
    if y is None or day.get("gap_before"):
        for key in ("main_premium", "leader_dt_count", "prev_top_dt", "top_leader_fading"):
            missing[key] = "没有前一个交易日的龙头名单（面板起点、中间缺日，或前一日还没算过）"
    else:
        market["main_premium"] = _mean([_pct(live[c]) for c in y.get("main_zt") or [] if c in live])
        market["leader_dt_count"] = sum(1 for c in y.get("leaders") or [] if c in live and live[c]["dt"])
        tops = y.get("top") or []
        market["prev_top_dt"] = any(c in live and live[c]["dt"] for c, _lb in tops)
        market["top_leader_fading"] = any(c in live and not live[c]["zt"] and live[c]["c"] < live[c]["pc"] for c, lb in tops if lb >= 3)
    if table is None:
        for key in ("main_theme", "main_zt_count", "main_dt_count", "main_pullback", "main_surge", "main_vwap_dev",
                    "main_premium", "theme_direction"):
            missing[key] = "本机没有题材成分快照"
    else:
        if main_row is None or main_row["zt"] < 5:
            market["theme_direction"] = "scattered"
        elif y is not None and y.get("main") == lead["main"]:
            market["theme_direction"] = "focused"
        else:
            market["theme_direction"] = "rotating"

    # 池内龙一距严重异动的最小剩余空间（百分点）
    rooms: list[float] = []
    if len(closes) >= 2:
        for code in lead["l1"].values():
            one = live.get(code)
            if one is None:
                continue
            series = hist.series(code, one["xr"], one["c"])
            room: Optional[float] = None
            for span, cap in ABN:
                if len(series) >= span and len(closes) >= span and series[-span] > 0 and closes[-span] > 0:
                    dev = (series[-1] / series[-span] - closes[-1] / closes[-span]) * 100
                    room = cap - dev if room is None else min(room, cap - dev)
            if room is not None:
                rooms.append(room)
    market["leader_abn_room"] = round(min(rooms), 2) if rooms else None
    if not rooms:
        missing["leader_abn_room"] = "龙头池里没有龙一，或龙一和指数不足 10 个面板日"
    market.update(gate.summary(market))
