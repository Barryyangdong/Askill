"""战法回测：请求 → 引擎 → 报告 JSON。报告结构见 CONTRACT.md 第 3 节。"""
from __future__ import annotations

import math
import statistics
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterable, Iterator, Optional, TypeVar

from backtest.tactics import extras, panel
from backtest.tactics.ast import normalize, render, render_text, validate
from backtest.tactics.engine import (EXIT_REASON, FUNNEL_LABEL, FUNNEL_ORDER, NEVER, WARMUP_DAYS, Config, Engine,
                                     Leg, Sample)

T = TypeVar("T")
MIN_SAMPLES = 20          # 少于这么多笔，均值类读数不出
MIN_MONTH_SAMPLES = 10    # 少于这么多笔的月份标 low_sample（界面淡化）
MONTH_CHOICES = (3, 6, 12, 24)
BINS = [-10.0, -7.0, -5.0, -3.0, -1.0, 0.0, 1.0, 3.0, 5.0, 7.0, 10.0]
LOW_SAMPLE_REASON = f"样本少于 {MIN_SAMPLES} 笔，均值、区间、盈亏比和平均超额不出（几笔极端值就能左右结果）"


class Refused(Exception):
    """这次回测不成立（不是出错）：reason 说为什么，remedy 说怎么办。"""

    def __init__(self, reason: str, remedy: str = ""):
        super().__init__(reason)
        self.reason, self.remedy = reason, remedy


def _r(value: Optional[float], digits: int = 2) -> Optional[float]:
    return None if value is None else round(value, digits)


def stats(trades: list[dict], total_days: int) -> dict:
    """trades：[{ret, excess, event_date, order}]，ret / excess 单位 %。"""
    n = len(trades)
    out: dict[str, Any] = {"n": n, "win_rate": None, "profit_loss_ratio": None, "avg_return": None,
                           "avg_return_ci90": None, "median_return": None, "avg_excess": None, "max_gain": None,
                           "max_loss": None, "max_consecutive_losses": None, "covered_days": 0,
                           "total_days": total_days, "low_sample": n < MIN_SAMPLES,
                           "low_sample_reason": LOW_SAMPLE_REASON if n < MIN_SAMPLES else None,
                           "profit_loss_ratio_reason": LOW_SAMPLE_REASON if n < MIN_SAMPLES else None}
    if n == 0:
        out["low_sample_reason"] = out["profit_loss_ratio_reason"] = "没有计入统计的样本"
        return out
    ordered = sorted(trades, key=lambda t: t["order"])
    rets = [t["ret"] for t in ordered]
    wins = [r for r in rets if r > 0]
    losses = [r for r in rets if r < 0]
    out["win_rate"] = _r(len(wins) / n * 100)
    out["median_return"] = _r(statistics.median(rets))
    out["max_gain"], out["max_loss"] = _r(max(rets)), _r(min(rets))
    streak = worst = 0
    for r in rets:
        streak = streak + 1 if r < 0 else 0
        worst = max(worst, streak)
    out["max_consecutive_losses"] = worst
    out["covered_days"] = len({t["event_date"] for t in ordered})
    if n >= MIN_SAMPLES:
        mean = sum(rets) / n
        half = 1.645 * statistics.stdev(rets) / math.sqrt(n)
        out["avg_return"] = _r(mean)
        out["avg_return_ci90"] = [_r(mean - half), _r(mean + half)]
        excess = [t["excess"] for t in ordered if t["excess"] is not None]
        out["avg_excess"] = _r(sum(excess) / len(excess)) if len(excess) == n else None
        if wins and losses:
            out["profit_loss_ratio"] = _r((sum(wins) / len(wins)) / abs(sum(losses) / len(losses)))
        else:
            out["profit_loss_ratio_reason"] = ("没有亏损的样本，盈亏比没有分母" if wins else
                                               "没有盈利的样本，盈亏比没有分子" if losses else "所有样本收益都是 0")
    return out


def distribution(rets: Iterable[float]) -> list[dict]:
    edges: list[Optional[float]] = [None, *BINS, None]
    out = []
    values = list(rets)
    for lo, hi in zip(edges[:-1], edges[1:]):
        if lo is None:
            top = hi if hi is not None else 0.0
            label, hit = f"低于 {top:g}%", [v for v in values if v < top]
        elif hi is None:
            label, hit = f"{lo:g}% 及以上", [v for v in values if v >= lo]
        else:
            label, hit = f"{lo:g}% ~ {hi:g}%", [v for v in values if lo <= v < hi]
        out.append({"lo": lo, "hi": hi, "label": label, "count": len(hit)})
    return out


