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

from backtest.tactics import extras, intraday
from backtest.tactics.ast import catalog, condition_text
from backtest.tactics.limits import EPS, fee_rates_on
from backtest.tactics.panel import INDEX_KEY, KNOWN

HISTORY = 64            # 每只股票留多少根复权收盘（N 最大 60，加两天日偏移）
WARMUP_DAYS = 70        # 回测起点之前要预热多少个面板日
FUNNEL_ORDER = ["missing", "consecutive", "rank_cut", "no_buy_data", "halted", "limit_open", "no_minute", "no_trigger",
                "ex_right", "holding", "counted"]
FUNNEL_LABEL = {
    "selected": "选中（条件满足，或因缺数据无法判定）",
    "missing": "条件缺数据，无法判定",
    "consecutive": "连续入选只算首次（前一交易日已入选）",
    "rank_cut": "排序后不在每天前几只里",
    "no_buy_data": "买入日还没有行情（面板只到这里）",
    "halted": "买入日停牌",
    "limit_open": "开盘涨停买不进",
    "no_minute": "缺分钟数据（买入日这只股票不在分钟池，或分钟线还没回补到那天）",
    "no_trigger": "盘中买点没有触发",
    "ex_right": "持有期跨除权且无法复权，剔除",
    "holding": "还在持有，没有了结",
    "counted": "计入统计",
}
EXIT_REASON = {"board_break": "断板卖出", "stop_loss": "止损", "take_profit": "止盈", "trailing": "移动止损",
               "limit_broken": "炸板卖出", "expire": "到期卖出", "below_vwap": "跌破分时均价", "theme_fade": "题材退潮",
               "custom": "自定义条件卖出", "risk_intraday": "盘中风控卖出",
               "risk_clear": "风控清仓", "risk_reduce": "风控减仓", "risk_sell": "风控卖出（持仓条件满足）", "panel_gap": "面板缺口，按缺口前收盘价了结"}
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
    peak_idx: int = -1              # 买入后最高价最近一次被刷新是哪天（引擎的日序号）
    watch: Optional[int] = None     # 断板观察还剩几个交易日
    force: Optional[list] = None    # 模式的盘中风控定下的卖出：[价, 原因]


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
    theme: Optional[str] = None      # 入选当天的主题材（题材退潮卖点用）
    buy_time: Optional[int] = None   # 盘中买入的时刻（HHMM）
    buy_group: Optional[int] = None  # 触发的是第几个买点组（从 0 数）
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
    modern: bool = False                       # 题材来自成分快照（否则是涨停原因里的题材词）
    by_code: dict[str, list[str]] = field(default_factory=dict)
    members: dict[str, list[str]] = field(default_factory=dict)
    lead: dict = field(default_factory=dict)
    minute: Optional[dict] = None              # 代码 → 分钟线；None = 这天没有挂分钟数据
    cache: dict = field(default_factory=dict)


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


THEME_COL = {"theme_pct": "pct", "theme_zt_count": "zt", "theme_dt_count": "dt", "theme_size": "n", "theme_zt_ratio": "zt_ratio",
             "theme_up_ratio": "up_ratio", "theme_max_lb": "max_lb", "theme_in_pool": "in_pool", "theme_pool_day": "pool_day",
             "theme_pool_intraday": "pool_am", "theme_level": "level", "theme_level_chg": "level_chg", "theme_vane": "vane",
             "theme_vs_market": "vs_mkt", "theme_outlook": "stage", "theme_kind": "kind", "theme_second_lb": "second_lb",
             "theme_zt_chg_since_pool": "entry_chg", "theme_top_tie": "top_tie", "theme_leader_fading": "leader_fading"}
