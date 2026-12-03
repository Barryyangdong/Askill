"""战法回测引擎：按日期顺序逐日喂面板，T 日收盘后选股、T+1 成交、逐日判卖点。

没有前视：引擎是流式的，选股那一刻手里只有日期 ≤ T 的面板；日偏移取的是已经喂过的 T−1、T−2。
条件遇到 null 是「缺数据」（三值逻辑），既不当满足也不当不满足，单独记进样本去向。
成交口径（涨跌停价、税费）来自 limits.py，也就是 backtest/engines/china_a.py 的那一套。
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Iterable, Optional

from backtest.tactics.ast import catalog, condition_text
from backtest.tactics.limits import EPS, fee_rates_on
from backtest.tactics.panel import INDEX_KEY, KNOWN

HISTORY = 64            # 每只股票留多少根复权收盘（N 最大 60，加两天日偏移）
WARMUP_DAYS = 70        # 回测起点之前要预热多少个面板日
FUNNEL_ORDER = ["missing", "consecutive", "rank_cut", "no_buy_data", "halted", "limit_open", "ex_right", "holding",
                "counted"]
FUNNEL_LABEL = {
    "selected": "选中（条件满足，或因缺数据无法判定）",
    "missing": "条件缺数据，无法判定",
    "consecutive": "连续入选只算首次（前一交易日已入选）",
    "rank_cut": "排序后不在每天前几只里",
    "no_buy_data": "买入日还没有行情（面板只到这里）",
    "halted": "买入日停牌",
    "limit_open": "开盘涨停买不进",
    "ex_right": "持有期跨除权且无法复权，剔除",
    "holding": "还在持有，没有了结",
    "counted": "计入统计",
}
EXIT_REASON = {"board_break": "断板卖出", "stop_loss": "止损", "take_profit": "止盈", "trailing": "移动止损",
               "limit_broken": "炸板卖出", "expire": "到期卖出",
               "risk_clear": "风控清仓", "risk_reduce": "风控减仓", "panel_gap": "面板缺口，按缺口前收盘价了结"}
NEVER = "9999-12-31"


@dataclass
class Config:
    commission: float = 0.00025     # 佣金比例（单边）
    slippage: float = 0.001         # 滑点比例（买贵卖贱）
    ex_right: str = "adjust"        # adjust = 按除权因子复权；drop = 跨除权的样本剔除


@dataclass
class Leg:
    hold: int
    peak: float
    status: str = "open"            # open / done / ex_right
    pending: Optional[str] = None
    deferred: int = 0
    sell_date: Optional[str] = None
    sell_px: Optional[float] = None
    sell_at: Optional[str] = None   # open = 开盘成交；close = 盘中或收盘成交
    reason: Optional[str] = None
    ret: Optional[float] = None
    bench: Optional[float] = None


@dataclass
class Sample:
    event_date: str
    code: str
    name: str
    status: str                      # FUNNEL_ORDER 里除 holding / counted / ex_right 以外的，或 filled
    attempts_left: int = 0
    last_fail: str = ""
    buy_date: Optional[str] = None
    buy_px: Optional[float] = None
    buy_idx: int = -1
    bench_buy: Optional[float] = None
    factor: float = 1.0
    last_close: Optional[float] = None
    last_date: Optional[str] = None
    last_bench: Optional[float] = None
    legs: dict[int, Leg] = field(default_factory=dict)


@dataclass
class DayCtx:
    idx: int
    date: str
    rows: dict[str, dict]
    market: dict
    index: Optional[dict]
    pool_available: bool
    themes: dict[str, dict]


class Compiled:
    """一条条件：指标取值函数 + 比较 + 生效起点。"""

    def __init__(self, cond: dict, valid_from: str):
        self.cond = cond
        self.spec = catalog()[cond["ind"]]
        self.ind = cond["ind"]
        self.op = cond["op"]
        self.value = cond["value"]
        self.back = -int(cond.get("offset", 0))
        self.param = cond.get("param")
        self.valid_from = valid_from
        self.text = condition_text(cond)


def compare(value: Any, op: str, target: Any) -> Optional[bool]:
    if value is None:
        return None
    if isinstance(value, list):                       # 题材词
        if op == "is":
            return target in value
        hit = any(v in target for v in value)
        return hit if op == "in" else not hit
    if op == "is":
        return value == target
    if op == "in":
        return value in target
    if op == "not_in":
        return value not in target
    if op == "between":
        return target[0] <= value <= target[1]
    if op == ">=":
        return value >= target
    if op == "<=":
        return value <= target
    if op == ">":
        return value > target
    return value < target


def combine(results: Iterable[Optional[bool]], mode: str) -> Optional[bool]:
    """三值逻辑：all 里有一条不满足就是不满足，否则有缺数据就是缺数据；any 反过来。空 = 满足。"""
    unknown = False
    empty = True
    for r in results:
        empty = False
        if r is None:
            unknown = True
        elif mode == "all" and not r:
            return False
        elif mode == "any" and r:
            return True
    if empty:
        return True
    if unknown:
        return None
    return mode == "all"


class Engine:
    def __init__(self, tactic: dict, config: Optional[Config] = None, starts: Optional[dict[str, Optional[str]]] = None):
        """tactic 必须已校验并 normalize 过。starts：指标分组 → 本机实际起始日（None = 完全没有）。"""
        self.t = tactic
        self.cfg = config or Config()
        self.starts = starts or {}
        self.pool_exclude = [self._compile(c) for c in tactic["pool_exclude"]]
        self.timing = [self._compile(c) for c in tactic["timing"]["items"]]
        self.theme = [self._compile(c) for c in tactic["theme"]["items"]] if tactic["scope"] == "theme" else []
        self.stock = [self._compile(c) for c in tactic["stock"]["items"]]
        rank = tactic["rank"]
        rank_cond = {"ind": rank["by"], "op": ">=", "value": 0, "offset": 0}
        if rank.get("param") is not None:
            rank_cond["param"] = rank["param"]
        self.rank = self._compile(rank_cond)
        self.holds = sorted(tactic["hold_days"])
        self.exits = {e["type"]: e for e in tactic["exits"]}
        self.recent: deque[DayCtx] = deque(maxlen=3)
        self.hist: dict[str, deque] = {}
        self.cum: dict[str, float] = {}
        self.idx = -1
        self.pending: list[Sample] = []
        self.open: list[Sample] = []
        self.samples: list[Sample] = []
        self.funnel = {k: 0 for k in ["selected", "missing", "consecutive", "rank_cut"]}
        self.passed_before_rank = 0
        self.missing_by_condition: dict[str, int] = {}
        self.missing_examples: list[dict] = []
        self.prev_passed: set[str] = set()
        self.event_days: list[str] = []
        self.timing_blocked_days = 0
        self.timing_missing_days = 0
        self.daily_market_ret: dict[str, Optional[float]] = {}

    def _compile(self, cond: dict) -> Compiled:
        group = catalog()[cond["ind"]]["group"]
        start = self.starts.get(group, "0000-00-00") if self.starts else "0000-00-00"
        return Compiled(cond, start or NEVER)

    def conditions(self) -> list[tuple[str, Compiled]]:
        out = [("股票池", c) for c in self.pool_exclude] + [("择时", c) for c in self.timing]
        out += [("择题材", c) for c in self.theme] + [("择股", c) for c in self.stock]
        return out + [("排序依据", self.rank)]

    # ── 逐日 ──

    def feed(self, day: dict, mode: str) -> None:
        """mode：warm = 只进历史；seed = 只算「前一日已入选」；select = 选股；after = 只推进持仓。"""
        ctx = self._ingest(day)
        self._fill_pending(ctx)
        self._update_positions(ctx)
        if mode in ("seed", "select"):
            self._select(ctx, record=mode == "select")
        else:
            self.prev_passed = set()

    def _ingest(self, day: dict) -> DayCtx:
        self.idx += 1
        cols = day["cols"]
        rows = {r[0]: dict(zip(cols, r)) for r in day["rows"]}
        themes: dict[str, list[dict]] = {}
        for code, row in rows.items():
            xr = row["xr"]
            hist = self.hist.get(code)
            if hist is None:
                hist = self.hist[code] = deque(maxlen=HISTORY)
                self.cum[code] = 1.0
            if xr is None:
                hist.clear()
                self.cum[code] = 1.0
            else:
                self.cum[code] *= xr
            cum = self.cum[code]
            hist.append((self.idx, row["c"] * cum, row["o"] * cum if row["o"] > 0 else None, bool(row["zt"])))
            if row["tags"] and row["zt"]:
                for tag in row["tags"]:
                    themes.setdefault(tag, []).append(row)
        table: dict[str, dict] = {}
        for tag, members in themes.items():
            known = all(m["lb"] is not None for m in members)
            ordered = sorted(members, key=lambda m: (-(m["lb"] or 0), m["first_seal"] if m["first_seal"] is not None else 9999, m["code"]))
            table[tag] = {"count": len(members), "max_lb": max(m["lb"] for m in members) if known else None,
                          "rank": {m["code"]: i + 1 for i, m in enumerate(ordered)} if known else {}}
        index = (day.get("index") or {}).get(INDEX_KEY)
        ctx = DayCtx(self.idx, day["date"], rows, day.get("market") or {}, index,
                     bool((day.get("pool") or {}).get("available")), table)
        self.recent.append(ctx)
        return ctx

    def _ctx(self, back: int) -> Optional[DayCtx]:
        return self.recent[-1 - back] if len(self.recent) > back else None

    # ── 指标 ──

    def value(self, c: Compiled, code: Optional[str], tag: Optional[str] = None) -> Any:
        ctx = self._ctx(c.back)
        if ctx is None or ctx.date < c.valid_from:
            return None
        layer = c.spec["layer"]
        if layer == "market":
            return ctx.market.get(c.ind)
        if layer == "theme":
            if not ctx.pool_available or tag is None:
                return None
            info = ctx.themes.get(tag)
            if c.ind == "theme_zt_count":
                return info["count"] if info else 0
            if c.ind == "theme_max_lb":
                return info["max_lb"] if info else 0
            return info["rank"].get(code) if info else None
        row = ctx.rows.get(code or "")
        if row is None:
            return None
        ind = c.ind
        if ind in ("zt", "zb", "yz", "dt", "touch_dt", "st"):
            return bool(row[ind])
        if ind == "lb":
            return row["lb"]
        if ind == "board":
            return row["board"]
        if ind == "list_days":
            return row["ld"] if row["ld"] < KNOWN else None
        if ind in ("first_seal", "seal_fund", "broken_times", "turnover", "float_cap"):
            return row[ind]
        if ind == "reason_tag":
            return row["tags"]
        if ind == "amount":
            return row["amt"] / 1e8
        if ind in ("pct", "open_pct", "amp", "close_pos"):
            if row["halt"] or row["pc"] <= 0:
                return None
            if ind == "pct":
                return (row["c"] / row["pc"] - 1) * 100
            if ind == "open_pct":
                return (row["o"] / row["pc"] - 1) * 100
            if ind == "amp":
                return (row["h"] - row["l"]) / row["pc"] * 100
            return None if row["h"] - row["l"] < EPS else (row["c"] - row["l"]) / (row["h"] - row["l"]) * 100
        return self._history_value(ind, c.param, code or "", ctx, c.back)

    def _history_value(self, ind: str, n: Optional[int], code: str, ctx: DayCtx, back: int) -> Any:
        hist = self.hist.get(code)
        if not hist:
            return None
        pos = len(hist) - 1 - back
        if pos < 0 or hist[pos][0] != ctx.idx:
            return None
        if ind == "close_vs_prev_open":
            if pos < 1 or hist[pos - 1][0] != ctx.idx - 1 or hist[pos - 1][2] is None:
                return None
            return (hist[pos][1] / hist[pos - 1][2] - 1) * 100
        if n is None:
            return None
        if ind == "ret_n":
            if pos < n or hist[pos - n][0] != ctx.idx - n or hist[pos - n][1] <= 0:
                return None
            return (hist[pos][1] / hist[pos - n][1] - 1) * 100
        first = pos - n + 1
        if first < 0 or hist[first][0] != ctx.idx - n + 1:
            return None
        window = [hist[i] for i in range(first, pos + 1)]
        if ind == "zt_count_n":
            return sum(1 for item in window if item[3])
        closes = [item[1] for item in window]
        if ind == "new_high_n":
            return closes[-1] >= max(closes) - EPS
        if ind == "ma_dist_n":
            mean = sum(closes) / n
            return (closes[-1] / mean - 1) * 100 if mean > 0 else None
        return None

    def _eval(self, c: Compiled, code: Optional[str], tag: Optional[str] = None) -> Optional[bool]:
        return compare(self.value(c, code, tag), c.op, c.value)

    def _theme_result(self, ctx: DayCtx, code: str, row: dict) -> Optional[bool]:
        if not self.theme:
            return True
        tags = row["tags"]
        if not tags:
            # 当天有涨停池而这只票没涨停：它不属于任何题材；其余情况（没有快照、涨停了但池里没有它）是缺数据
            return False if ctx.pool_available and not row["zt"] else None
        mode = self.t["theme"]["mode"]
        return combine((combine((self._eval(c, code, tag) for c in self.theme), mode) for tag in tags), "any")

    # ── 选股 ──

    def _select(self, ctx: DayCtx, record: bool) -> None:
        timing = combine((self._eval(c, None) for c in self.timing), self.t["timing"]["mode"])
        if record:
            self.event_days.append(ctx.date)
        if timing is False:
            self.prev_passed = set()
            if record:
                self.timing_blocked_days += 1
            return
        if timing is None and record:
            self.timing_missing_days += 1
        passed: list[str] = []
        missing: list[str] = []
        stock_mode = self.t["stock"]["mode"]
        for code, row in ctx.rows.items():
            if row["halt"]:
                continue
            excluded = combine((self._eval(c, code) for c in self.pool_exclude), "any") if self.pool_exclude else False
            if excluded:
                continue
            stock = combine((self._eval(c, code) for c in self.stock), stock_mode)
            if stock is False:
                continue
            theme = self._theme_result(ctx, code, row)
            if theme is False:
                continue
            if timing is None or excluded is None or stock is None or theme is None:
                missing.append(code)
            else:
                passed.append(code)
        prev_passed, self.prev_passed = self.prev_passed, set(passed)
        if not record:
            return
        self.funnel["selected"] += len(passed) + len(missing)
        self.funnel["missing"] += len(missing)
        self.passed_before_rank += len(passed)
        for code in missing:
            self._note_missing(ctx, code)
        rank = self.t["rank"]
        fresh = passed
        if rank["skip_prev_selected"]:
            fresh = [c for c in passed if c not in prev_passed]
            self.funnel["consecutive"] += len(passed) - len(fresh)
        sign = -1 if rank["dir"] == "desc" else 1
        keyed = []
        for code in fresh:
            v = self.value(self.rank, code)
            keyed.append((v is None, sign * v if v is not None else 0, code))
        keyed.sort()
        self.funnel["rank_cut"] += max(0, len(keyed) - rank["top"])
        for _none, _v, code in keyed[:rank["top"]]:
            sample = Sample(ctx.date, code, ctx.rows[code]["name"], "pending", attempts_left=self.t["fill"]["defer_days"])
            self.samples.append(sample)
            self.pending.append(sample)

    def _note_missing(self, ctx: DayCtx, code: str) -> None:
        row = ctx.rows[code]
        blamed: list[str] = []
        for _where, c in self.conditions()[:-1]:
            if c.spec["layer"] == "theme":
                if not row["tags"] or any(self.value(c, code, tag) is None for tag in row["tags"]):
                    blamed.append(c.text)
            elif self.value(c, code if c.spec["layer"] == "stock" else None) is None:
                blamed.append(c.text)
        for text in blamed:
            self.missing_by_condition[text] = self.missing_by_condition.get(text, 0) + 1
        if len(self.missing_examples) < 50:
            self.missing_examples.append({"event_date": ctx.date, "code": code, "name": row["name"], "conditions": blamed})

    # ── 买入 ──

    def fill_check(self, s: Sample, ctx: DayCtx) -> tuple[str, float]:
        """这一天能不能按成交假设买进。→ (买不进的原因，能买进时是空串；成交价，含滑点、不超过涨停价)。"""
        fill = self.t["fill"]
        slip = self.cfg.slippage
        row: dict = ctx.rows.get(s.code) or {}
        if not row or row["halt"]:
            return "halted", 0.0
        px = row["o"] if fill["at"] == "open" else row["c"]
        up = row["up"]
        limited = up is not None and not row["nolimit"]
        if limited and fill["skip_limit_open"] and (px >= up - EPS or px * (1 + slip) > up + EPS):
            return "limit_open", 0.0
        buy = px * (1 + slip)
        return "", min(buy, up) if limited else buy

    def fill_apply(self, s: Sample, ctx: DayCtx, buy: float) -> None:
        fill = self.t["fill"]
        row = ctx.rows[s.code]
        s.status, s.buy_date, s.buy_px, s.buy_idx = "filled", ctx.date, buy, ctx.idx
        if ctx.index:
            s.bench_buy = ctx.index["o"] if fill["at"] == "open" else ctx.index["c"]
        peak = max(buy, row["h"]) if fill["at"] == "open" else buy
        s.legs = {h: Leg(h, peak) for h in self.holds}
        s.last_close, s.last_date = row["c"], ctx.date
        s.last_bench = ctx.index["c"] if ctx.index else None
        # 买入当天不能卖（T+1）：当天收盘就断板 / 炸板的，最早次日开盘卖
        for leg in s.legs.values():
            if "board_break" in self.exits and not row["zt"]:
                leg.pending = "board_break"
            elif "limit_broken" in self.exits and row["zb"]:
                leg.pending = "limit_broken"

    def _fill_pending(self, ctx: DayCtx) -> None:
        still: list[Sample] = []
        for s in self.pending:
            fail, buy = self.fill_check(s, ctx)
            if fail:
                if s.attempts_left > 0:
                    s.attempts_left -= 1
                    s.last_fail = fail
                    still.append(s)
                else:
                    s.status = fail
                continue
            self.fill_apply(s, ctx, buy)
            self.open.append(s)
        self.pending = still

    # ── 卖出 ──

    def _can_sell(self, px: float, row: dict) -> bool:
        if not self.t["defer_on_limit_down"] or row["nolimit"] or row["dn"] is None:
            return True
        return px > row["dn"] + EPS and px * (1 - self.cfg.slippage) >= row["dn"] - EPS

    def _sell_from_open(self, row: dict) -> Optional[tuple[float, str]]:
        if self._can_sell(row["o"], row):
            return row["o"], "open"
        # 开盘封在跌停、盘中打开过：按收盘价卖（日线看不到打开的时刻）
        if row["dn"] is not None and row["h"] > row["dn"] + EPS and self._can_sell(row["c"], row):
            return row["c"], "close"
        return None

    def _close(self, s: Sample, leg: Leg, ctx: DayCtx, px: float, at: str, reason: str) -> None:
        cfg = self.cfg
        buy_rates = fee_rates_on(date.fromisoformat(s.buy_date or ctx.date))
        sell_rates = fee_rates_on(date.fromisoformat(ctx.date))
        cost = (s.buy_px or 0.0) * (1 + cfg.commission + buy_rates["transfer_fee"] + buy_rates["stamp_tax_buy"])
        fill = px * (1 - cfg.slippage)
        proceeds = fill * s.factor * (1 - cfg.commission - sell_rates["transfer_fee"] - sell_rates["stamp_tax_sell"])
        leg.status, leg.sell_date, leg.sell_px, leg.reason, leg.sell_at = "done", ctx.date, fill, reason, at
        leg.ret = (proceeds / cost - 1) * 100
        if s.bench_buy and ctx.index:
            leg.bench = (ctx.index["o" if at == "open" else "c"] / s.bench_buy - 1) * 100

    def _update_positions(self, ctx: DayCtx) -> None:
        keep: list[Sample] = []
        for s in self.open:
            if s.buy_idx == ctx.idx:
                keep.append(s)
                continue
            self._step(s, ctx)
            if any(leg.status == "open" for leg in s.legs.values()):
                keep.append(s)
        self.open = keep

    def _step(self, s: Sample, ctx: DayCtx) -> None:
        row = ctx.rows.get(s.code)
        if row is None:
            return
        legs = [leg for leg in s.legs.values() if leg.status == "open"]
        xr = row["xr"]
        if xr is None or (abs(xr - 1.0) > 1e-9 and self.cfg.ex_right == "drop"):
            for leg in legs:
                leg.status = "ex_right"
                leg.reason = "除权因子未知（面板缺口）" if xr is None else "持有期跨除权日"
            return
        s.factor *= xr
        k = ctx.idx - s.buy_idx
        if row["halt"]:
            return
        f = s.factor
        buy = s.buy_px or 0.0
        o, h, low, c = row["o"], row["h"], row["l"], row["c"]
        s.last_close, s.last_date = c * f, ctx.date
        s.last_bench = ctx.index["c"] if ctx.index else None
        expire_open = self.t["expire_at"] == "open"
        for leg in legs:
            done = False
            # 1) 开盘：顺延下来的卖单、到期开盘卖
            if leg.pending or (k >= leg.hold):
                reason = leg.pending or "expire"
                if leg.pending or expire_open or k > leg.hold:
                    sold = self._sell_from_open(row)
                    if sold is None:
                        leg.pending, leg.deferred = reason, leg.deferred + 1
                        leg.peak = max(leg.peak, h * f)
                        continue
                    self._close(s, leg, ctx, sold[0], sold[1], reason)
                    done = True
            # 2) 盘中：止损、移动止损、止盈（同一天都触发时按下跌的先成交，保守）
            if not done:
                down: list[tuple[float, str]] = []
                if "stop_loss" in self.exits:
                    level = buy * (1 - self.exits["stop_loss"]["pct"] / 100) / f
                    if low <= level + EPS:
                        down.append((min(o, level), "stop_loss"))
                if "trailing" in self.exits:
                    level = leg.peak * (1 - self.exits["trailing"]["pct"] / 100) / f
                    if low <= level + EPS:
                        down.append((min(o, level), "trailing"))
                hit: Optional[tuple[float, str]] = max(down) if down else None
                if hit is None and "take_profit" in self.exits:
                    level = buy * (1 + self.exits["take_profit"]["pct"] / 100) / f
                    if h >= level - EPS:
                        hit = (max(o, level), "take_profit")
                if hit is not None:
                    if self._can_sell(hit[0], row):
                        self._close(s, leg, ctx, hit[0], "close", hit[1])
                    else:
                        leg.pending, leg.deferred = hit[1], leg.deferred + 1
                    done = True
            # 3) 收盘：断板、炸板、到期收盘卖
            if not done:
                reason = ""
                if "board_break" in self.exits and not row["zt"]:
                    if self.exits["board_break"].get("when", "same_day") == "observe":
                        leg.pending = "board_break"
                    else:
                        reason = "board_break"
                if not reason and not leg.pending and "limit_broken" in self.exits and row["zb"]:
                    reason = "limit_broken"
                if not reason and not leg.pending and k >= leg.hold and not expire_open:
                    reason = "expire"
                if reason:
                    if self._can_sell(c, row):
                        self._close(s, leg, ctx, c, "close", reason)
                    else:
                        leg.pending, leg.deferred = reason, leg.deferred + 1
            leg.peak = max(leg.peak, h * f)

    # ── 收尾 ──

    def finish(self) -> None:
        for s in self.pending:
            s.status = "no_buy_data"
        self.pending = []