def _leg_trade(s: Sample, leg: Leg) -> dict:
    return {"ret": leg.ret, "excess": None if leg.bench is None or leg.ret is None else leg.ret - leg.bench,
            "event_date": s.event_date, "order": (s.buy_date, s.code)}


def _reason_text(leg: Leg) -> Optional[str]:
    if leg.reason is None:
        return None
    text = EXIT_REASON.get(leg.reason, leg.reason)
    return f"{text}（跌停或停牌顺延 {leg.deferred} 日）" if leg.deferred and leg.status == "done" else text


def _leg_view(s: Sample, leg: Leg) -> dict:
    out: dict[str, Any] = {"status": {"open": "holding"}.get(leg.status, leg.status), "sell_date": leg.sell_date,
                           "sell_price": _r(leg.sell_px, 3), "exit_reason": _reason_text(leg),
                           "return_pct": _r(leg.ret), "excess_pct": None, "holding": leg.status == "open",
                           "float_return_pct": None}
    if leg.ret is not None and leg.bench is not None:
        out["excess_pct"] = _r(leg.ret - leg.bench)
    if leg.status == "open" and s.last_close and s.buy_px:
        out["float_return_pct"] = _r((s.last_close / s.buy_px - 1) * 100)
        out["float_as_of"] = s.last_date
    return out


def run_days(tactic: dict, days: Iterable[dict], start: str, end: str, *, config: Optional[Config] = None,
             starts: Optional[dict[str, Optional[str]]] = None, oos_ratio: float = 0.0) -> dict:
    """在给定的面板日序列上跑一次（days 按日期升序，可以含 start 之前的预热日和 end 之后的日子）。

    返回报告里与数据有关的部分；头部由 run_backtest 补。tactic 必须已校验。
    """
    t = normalize(tactic)
    engine = Engine(t, config, starts)
    ordered = list(days) if not isinstance(days, list) else days
    dates = [d["date"] for d in ordered]
    before = [d for d in dates if d < start]
    seed_day = before[-1] if before else None
    for day in ordered:
        d = day["date"]
        mode = "select" if start <= d <= end else "seed" if d == seed_day else "warm" if d < start else "after"
        engine.feed(day, mode)
    engine.finish()
    return build(engine, t, oos_ratio)