ZERO_WHEN_ABSENT = ("theme_zt_count", "theme_max_lb", "theme_dt_count", "theme_size")
HOLDING_INDS = ("hold_float_pct", "hold_peak_pct", "hold_drawdown_pct", "hold_days", "hold_no_high_days")
ROLL_MIN_DAYS = 120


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
        self.groups = [[self._compile(c) for c in g["items"]] for g in tactic.get("buy_groups") or []]
        rank = tactic["rank"]
        rank_cond = {"ind": rank["by"], "op": ">=", "value": 0, "offset": 0}
        if rank.get("param") is not None:
            rank_cond["param"] = rank["param"]
        self.rank = self._compile(rank_cond)
        self.holds = sorted(tactic["hold_days"])
        self.exits = {e["type"]: e for e in tactic["exits"]}
        self.custom = [self._compile(c) for c in (self.exits.get("custom") or {}).get("items", [])]
        self.needs_minute = bool(self.groups) or "below_vwap" in self.exits
        self.recent: deque[DayCtx] = deque(maxlen=3)
        self.hist: dict[str, deque] = {}
        self.cum: dict[str, float] = {}
        self.theme_hist: dict[str, deque] = {}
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
        self.minute_missing_days = 0            # 要用分钟线判卖点、而那天这只持仓没有分钟线的「持仓·日」数
        self.daily_market_ret: dict[str, Optional[float]] = {}
        self._fills: dict[tuple[str, int], dict] = {}

    def _compile(self, cond: dict) -> Compiled:
        group = catalog()[cond["ind"]]["group"]
        start = self.starts.get(group, "0000-00-00") if self.starts else "0000-00-00"
        return Compiled(cond, start or NEVER)

    def conditions(self) -> list[tuple[str, Compiled]]:
        out = [("股票池", c) for c in self.pool_exclude] + [("择时", c) for c in self.timing]
        out += [("择题材", c) for c in self.theme] + [("择股", c) for c in self.stock]
        out += [(f"盘中买点组 {i + 1}", c) for i, g in enumerate(self.groups) for c in g]
        out += [("自定义卖出条件", c) for c in self.custom if c.spec["layer"] != "holding"]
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
        table_raw, member = day.get("themes"), day.get("membership")
        modern = bool(table_raw and member)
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
            hist.append((self.idx, row["c"] * cum, row["o"] * cum if row["o"] > 0 else None, bool(row["zt"]),
                         row["vol"] / cum if cum > 0 else row["vol"]))
            if not modern and row["tags"] and row["zt"]:
                for tag in row["tags"]:
                    themes.setdefault(tag, []).append(row)
        table: dict[str, dict] = {}
        by_code: dict[str, list[str]] = {}
        members: dict[str, list[str]] = {}
        if modern and table_raw is not None and member is not None:
            tcols = table_raw["cols"]
            table = {r[0]: dict(zip(tcols, r)) for r in table_raw["rows"]}
            by_code = member["by_code"]
            members = {name: member["themes"][name]["members"] for name in table if name in member["themes"]}
            for name, info in table.items():
                th = self.theme_hist.get(name)
                if th is None:
                    th = self.theme_hist[name] = deque(maxlen=HISTORY)
                th.append((self.idx, info["cum"], bool(info["in_pool"])))
        else:
            for tag, ms in themes.items():
                known = all(m["lb"] is not None for m in ms)
                table[tag] = {"zt": len(ms), "max_lb": max(m["lb"] for m in ms) if known else None}
                members[tag] = [m["code"] for m in ms]
        index = (day.get("index") or {}).get(INDEX_KEY)
        ctx = DayCtx(self.idx, day["date"], rows, day.get("market") or {}, index,
                     bool((day.get("pool") or {}).get("available")), table, modern, by_code, members,
                     day.get("lead") or {}, day.get("minute"))
        self.recent.append(ctx)
        return ctx

    def _ctx(self, back: int) -> Optional[DayCtx]:
        return self.recent[-1 - back] if len(self.recent) > back else None

    # ── 题材 ──

    def themes_of(self, ctx: DayCtx, code: str) -> list[str]:
        if ctx.modern:
            return [n for n in ctx.by_code.get(code, ()) if n in ctx.themes]
        row = ctx.rows.get(code)
        return list(row["tags"]) if row and row["tags"] and row["zt"] else []

    def primary(self, ctx: DayCtx, code: str) -> Optional[str]:
        """主题材：这只股票所属题材里当日涨停家数最多的，平手取题材涨幅高的，再平手按名称。"""
        key = ("primary", code)
        if key not in ctx.cache:
            names = self.themes_of(ctx, code)
            ctx.cache[key] = min(names, key=lambda n: (-(ctx.themes[n].get("zt") or 0), -(ctx.themes[n].get("pct") or 0.0), n)) \
                if names else None
        return ctx.cache[key]

    def _members(self, ctx: DayCtx, name: str) -> list[dict]:
        key = ("members", name)
        if key not in ctx.cache:
            ctx.cache[key] = [ctx.rows[c] for c in ctx.members.get(name, ()) if c in ctx.rows and not ctx.rows[c]["halt"]]
        return ctx.cache[key]

    @staticmethod
    def _seal(row: dict) -> Optional[int]:
        return row["first_seal"] if row["first_seal"] is not None else row.get("mfs")

    def _lb_order(self, ctx: DayCtx, name: str) -> Optional[dict[str, int]]:
        """题材内涨停股按连板数排名（1 = 龙一）：连板数多的在前，同板数先封的在前，再按代码。连板数数不全是 None。"""
        key = ("lb_order", name)
        if key not in ctx.cache:
            zts = [m for m in self._members(ctx, name) if m["zt"] and (not ctx.modern or not m["st"])]
            if any(m["lb"] is None for m in zts):
                ctx.cache[key] = None
            else:
                order = sorted(zts, key=lambda m: (-m["lb"], self._seal(m) if self._seal(m) is not None else 9999, m["code"]))
                ctx.cache[key] = {m["code"]: i + 1 for i, m in enumerate(order)}
        return ctx.cache[key]

    def _theme_value(self, c: Compiled, ctx: DayCtx, code: Optional[str], tag: Optional[str], back: int) -> Any:
        if tag is None or (not ctx.modern and not ctx.pool_available):
            return None
        info = ctx.themes.get(tag)
        ind = c.ind
        if ind == "theme_rank":
            order = self._lb_order(ctx, tag) if info else None
            return order.get(code or "") if order else None
        if info is None:
            return 0 if ind in ZERO_WHEN_ABSENT else None
        if ind in THEME_COL:
            return info.get(THEME_COL[ind])
        if ind == "theme_pool_new":
            return bool(info.get("in_pool")) and info.get("pool_day") == 1 if "in_pool" in info else None
        if ind == "theme_strength":
            level = info.get("level")
            return None if level is None else "strong" if level >= 4 else "mid" if level >= 2 else "weak"
        if ind == "theme_lb_ge_n":
            if "lbs" not in info:
                return None
            if not info["zt"]:
                return 0
            return None if info["lbs"] is None else sum(1 for v in info["lbs"] if v >= (c.param or 1))
        if ind in ("theme_ret_n", "theme_hot_days_n"):
            th, n = self.theme_hist.get(tag), int(c.param or 0)
            if not th or n <= 0:
                return None
            pos = len(th) - 1 - back
            if pos < 0 or th[pos][0] != ctx.idx:
                return None
            if ind == "theme_ret_n":
                if pos < n or th[pos - n][0] != ctx.idx - n or not th[pos - n][1]:
                    return None
                return (th[pos][1] / th[pos - n][1] - 1) * 100
            first = pos - n + 1
            if first < 0 or th[first][0] != ctx.idx - n + 1:
                return None
            return sum(1 for i in range(first, pos + 1) if th[i][2])
        return None

    # ── 指标 ──

    def value(self, c: Compiled, code: Optional[str], tag: Optional[str] = None) -> Any:
        ctx = self._ctx(c.back)
        if ctx is None or ctx.date < c.valid_from:
            return None
        layer = c.spec["layer"]
        if layer == "market":
            return ctx.market.get(c.ind)
        if layer == "theme":
            return self._theme_value(c, ctx, code, tag, c.back)
        if layer != "stock":
            return None
        row = ctx.rows.get(code or "")
        if row is None:
            return None
        ind = c.ind
        if ind in extras.IDS:                          # 自选、指数成分、市盈率 / 市净率：不在面板文件里（extras.py）
            return extras.active().value(ind, code or "", ctx.date, row, c.value)
        if ind == "mkt_top_lb":
            if not row["zt"]:
                return False
            top = ctx.market.get("max_lb")
            return None if row["lb"] is None or top is None else (row["lb"] >= 2 and row["lb"] == top)
        if ind in ("zt", "zb", "yz", "dt", "touch_dt", "st"):
            return bool(row[ind])
        if ind == "lb":
            return row["lb"]
        if ind == "board":
            return row["board"]
        if ind == "list_days":
            return row["ld"] if row["ld"] < KNOWN else None
        if ind == "first_seal":
            return self._seal(row)
        if ind == "broken_times":
            return row["broken_times"] if row["broken_times"] is not None else row.get("mot")
        if ind == "seal_fund":
            return row["seal_fund"]
        fs, ts = row.get("fs"), row.get("ts")
        if ind == "turnover":
            return row["vol"] / (fs * 1e4) * 100 if fs else row["turnover"]
        if ind == "float_cap":
            return fs * row["c"] / 1e4 if fs else row["float_cap"]
        if ind == "total_cap":
            return ts * row["c"] / 1e4 if ts else None
        if ind == "reason_tag":
            return row["tags"]
        if ind == "lhb":
            return row.get("lhb")
        if ind == "lhb_seat_type":
            return row.get("seat")
        if ind == "lhb_hot_money":
            return row.get("hot")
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
        if ind in ("zt_count_1y", "seal_rate_1y"):
            if row.get("n250") is None or row["n250"] < ROLL_MIN_DAYS:
                return None
            if ind == "zt_count_1y":
                return row["zt250"]
            return row["zt250"] / row["touch250"] * 100 if row["touch250"] else 0.0
        if ind == "mkt_pct_rank":
            return self._market_rank(ctx).get(code or "")
        if ind == "mkt_ztn_top":
            mine = self._zt_n(code or "", c.param, ctx, c.back)
            best = self._market_ztn(ctx, int(c.param or 0), c.back)
            return None if mine is None or best is None else (best >= 1 and mine == best)
        if ind in ("status_tag", "theme_role", "theme_pct_rank", "theme_lb_rank", "theme_seal_rank", "challenger_after_3",
                   "theme_ztn_rank", "theme_ztn_tie"):
            return self._in_theme(ind, c.param, code or "", row, ctx, c.back)
        return self._history_value(ind, c.param, code or "", ctx, c.back)

    def _market_rank(self, ctx: DayCtx) -> dict[str, int]:
        if "mkt_rank" not in ctx.cache:
            live = [(-(r["c"] / r["pc"] - 1), code) for code, r in ctx.rows.items() if not r["halt"] and r["pc"] > 0]
            live.sort()
            ctx.cache["mkt_rank"] = {code: i + 1 for i, (_v, code) in enumerate(live)}
        return ctx.cache["mkt_rank"]

    def _zt_n(self, code: str, n: Optional[int], ctx: DayCtx, back: int) -> Optional[int]:
        value = self._history_value("zt_count_n", n, code, ctx, back)
        return value if isinstance(value, int) else None

    def _market_ztn(self, ctx: DayCtx, n: int, back: int) -> Optional[int]:
        key = ("mkt_ztn", n)
        if key not in ctx.cache:
            counts = [v for v in (self._zt_n(code, n, ctx, back) for code, r in ctx.rows.items() if not r["halt"]) if v is not None]
            ctx.cache[key] = max(counts) if counts else None
        return ctx.cache[key]

    def _in_theme(self, ind: str, n: Optional[int], code: str, row: dict, ctx: DayCtx, back: int) -> Any:
        """个股在主题材里的位置。没有题材数据是缺数据；有题材数据而这只股票不属于任何题材时，排名类是缺数据、标签类是 none。"""
        if not ctx.modern and not ctx.pool_available:
            return None
        name = self.primary(ctx, code)
        if name is None:
            return "none" if ind in ("status_tag", "theme_role") else None
        info = ctx.themes[name]
        ms = self._members(ctx, name)
        if ind == "theme_pct_rank":
            if row["halt"] or row["pc"] <= 0:
                return None
            mine = row["c"] / row["pc"]
            return 1 + sum(1 for m in ms if m["pc"] > 0 and m["c"] / m["pc"] > mine + 1e-12)
        if ind in ("theme_ztn_rank", "theme_ztn_tie"):
            mine_n = self._zt_n(code, n, ctx, back)
            if mine_n is None:
                return None
            counts = [v for v in (self._zt_n(m["code"], n, ctx, back) for m in ms) if v is not None]
            return 1 + sum(1 for v in counts if v > mine_n) if ind == "theme_ztn_rank" else sum(1 for v in counts if v == mine_n)
        order = self._lb_order(ctx, name)
        if ind == "theme_seal_rank":
            if not row["zt"] or self._seal(row) is None:
                return None
            sealed = sorted((self._seal(m), m["code"]) for m in ms if m["zt"] and self._seal(m) is not None)
            return 1 + sealed.index((self._seal(row), code))
        if order is None:
            return None
        rank = order.get(code)
        if ind == "theme_lb_rank":
            return rank
        if ind == "theme_role":
            return "none" if rank is None else "l1" if rank == 1 else "l2" if rank == 2 else "follow"
        if ind == "challenger_after_3":
            if not row["zt"] or row["lb"] is None or row["lb"] < 3:
                return None
            return any(m["zt"] and m["code"] != code and (m["lb"] or 0) >= row["lb"] - 1 for m in ms)
        # status_tag
        top = {c for c, lb in ctx.lead.get("top") or [] if lb >= 2}
        if code in top or (not ctx.modern and row["zt"] and row["lb"] and row["lb"] >= 2 and row["lb"] == ctx.market.get("max_lb")):
            return "mkt_leader"
        in_pool = bool(info.get("in_pool")) if ctx.modern else True
        if in_pool and rank == 1:
            return "theme_leader"
        if in_pool and rank == 2:
            return "theme_second"
        if in_pool and not row["halt"] and row["pc"] > 0:
            mine = row["c"] / row["pc"]
            if 1 + sum(1 for m in ms if m["pc"] > 0 and m["c"] / m["pc"] > mine + 1e-12) <= 3:
                return "front"
        return "none"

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
        if ind == "vol_ratio":
            if pos < 5 or hist[pos - 5][0] != ctx.idx - 5:
                return None
            before = [hist[i][4] for i in range(pos - 5, pos)]
            if min(before) <= 0:                               # 前 5 日里有停牌
                return None
            return hist[pos][4] / (sum(before) / 5)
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
        tags = self.themes_of(ctx, code)
        if not tags:
            if ctx.modern:
                return False
            # 当天有涨停池而这只票没涨停：它不属于任何题材；其余情况（没有快照、涨停了但池里没有它）是缺数据
            return False if ctx.pool_available and not row["zt"] else None
        mode = self.t["theme"]["mode"]
        return combine((combine((self._eval(c, code, tag) for c in self.theme), mode) for tag in tags), "any")

    # ── 选股 ──

    def screen(self, ctx: DayCtx) -> tuple[Optional[bool], list[str], list[str]]:
        """盘后选股层（股票池、择时、择题材、择股）对这一天的判定：(择时结果, 满足的代码, 因缺数据无法判定的代码)。
        择时不满足时后两项为空；停牌的股票不参与。不排序、不去连续入选。"""
        timing = combine((self._eval(c, None) for c in self.timing), self.t["timing"]["mode"])
        if timing is False:
            return False, [], []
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
        return timing, passed, missing

    def ranked(self, codes: Iterable[str]) -> list[tuple[str, Any]]:
        """按排序依据排好：[(代码, 排序读数)]。读数缺的排在最后，同值按代码。"""
        sign = -1 if self.t["rank"]["dir"] == "desc" else 1
        keyed = []
        for code in codes:
            v = self.value(self.rank, code)
            keyed.append((v is None, sign * v if v is not None else 0, code, v))
        keyed.sort(key=lambda k: k[:3])
        return [(k[2], k[3]) for k in keyed]

    def _select(self, ctx: DayCtx, record: bool) -> None:
        timing, passed, missing = self.screen(ctx)
        if record:
            self.event_days.append(ctx.date)
        if timing is False:
            self.prev_passed = set()
            if record:
                self.timing_blocked_days += 1
            return
        if timing is None and record:
            self.timing_missing_days += 1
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
        keyed = self.ranked(fresh)
        self.funnel["rank_cut"] += max(0, len(keyed) - rank["top"])
        for code, _v in keyed[:rank["top"]]:
            sample = Sample(ctx.date, code, ctx.rows[code]["name"], "pending", attempts_left=self.t["fill"]["defer_days"],
                            theme=self.primary(ctx, code))
            self.samples.append(sample)
            self.pending.append(sample)

    def _note_missing(self, ctx: DayCtx, code: str) -> None:
        blamed: list[str] = []
        tags = self.themes_of(ctx, code)
        for where, c in self.conditions()[:-1]:
            if where.startswith(("盘中买点", "自定义")):
                continue
            if c.spec["layer"] == "theme":
                if not tags or any(self.value(c, code, tag) is None for tag in tags):
                    blamed.append(c.text)
            elif self.value(c, code if c.spec["layer"] == "stock" else None) is None:
                blamed.append(c.text)
        for text in blamed:
            self.missing_by_condition[text] = self.missing_by_condition.get(text, 0) + 1
        if len(self.missing_examples) < 50:
            self.missing_examples.append({"event_date": ctx.date, "code": code, "name": ctx.rows[code]["name"], "conditions": blamed})

    # ── 分钟线 ──

    def minute_of(self, ctx: DayCtx, code: str) -> Optional[intraday.Minute]:
        key = ("minute", code)
        if key not in ctx.cache:
            bars = (ctx.minute or {}).get(code)
            row = ctx.rows.get(code)
            if bars is None or row is None or row["halt"] or not bars.get("t"):
                ctx.cache[key] = None
            else:
                hist = self.hist.get(code) or ()
                before = [h for h in hist if h[0] < ctx.idx][-5:]
                cum = self.cum.get(code, 1.0) or 1.0
                avg5 = sum(h[4] for h in before) / 5 * cum if len(before) == 5 and before[0][0] == ctx.idx - 5 else None
                prev = self._ctx_at(ctx.idx - 1)
                prev_row = prev.rows.get(code) if prev else None
                same = prev_row is not None and row["xr"] is not None and abs(row["xr"] - 1.0) < 1e-9 and not prev_row["halt"]
                ctx.cache[key] = intraday.Minute(bars, row["pc"], None if row["nolimit"] else row["up"],
                                                 prev_vol=prev_row["vol"] if same and prev_row else None,
                                                 avg5_vol=avg5, float_shares=row.get("fs"))
        return ctx.cache[key]

    def _ctx_at(self, idx: int) -> Optional[DayCtx]:
        return next((c for c in self.recent if c.idx == idx), None)

    def _peers(self, ctx: DayCtx, code: str, kind: str) -> list[intraday.Minute]:
        key = ("peers", kind if kind == "market" else self.primary(ctx, code))
        if key not in ctx.cache:
            codes = list(ctx.minute or {}) if kind == "market" else \
                [c for c in ctx.members.get(str(key[1]), ()) if c in (ctx.minute or {})]
            ctx.cache[key] = [m for m in (self.minute_of(ctx, c) for c in codes) if m is not None]
        return ctx.cache[key]

    def intraday_value(self, c: Compiled, ctx: DayCtx, code: str, me: intraday.Minute, k: int) -> Any:
        if ctx.date < c.valid_from:
            return None
        if c.ind == "i_mkt_rank":
            return intraday.rank_at(me, k, self._peers(ctx, code, "market"))
        if c.ind == "i_theme_rank":
            return intraday.rank_at(me, k, self._peers(ctx, code, "theme")) if self.primary(ctx, code) else None
        return me.value(c.ind, k, c.param)

    # ── 买入 ──

    def fill_check(self, s: Sample, ctx: DayCtx) -> tuple[str, float]:
        """这一天能不能按成交假设买进。→ (买不进的原因，能买进时是空串；成交价，含滑点、不超过涨停价)。"""
        fill = self.t["fill"]
        slip = self.cfg.slippage
        row: dict = ctx.rows.get(s.code) or {}
        if not row or row["halt"]:
            return "halted", 0.0
        if self.groups:
            me = self.minute_of(ctx, s.code)
            if me is None:
                return "no_minute", 0.0
            out = intraday.scan_buy(me, self.groups,
                                    lambda c, k: compare(self.intraday_value(c, ctx, s.code, me, k), c.op, c.value),
                                    slippage=slip, skip_limit=fill["skip_limit_open"])
            if out["status"] != "filled":
                return out["status"], 0.0
            self._fills[(s.code, ctx.idx)] = out
            return "", out["price"]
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
        info = self._fills.pop((s.code, ctx.idx), None)
        if ctx.index:
            s.bench_buy = ctx.index["o"] if fill["at"] == "open" else ctx.index["c"]
        peak = max(buy, row["h"]) if fill["at"] == "open" else buy
        if info is not None:
            s.buy_time, s.buy_group, peak = info["time"], info["group"], info["peak"]
        s.legs = {h: Leg(h, peak, peak_idx=ctx.idx) for h in self.holds}
        s.last_close, s.last_date = row["c"], ctx.date
        s.last_bench = ctx.index["c"] if ctx.index else None
        # 买入当天不能卖（T+1）：当天收盘就断板 / 炸板的，最早次日开盘卖
        bb = self.exits.get("board_break")
        for leg in s.legs.values():
            if bb and not row["zt"]:
                if bb.get("when", "same_day") == "watch":
                    leg.watch = int(bb.get("days", 1))
                else:
                    leg.pending = "board_break"
            elif "limit_broken" in self.exits and row["zb"]:
                leg.pending = "limit_broken"
            elif self._faded(s, ctx):                          # 买入当天题材就退潮了：最早次日开盘卖
                leg.pending = "theme_fade"

    def _faded(self, s: Sample, ctx: DayCtx) -> bool:
        """入选时的主题材今天是不是退潮了：退出龙头池，或天梯等级一天降了 drop 级以上。没有题材成分的日子不判。"""
        if "theme_fade" not in self.exits or not s.theme or not ctx.modern:
            return False
        info = ctx.themes.get(s.theme) or {}
        drop = int(self.exits["theme_fade"].get("drop", 2))
        return info.get("stage") == "fading" or (info.get("level_chg") or 0) <= -drop

    def _fill_pending(self, ctx: DayCtx) -> None:
        still: list[Sample] = []
        for s in self.pending:
            fail, buy = self.fill_check(s, ctx)
            if fail:
                if s.attempts_left > 0 and fail != "no_minute":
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

    def hold_values(self, s: Sample, leg: Leg, ctx: DayCtx, row: dict) -> dict[str, Optional[float]]:
        """持仓层读数（当日收盘后）。价格都换回买入时的口径。"""
        buy = s.buy_px or 0.0
        close = row["c"] * s.factor
        peak = max(leg.peak, row["h"] * s.factor)
        fresh = row["h"] * s.factor > leg.peak + EPS
        return {
            "hold_float_pct": (close / buy - 1) * 100 if buy > 0 else None,
            "hold_peak_pct": (peak / buy - 1) * 100 if buy > 0 else None,
            "hold_drawdown_pct": (peak - close) / peak * 100 if peak > 0 else None,
            "hold_days": float(ctx.idx - s.buy_idx),
            "hold_no_high_days": 0.0 if fresh else float(ctx.idx - (leg.peak_idx if leg.peak_idx >= 0 else s.buy_idx)),
        }

    def _custom_hit(self, s: Sample, leg: Leg, ctx: DayCtx, row: dict) -> bool:
        item = self.exits["custom"]
        hold = self.hold_values(s, leg, ctx, row)
        results = []
        for c in self.custom:
            layer = c.spec["layer"]
            if layer == "holding":
                results.append(compare(hold.get(c.ind), c.op, c.value))
            else:
                results.append(self._eval(c, s.code if layer == "stock" else None))
        return combine(results, item.get("mode", "all")) is True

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
        vwap_hit: Optional[tuple[float, int]] = None
        if "below_vwap" in self.exits:
            me = self.minute_of(ctx, s.code)
            if me is None:
                self.minute_missing_days += 1
            else:
                item = self.exits["below_vwap"]
                vwap_hit = intraday.scan_below_vwap(me, float(item.get("pct", 0)), int(item.get("after", 935)))
        faded = self._faded(s, ctx)
        for leg in legs:
            done = False
            # 1) 开盘：顺延下来的卖单、到期开盘卖
            if leg.pending or (k >= leg.hold):
                reason = leg.pending or "expire"
                if leg.pending or expire_open or k > leg.hold:
                    sold = self._sell_from_open(row)
                    if sold is None:
                        leg.pending, leg.deferred = reason, leg.deferred + 1
                        self._raise_peak(leg, h * f, ctx)
                        continue
                    self._close(s, leg, ctx, sold[0], sold[1], reason)
                    done = True
            # 2) 盘中：止损、移动止损、跌破分时均价、盘中风控、止盈（同一天都触发时按下跌的先成交，保守）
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
                if vwap_hit is not None:
                    down.append((vwap_hit[0], "below_vwap"))
                if leg.force:
                    down.append((float(leg.force[0]), str(leg.force[1])))
                    leg.force = None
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
            # 3) 收盘：断板、炸板、题材退潮、自定义条件、到期收盘卖
            if not done:
                reason = ""
                bb = self.exits.get("board_break")
                if bb:
                    when = bb.get("when", "same_day")
                    if when == "watch":
                        if row["zt"]:
                            leg.watch = None
                        elif leg.watch is None:
                            leg.watch = int(bb.get("days", 1))
                        else:
                            leg.watch -= 1
                        if leg.watch is not None and leg.watch <= 0 and not row["zt"]:
                            reason = "board_break"
                    elif not row["zt"]:
                        if when == "observe":
                            leg.pending = "board_break"
                        else:
                            reason = "board_break"
                if not reason and not leg.pending and "limit_broken" in self.exits and row["zb"]:
                    reason = "limit_broken"
                if not reason and not leg.pending and faded:
                    if self.exits["theme_fade"].get("when", "observe") == "observe":
                        leg.pending = "theme_fade"
                    else:
                        reason = "theme_fade"
                if not reason and not leg.pending and self.custom and self._custom_hit(s, leg, ctx, row):
                    if self.exits["custom"].get("when", "same_day") == "observe":
                        leg.pending = "custom"
                    else:
                        reason = "custom"
                if not reason and not leg.pending and k >= leg.hold and not expire_open:
                    reason = "expire"
                if reason:
                    if self._can_sell(c, row):
                        self._close(s, leg, ctx, c, "close", reason)
                    else:
                        leg.pending, leg.deferred = reason, leg.deferred + 1
            self._raise_peak(leg, h * f, ctx)

    @staticmethod
    def _raise_peak(leg: Leg, high: float, ctx: DayCtx) -> None:
        if high > leg.peak + EPS:
            leg.peak, leg.peak_idx = high, ctx.idx

    # ── 收尾 ──

    def finish(self) -> None:
        for s in self.pending:
            s.status = "no_buy_data"
        self.pending = []