def build(engine: Engine, t: dict, oos_ratio: float) -> dict:
    default_hold = t["default_hold"]
    event_days = engine.event_days
    total_days = len(event_days)
    funnel = dict(engine.funnel)
    for key in ("no_buy_data", "halted", "limit_open", "no_minute", "no_trigger", "ex_right", "holding", "counted"):
        funnel[key] = 0
    samples_out: list[dict] = []
    tier_trades: dict[int, list[dict]] = {h: [] for h in engine.holds}
    tier_open = {h: 0 for h in engine.holds}
    tier_ex = {h: 0 for h in engine.holds}
    for s in engine.samples:
        view: dict[str, Any] = {"event_date": s.event_date, "code": s.code, "name": s.name, "buy_date": s.buy_date,
                                "buy_price": _r(s.buy_px, 3), "buy_time": s.buy_time, "buy_group": s.buy_group,
                                "theme": s.theme}
        if s.status != "filled":
            funnel[s.status] += 1
            view.update({"status": s.status, "status_label": FUNNEL_LABEL[s.status], "sell_date": None,
                         "sell_price": None, "exit_reason": None, "return_pct": None, "excess_pct": None,
                         "holding": False, "tiers": {}})
            samples_out.append(view)
            continue
        for h, leg in s.legs.items():
            if leg.status == "done":
                tier_trades[h].append(_leg_trade(s, leg))
            elif leg.status == "open":
                tier_open[h] += 1
            else:
                tier_ex[h] += 1
        main = s.legs[default_hold]
        status = {"done": "counted", "open": "holding", "ex_right": "ex_right"}[main.status]
        funnel[status] += 1
        view.update(_leg_view(s, main))
        view.update({"status": status, "status_label": FUNNEL_LABEL[status],
                     "tiers": {str(h): _leg_view(s, leg) for h, leg in s.legs.items()}})
        samples_out.append(view)
    items: list[dict[str, Any]] = [{"id": k, "label": FUNNEL_LABEL[k], "count": funnel[k]} for k in FUNNEL_ORDER]
    total = sum(funnel[k] for k in FUNNEL_ORDER)
    main_trades = tier_trades[default_hold]
    monthly: dict[str, list[float]] = {}
    for trade in main_trades:
        monthly.setdefault(trade["event_date"][:7], []).append(trade["ret"])
    split: Optional[dict] = None
    if oos_ratio > 0:
        cut = int(round(total_days * (1 - oos_ratio)))
        if 0 < cut < total_days:
            split_date = event_days[cut]
            split = {
                "ratio": oos_ratio, "split_date": split_date,
                "in_sample": {"start": event_days[0], "end": event_days[cut - 1], "trading_days": cut,
                              "stats": stats([x for x in main_trades if x["event_date"] < split_date], cut)},
                "out_of_sample": {"start": split_date, "end": event_days[-1], "trading_days": total_days - cut,
                                  "stats": stats([x for x in main_trades if x["event_date"] >= split_date], total_days - cut)},
                "note": "按事件日的先后切：前一段是样本内，后一段是样本外，两段用同一套固定规则，各自统计，不拼接。"
                        "这不是自动选优；看过样本外结果再改规则，那一段就不再是没见过的样本。",
            }
        else:
            split = {"ratio": oos_ratio, "split_date": None, "in_sample": None, "out_of_sample": None,
                     "note": "交易日太少，切不出两段"}
    return {
        "default_hold": default_hold,
        "stats": stats(main_trades, total_days),
        "tiers": [{"hold_days": h, "stats": stats(tier_trades[h], total_days), "holding": tier_open[h],
                   "ex_right_dropped": tier_ex[h]} for h in engine.holds],
        "distribution": distribution(x["ret"] for x in main_trades),
        "monthly": [{"month": m, "n": len(v), "avg_return": _r(sum(v) / len(v)),
                     "win_rate": _r(sum(1 for x in v if x > 0) / len(v) * 100), "low_sample": len(v) < MIN_MONTH_SAMPLES}
                    for m, v in sorted(monthly.items())],
        "split": split,
        "funnel": {
            "selected": funnel["selected"], "items": items, "sum": total, "sum_matches": total == funnel["selected"],
            "passed_before_rank": engine.passed_before_rank,
            "missing_by_condition": [{"condition": k, "count": v} for k, v in
                                     sorted(engine.missing_by_condition.items(), key=lambda kv: (-kv[1], kv[0]))],
            "missing_examples": engine.missing_examples,
            "timing_blocked_days": engine.timing_blocked_days, "timing_missing_days": engine.timing_missing_days,
            "note": "漏斗按默认持有档统计；各项相加等于选中数。选中 = 条件满足的股票·日 + 因缺数据无法判定的股票·日。",
        },
        "samples": samples_out,
        "event_days": total_days,
        "rejected_conditions": rejected_conditions(engine.conditions(), event_days),
        "minute": {"used": engine.needs_minute, "missing_hold_days": engine.minute_missing_days,
                   "note": "missing_hold_days = 要用分钟线判「跌破分时均价」、而那天这只持仓没有分钟线的持仓·日数（那天这个卖点不判）；"
                           "没有分钟线的买入日记在样本去向的「缺分钟数据」"} if engine.needs_minute else None,
    }


# ── 请求 ──

def _num(req: dict, key: str, default: float, lo: float, hi: float, what: str) -> float:
    value = req.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not lo <= value <= hi:
        raise Refused(f"{what}必须是 {lo:g} 到 {hi:g} 之间的数", "改一下回测设置再跑")
    return float(value)


def _months_back(day: date, months: int) -> date:
    y, m = divmod(day.year * 12 + day.month - 1 - months, 12)
    m += 1
    last = (date(y + (m == 12), m % 12 + 1, 1) - timedelta(days=1)).day
    return date(y, m, min(day.day, last))


def resolve_range(rng: Any, days: list[str], today: date,
                  files: Optional[list[str]] = None) -> tuple[str, str, str, str, list[str]]:
    """→ (请求起, 请求止, 实际起, 实际止, 说明)。实际范围夹在 days（已算好的连续日期段）内。

    files 是磁盘上已下载的全部日子：比 days 多出来的那些还没算好派生列（正在回补），说明里分开讲。
    """
    notes: list[str] = []
    files = files or days
    if not isinstance(rng, dict):
        raise Refused("没有给回测区间", "给 range.start / range.end，或 range.months（3、6、12、24）")
    if rng.get("months") is not None:
        months = rng["months"]
        if months not in MONTH_CHOICES or isinstance(months, bool):
            raise Refused("近几个月只能选 3、6、12、24", "或者改用自定义的 start / end")
        req_end = days[-1]
        req_start = _months_back(date.fromisoformat(req_end), int(months)).isoformat()
    else:
        try:
            req_start = date.fromisoformat(str(rng.get("start"))).isoformat()
            req_end = date.fromisoformat(str(rng.get("end"))).isoformat()
        except ValueError as exc:
            raise Refused("回测区间的日期必须是 YYYY-MM-DD", "检查 range.start 和 range.end") from exc
    if req_start > req_end:
        raise Refused("回测区间的起始日晚于结束日", "把两个日期对调")
    if req_end > today.isoformat():
        raise Refused(f"结束日 {req_end} 是未来日期，没有行情", "结束日最晚选今天")
    start, end = max(req_start, days[0]), min(req_end, days[-1])
    if start > end:
        waiting = [d for d in files if req_start <= d <= req_end]
        if waiting:
            raise Refused(f"{req_start} 至 {req_end} 的行情已经下载，但派生数据还没算好（面板正在回补历史）；"
                          f"现在能回测的是 {days[0]} 至 {days[-1]}",
                          "等这一轮回补结束再跑，或先把区间改到能回测的范围内")
        raise Refused(f"本机面板只覆盖 {days[0]} 至 {days[-1]}，和请求的区间没有交集",
                      "先回补这段历史行情，或把区间改到面板覆盖范围内")
    if start > req_start:
        waiting = [d for d in files if req_start <= d < days[0]]
        if waiting:
            notes.append(f"请求从 {req_start} 起；{waiting[0]} 至 {waiting[-1]} 的行情已下载但派生数据还没算好（面板正在回补历史），"
                         f"这次用已算好的最长连续段，实际从 {start} 起算")
        else:
            notes.append(f"请求从 {req_start} 起，本机面板从 {days[0]} 才有，实际从 {start} 起算")
    if end < req_end:
        waiting = [d for d in files if days[-1] < d <= req_end]
        if waiting:
            notes.append(f"请求到 {req_end}；{waiting[0]} 至 {waiting[-1]} 的行情已下载但派生数据还没算好，实际算到 {end}")
        else:
            notes.append(f"请求到 {req_end}，本机面板只到 {days[-1]}，实际算到 {end}")
    return req_start, req_end, start, end, notes


def effective_starts(status: dict) -> dict[str, Optional[str]]:
    cols = status.get("columns") or {}
    out: dict[str, Optional[str]] = {group: (cols.get(group) or {}).get("start") for group in GROUPS}
    seal = [d for d in (out.get("pool"), out.get("minute")) if d]
    out["seal"] = min(seal) if seal else None                 # 首封时间、开板次数：涨停池快照或逐笔推算，有一个就有
    out["cap"] = out.get("cap") or out.get("pool")            # 换手率、流通市值：有股本用股本，否则只有涨停池快照日
    theme = [d for d in (out.get("theme"), out.get("pool")) if d]
    out["theme_any"] = min(theme) if theme else None          # 题材涨停家数等：成分快照或涨停原因快照，有一个就有
    out["sim"] = out.get("daily")
    out["live"] = None
    # 自选、指数成分、市盈率 / 市净率不在面板文件里（extras.py）：有行情的日子就能判，取不到的按只记缺数据，原因写进报告说明
    for group in ("val", "watch", "index"):
        out[group] = out.get("daily")
    return out


GROUPS = ("daily", "prev", "lb", "pool", "cap", "lhb", "minute", "theme", "roll", "algo")


def rejected_conditions(engine_conditions: list, event_days: list[str]) -> list[dict]:
    out = []
    for where, c in engine_conditions:
        if not event_days:
            continue
        affected = len(event_days) if c.valid_from == NEVER else sum(1 for d in event_days if d < c.valid_from)
        if affected == 0:
            continue
        nowhere = c.valid_from == NEVER
        out.append({
            "where": where, "indicator": c.ind, "condition": c.spec["label"] if where == "排序依据" else c.text,
            "data_start": None if nowhere else c.valid_from, "affected_days": affected, "total_days": len(event_days),
            "reason": ("本机面板里完全没有这个指标的数据" if nowhere else
                       f"这个指标本机从 {c.valid_from} 起才有，回测区间里有 {affected} 个交易日早于它"),
            "handling": ("排序时这些日子按代码顺序取" if where == "排序依据" else
                         "这些交易日里该条件不参与判定，按缺数据处理：受影响的股票记入样本去向的「条件缺数据」，不计入统计"),
        })
    return out


class PanelChanging(Exception):
    """读面板的中途发现文件正在被重算（新旧派生数据混在一起）。重读几次仍这样就拒绝。"""


@dataclass
class Prepared:
    status: dict
    days: list[str]                 # 已算好的连续日期段
    req_start: str
    req_end: str
    in_range: list[str]
    first_idx: int
    load_from: str
    seed_day: Optional[str]
    notes: list[str]
    starts: dict[str, Optional[str]]

    @property
    def start(self) -> str:
        return self.in_range[0]

    @property
    def end(self) -> str:
        return self.in_range[-1]

    def mode_of(self, d: str) -> str:
        return "select" if self.start <= d <= self.end else "seed" if d == self.seed_day else "warm" if d < self.start else "after"


def usable_days(root: Optional[Path]) -> tuple[dict, list[str], list[str]]:
    """→ (面板状态, 已算好的连续日期段, 磁盘上全部日子)。一天都不能用时拒绝，原因是给人看的话。"""
    status = panel.status(root)
    files = panel.list_days(root)
    days = panel.ready_days(root)
    if not files:
        raise Refused("本机还没有战法面板数据", "先回补一段历史行情（面板的「回补历史」，要给起止日期），补好后再回测")
    if not days:
        busy = status.get("updating")
        raise Refused("行情已经下载，但派生数据（涨跌停、连板、除权因子）还一天都没算好，现在没法回测" +
                      (f"：{busy['text']}" if busy else ""),
                      "等这一轮回补结束再跑" if busy else "点一次「更新面板」，它会把没算完的接着算完")
    return status, days, files


def prepare(rng: Any, root: Optional[Path], today: date) -> Prepared:
    status, days, files = usable_days(root)
    req_start, req_end, start, end, notes = resolve_range(rng, days, today, files)
    in_range = [d for d in days if start <= d <= end]
    if not in_range:
        raise Refused(f"{start} 至 {end} 之间没有交易日", "换一个区间")
    first_idx = days.index(in_range[0])
    if first_idx < WARMUP_DAYS:
        notes.append(f"回测起点之前只有 {first_idx} 个面板日可以预热，带 N 的指标（近 N 日涨幅等）在开头一段会是缺数据")
    return Prepared(status, days, req_start, req_end, in_range, first_idx, days[max(0, first_idx - WARMUP_DAYS)],
                    days[first_idx - 1] if first_idx > 0 else None, notes, effective_starts(status))


def stream_days(load_from: str, load_to: str, days: list[str], root: Optional[Path], *, minute: bool = False,
                minute_from: Optional[str] = None) -> Iterator[dict]:
    """按日期顺序读 days 里 [load_from, load_to] 的面板，边读边自检派生链；读到不连贯的就抛 PanelChanging。
    每天挂上题材成分；minute=True 时从 minute_from 起再挂上分钟线（盘中买点、跌破分时均价、盘中风控要用）。"""
    prev: Optional[dict] = None
    for d in days:
        if not load_from <= d <= load_to:
            continue
        try:
            day = panel.read_day(d, root)
        except (OSError, ValueError, EOFError) as exc:
            raise PanelChanging(d) from exc
        if panel.chain_broken(prev, day):
            raise PanelChanging(d)
        prev = day
        yield panel.attach(day, root, minute=minute and (minute_from is None or d >= minute_from))


def with_stable_panel(fn: Callable[[], T], *, tries: int = 3, wait: float = 1.0) -> T:
    """面板正在被重算时重来几次；一直不稳就拒绝。"""
    for attempt in range(tries):
        try:
            return fn()
        except PanelChanging:
            if attempt + 1 < tries:
                time.sleep(wait)
    raise Refused("面板正在重算派生数据，这一刻读到的内容不完整", "等一两分钟再跑一次")


def header_of(prep: Prepared, costs: dict) -> dict:
    status, start, end = prep.status, prep.start, prep.end
    missing = [{"date": d, "reason": f"下载失败：{why}"} for d, why in sorted((status.get("failed") or {}).items())
               if start <= d <= end]
    missing += [{"date": d, "reason": "这一天之前缺了交易日（前收对不上前一个面板日的收盘），连板数和除权因子从这天重新起算"}
                for d in status.get("gaps") or [] if start <= d <= end]
    no_package = [d for d in status.get("no_package") or [] if start <= d <= end]
    pool_days = [d for d in status.get("pool_days") or [] if start <= d <= end]
    days = prep.days
    return {
        "ran_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "data_as_of": days[-1],
        "range": {"requested_start": prep.req_start, "requested_end": prep.req_end, "start": start, "end": end},
        "trading_days": len(prep.in_range),
        "panel": {"first": days[0], "last": days[-1], "days": len(days), "files": status.get("files"),
                  "pending": status.get("pending"), "updating": status.get("updating")},
        "missing_dates": missing,
        "no_package_weekdays": {"count": len(no_package), "dates": no_package,
                                "note": "源站没有盘后包的工作日：节假日，或源站缺包（缺包会在下一天被判成缺口并列在 missing_dates）"},
        "pool_snapshot_days": {"count": len(pool_days), "first": pool_days[0] if pool_days else None,
                               "note": panel.POOL_MISSING + "；这些日子的首封时间、封单、开板次数、换手率、流通市值、题材为缺数据"},
        "costs": costs,
        "notes": prep.notes + extras.active().notes(history=True),
    }


def cost_settings(req: dict) -> tuple[float, float]:
    return (_num(req, "commission_bps", 2.5, 0, 30, "佣金（万分之）"), _num(req, "slippage_pct", 0.1, 0, 2, "滑点（%）"))


def run_backtest(req: dict, *, root: Optional[Path] = None, today: Optional[date] = None) -> dict:
    today = today or datetime.now().date()
    tactic = req.get("tactic")
    errors = validate(tactic)
    if errors:
        raise Refused("战法规则没有通过校验：" + "；".join(e["message"] for e in errors[:5]), "按提示改好规则再回测")
    assert isinstance(tactic, dict)
    commission_bps, slippage_pct = cost_settings(req)
    oos_ratio = _num(req, "oos_ratio", 0.3, 0, 0.5, "样本外比例")
    ex_right = req.get("ex_right", "adjust")
    if ex_right not in ("adjust", "drop"):
        raise Refused("除权处理只能是 adjust（复权）或 drop（剔除）")
    cfg = Config(commission=commission_bps / 10000, slippage=slippage_pct / 100, ex_right=ex_right)
    t = normalize(tactic)

    def once() -> tuple[Prepared, dict]:
        prep = prepare(req.get("range"), root, today)
        engine = Engine(t, cfg, prep.starts)
        for day in stream_days(prep.load_from, prep.days[-1], prep.days, root, minute=engine.needs_minute,
                               minute_from=prep.start):
            engine.feed(day, prep.mode_of(day["date"]))
        engine.finish()
        return prep, build(engine, t, oos_ratio)

    prep, body = with_stable_panel(once)
    header = header_of(prep, {
        "commission_bps": commission_bps, "slippage_pct": slippage_pct, "ex_right": ex_right,
        "note": "佣金按成交金额单边计（不设 5 元最低，因为这里按单笔收益率统计、没有资金量）；"
                "印花税和过户费按成交日查 datasources/cn_equity_fees.json；滑点买入加价、卖出减价"})
    return {
        "header": header,
        "tactic": t,
        "rules_text": render_text(t),
        "rules": render(t),
        **body,
        "disclosures": DISCLOSURES,
    }


DISCLOSURES = [
    "这是历史上符合这套规则的样本的统计，不是买卖建议，也不预测以后。",
    "T 日收盘后用当日及更早的数据选股，T+1 成交；买入当天不能卖（T+1）。",
    "价格是不复权日线；涨跌停价按前收 × (1 ± 比例) 四舍五入到分自算。持有期跨除权日时按交易所参考价算出的因子复权。",
    "卖点用日线判：止损、移动止损、止盈按当日最高最低价是否触及判定，同一天都触及时按下跌的先成交；"
    "看不到分时，盘中先后顺序是近似。",
    "超额 = 这一笔的净收益 − 同一买卖时点的上证指数涨跌幅（开盘对开盘、收盘对收盘；盘中触发的卖出按当日指数收盘）。",
    "按单笔收益率统计，每笔等权，没有资金曲线、仓位和名额；整手、最低佣金不适用。",
    "平均收益的 90% 区间是正态近似（均值 ± 1.645 × 标准差 ÷ √笔数），样本之间并不独立，区间偏窄。",
    "ST 按当日简称字面判，上市交易日数在面板起点前上市的股票是估算，都是近似。",
]
