"""战法回测：请求 → 引擎 → 报告 JSON。报告结构见 CONTRACT.md 第 3 节。"""
from __future__ import annotations

import hashlib
import json
import math
import os
import random
import statistics
import sys
import time
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterable, Iterator, Mapping, Optional, TypeVar

import numpy as np

from backtest.tactics import columnar, extras, panel
from backtest.tactics.ast import normalize, render, render_text, validate
from backtest.tactics.engine import (EXIT_REASON, FUNNEL_LABEL, FUNNEL_ORDER, NEVER, WARMUP_DAYS, Config, DayCtx, Engine,
                                     Leg, Sample)
from backtest.tactics.nav import NavPath
from backtest.tactics.vector import PERM_HEAD, shuffled_head

T = TypeVar("T")
MIN_SAMPLES = 20          # 少于这么多笔，均值类读数不出
MIN_MONTH_SAMPLES = 10    # 少于这么多笔的月份标 low_sample（界面淡化）
MONTH_CHOICES = (3, 6, 12, 24)
BINS = [-10.0, -7.0, -5.0, -3.0, -1.0, 0.0, 1.0, 3.0, 5.0, 7.0, 10.0]
LOW_SAMPLE_REASON = f"样本少于 {MIN_SAMPLES} 笔，均值、区间、盈亏比和平均超额不出（几笔极端值就能左右结果）"


class _CpuPacer:
    """仅在服务端指定份额时启用。按实际进程 CPU 时间计算，磁盘等待和调度等待抵扣休眠。"""

    def __init__(self) -> None:
        value = os.environ.get("VRA_TACTICS_CPU_PERCENT", "").strip()
        percent = int(value) if value.isdecimal() and len(value) <= 2 else 0
        self.factor = 100 / percent if percent else 0.0
        self.wall = time.monotonic()
        self.cpu = time.process_time()

    def tick(self, *, flush: bool = False) -> None:
        if not self.factor:
            return
        cpu = time.process_time() - self.cpu
        if not flush and cpu < 0.05:
            return
        wait = cpu * self.factor - (time.monotonic() - self.wall)
        if wait > 0:
            time.sleep(wait)
        # 一段长等待不应让后续交易日攒出长时间满核额度。
        self.wall = time.monotonic()
        self.cpu = time.process_time()


class Refused(Exception):
    """这次回测不成立（不是出错）：reason 说为什么，remedy 说怎么办。"""

    def __init__(self, reason: str, remedy: str = ""):
        super().__init__(reason)
        self.reason, self.remedy = reason, remedy


def _r(value: Optional[float], digits: int = 2) -> Optional[float]:
    return None if value is None else round(value, digits)


def rules_hash(t: dict) -> str:
    canonical = json.dumps(t, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def audit_metadata(t: dict, prep: Optional[Prepared], cfg: Config) -> dict:
    snapshot = "inline"
    if prep is not None:
        snapshot = prep.status.get("snapshot") or "legacy-" + rules_hash({
            "days": prep.days, **{k: prep.status.get(k) for k in ("built_at", "columns", "gaps", "pool_days", "version")}})
    return {"version": 2, "execution": "strict" if cfg.strict else "explore",
            "snapshot_id": snapshot, "rules_hash": rules_hash(t)}


def _block_ci(trades: list[dict]) -> Optional[list]:
    """按信号日聚类，连续日为块，保留同日相关性；随机序列固定以支持复核。"""
    clusters: dict[str, list[float]] = {}
    for item in trades:
        clusters.setdefault(item["event_date"], []).append(item["ret"])
    n = len(clusters)
    if n < 5:
        return None
    width = max(2, round(math.sqrt(n)))
    # 预合计循环块，避免对每笔成交做数百次重复模拟。
    groups = [(sum(v), len(v)) for _, v in sorted(clusters.items())]
    blocks, tail = divmod(n, width)
    extended = groups + groups[:width]
    runs = []
    partial = []
    for i in range(n):
        run = extended[i:i + width]
        runs.append((sum(a for a, _ in run), sum(b for _, b in run)))
        if tail:
            partial.append((sum(a for a, _ in run[:tail]), sum(b for _, b in run[:tail])))
    rng = random.Random(1729)
    means = []
    for _ in range(500):
        parts = rng.choices(runs, k=blocks)
        if tail:
            parts.append(rng.choice(partial))
        means.append(sum(a for a, _ in parts) / sum(b for _, b in parts))
    means.sort()
    return [_r(means[24]), _r(means[474])]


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
    out["max_gain"], out["max_loss"] = _r(max(wins)) if wins else None, _r(min(losses)) if losses else None
    streak = worst = 0
    for r in rets:
        streak = streak + 1 if r < 0 else 0
        worst = max(worst, streak)
    out["max_consecutive_losses"] = worst
    out["covered_days"] = len({t["event_date"] for t in ordered})
    if n >= MIN_SAMPLES:
        mean = sum(rets) / n
        out["avg_return"] = _r(mean)
        out["avg_return_ci90"] = _block_ci(ordered)
        if out["avg_return_ci90"] is None:
            out["low_sample"] = True
            out["low_sample_reason"] = "独立信号日期少于 5 个，区间不出"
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
            "event_date": s.event_date, "code": s.code, "sell_date": leg.sell_date, "order": (s.buy_date, s.code)}


def _reason_text(leg: Leg) -> Optional[str]:
    if leg.reason is None:
        return None
    text = EXIT_REASON.get(leg.reason, leg.reason)
    return f"{text}（跌停或停牌顺延 {leg.deferred} 日）" if leg.deferred and leg.status == "done" else text


def _leg_view(s: Sample, leg: Leg) -> dict:
    out: dict[str, Any] = {"status": {"open": "holding"}.get(leg.status, leg.status), "sell_date": leg.sell_date,
                           "sell_time": leg.sell_time, "sell_at": "intraday" if leg.sell_time else leg.sell_at,
                           "ambiguous": leg.ambiguous,
                           "sell_price": _r(leg.sell_px, 3), "exit_reason": _reason_text(leg),
                           "return_pct": _r(leg.ret), "excess_pct": None, "holding": leg.status == "open",
                           "float_return_pct": None}
    if leg.ret is not None and leg.bench is not None:
        out["excess_pct"] = _r(leg.ret - leg.bench)
    if leg.status == "open" and s.last_close and s.buy_px:
        out["float_return_pct"] = _r((s.last_close / s.buy_px - 1) * 100)
        out["float_as_of"] = s.last_date
    return out


def _features(row: Mapping[str, Any]) -> Optional[tuple[float, float]]:
    # 两个正值才能做比例匹配。流通股本为万股，流通市值为亿元。
    cap = row["fs"] * row["c"] / 1e4 if row.get("fs") else row.get("float_cap")
    amount = row.get("amt")
    if not cap or cap <= 0 or not amount or amount <= 0:
        return None
    return math.log2(cap), math.log2(amount)


@dataclass(slots=True)
class _Outcome:
    code: str
    status: str
    ret: Optional[float]  # 维持引擎原始精度；只在输出显示字段时舍入。


class _ResearchEngine(Engine):
    """单战法事件研究的对照支路。共享行情、冻结名单及当时可用指标，订单独立执行。"""

    def __init__(self, t: dict, cfg: Optional[Config], starts: Optional[dict[str, Optional[str]]]):
        super().__init__(t, cfg, starts)
        self.nav = NavPath(t["default_hold"], t["fill"]["at"], self.cfg.commission, _reason_text)
        conditions = [c for _, c in self.conditions()]
        # 只有滚动指标和分时成交读取复权历史。持有期内的除权仍逐笔按当日 xr 结算。
        history_inds = {"close_vs_prev_open", "vol_ratio", "ret_n", "zt_count_n", "new_high_n", "ma_dist_n",
                        "mkt_ztn_top", "theme_ztn_rank", "theme_ztn_tie"}
        minute = self.needs_minute or self.minute_for_order
        self.history_limit = self.required_history() if minute or any(c.ind in history_inds for c in conditions) else 0
        self.lookback = max([int(minute)] + [c.back for c in conditions])
        self._probes: dict[tuple[str, str], dict[str, Sample]] = {}
        self.controls: dict[tuple[str, str], dict[str, _Outcome]] = {}
        self.later: list[Sample] = []
        self.baseline = Engine(t, self.cfg, starts)
        self.other = Engine(t, replace(self.cfg, strict=not self.cfg.strict), starts)
        for branch in (self.baseline, self.other):
            branch.recent, branch.hist, branch.cum = self.recent, self.hist, self.cum
            branch.theme_hist = self.theme_hist
            branch.holds = [t["default_hold"]]

    def feed(self, day: dict, mode: str) -> None:
        first = len(self.samples)
        # 固定盘前委托（含顺延单）。当日收盘新选出的订单不占用当日预算。
        orders = tuple(self.pending) if mode == "select" else ()
        super().feed(day, mode)
        ctx = self.recent[-1]
        if mode == "select":
            self.nav.advance(ctx, orders, gap_before=bool(day.get("gap_before")))
        for branch in (self.baseline, self.other):
            branch.idx = self.idx
            branch._fill_pending(ctx)
            branch._update_positions(ctx)
        self.baseline.pending.extend(self.later)
        self.later.clear()
        if first == len(self.samples):
            return
        selected = self.samples[first:]
        matched = self._match(ctx, selected)
        for s in selected:
            delayed, variant = replace(s, legs={}), replace(s, legs={})
            self.later.append(delayed)
            self.other.pending.append(variant)
            probes = {"delay": delayed, "variant": variant}
            for kind, code in matched.get(s.code, {}).items():
                peer = Sample(ctx.date, code, ctx.rows[code]["name"], "pending", attempts_left=s.attempts_left,
                              theme=self.primary(ctx, code))
                probes[kind] = peer
                self.baseline.pending.append(peer)
            self._probes[(ctx.date, s.code)] = probes

    def _match(self, ctx: DayCtx, selected: list[Sample]) -> dict[str, dict[str, str]]:
        """给当天每个入选样本配两个对照：pool = 股票池里随机一只（按日期定种子洗牌，不放回）；
        matched = 同板块、同涨停状态、流通市值和成交额都在一倍以内最接近的一只（不放回）。
        只用收盘已知的特征，不以次日成交或收益补选。先在数组上把候选缩到特征相近的几只，再逐只精确比。"""
        s, d = self.hist.s, self.hist.d0 + self.idx
        pool = self._pool_mask
        if pool is None:
            return {}
        mask = pool.copy()
        for pick in selected:
            mask[s.code_at[pick.code]] = False
        rest_at = np.flatnonzero(mask)
        if len(selected) <= PERM_HEAD:
            head = shuffled_head(ctx.date, len(rest_at))
            rest = [s.codes[int(rest_at[k])] for k in head[:len(selected)]]
        else:
            rest = s.codes_arr[rest_at].tolist()
            random.Random(ctx.date).shuffle(rest)
        pairs = {pick.code: {"pool": code} for pick, code in zip(selected, rest)}
        targets = {pick.code: _features(ctx.rows[pick.code]) for pick in selected}
        if not any(targets.values()):
            return pairs
        a = s.a
        fs, cl, amt = a["fs"][d], a["c"][d], a["amt"][d]
        with np.errstate(divide="ignore", invalid="ignore"):
            cap = np.where(~np.isnan(fs) & (fs != 0), fs * cl / 1e4, a["float_cap"][d])
            ok = mask & (cap > 0) & (amt > 0) & (a["board"][d] >= 0)
            X = np.log2(np.where(ok, cap, 1.0))
            Y = np.log2(np.where(ok, amt, 1.0))
        board, zt = a["board"][d], a["zt"][d]
        used = np.zeros(len(s.codes), dtype=np.bool_)
        for pick in selected:
            values = targets[pick.code]
            if values is None:
                continue
            j0 = s.code_at[pick.code]
            x0, y0 = values
            near = ok & ~used & (board == board[j0]) & (zt == zt[j0]) & (np.abs(X - x0) <= 1 + 1e-6) & (np.abs(Y - y0) <= 1 + 1e-6)
            idx = np.flatnonzero(near)
            if not len(idx):
                continue
            approx = np.abs(X[idx] - x0) + np.abs(Y[idx] - y0)
            best: Optional[tuple[float, str]] = None
            for k in np.argsort(approx, kind="stable").tolist():
                if best is not None and approx[k] > best[0] + 1e-6:
                    break
                code = s.codes[int(idx[k])]
                exact = _features(ctx.rows[code])
                if exact is None:
                    continue
                x, y = exact
                if abs(x - x0) <= 1 and abs(y - y0) <= 1 and math.floor(x0) - 1 <= math.floor(x) <= math.floor(x0) + 1 \
                        and math.floor(y0) - 1 <= math.floor(y) <= math.floor(y0) + 1:
                    item = (abs(x - x0) + abs(y - y0), code)
                    if best is None or item < best:
                        best = item
            if best:
                used[s.code_at[best[1]]] = True
                pairs.setdefault(pick.code, {})["matched"] = best[1]
        return pairs

    def needs_followup(self) -> bool:
        """默认持有档结束后，其余档位、顺延单、延期对照与匹配对照可能仍在持有。"""
        return bool(self.later) or any(b.pending or b.open for b in (self, self.baseline, self.other))

    def release_day(self) -> None:
        # 分时仅用于本日成交。次日盘前横截面取自前日收盘与已锁定的题材，不用前日分时。
        if self.recent and self.recent[-1].minute:
            ctx = self.recent[-1]
            ctx.minute = None
            ctx.cache = {key: val for key, val in ctx.cache.items()
                         if not isinstance(key, tuple) or key[0] not in ("minute", "peers")}
        while len(self.recent) > self.lookback:
            self.recent.popleft()

    def finish(self) -> None:
        super().finish()
        self.baseline.pending.extend(self.later)
        self.baseline.finish()
        self.other.finish()
        # 报告只需要对照订单的代码、最终状态和未舍入收益。逐条释放完整样本及持有档，
        # 避免长区间报告同时保留四组对照的全部订单对象和 JSON 明细。
        hold = self.t["default_hold"]
        for key in list(self._probes):
            result = {}
            for kind, peer in self._probes.pop(key).items():
                leg = peer.legs.get(hold)
                result[kind] = _Outcome(peer.code, leg.status if leg else peer.status, leg.ret if leg else None)
            self.controls[key] = result


def _control_audit(engine: Engine, trades: list[dict], stress: list[dict]) -> list[dict]:
    if not isinstance(engine, _ResearchEngine):
        return []
    pairs: dict[str, list[tuple[float, float]]] = {"pool": [], "matched": []}
    scenarios: dict[str, list[float]] = {"delay": [], "variant": []}
    source = {(tr["event_date"], tr["code"]): tr["ret"] for tr in trades}
    for event_key, probes in engine.controls.items():
        for kind, peer in probes.items():
            if peer.ret is None:
                continue
            if kind in scenarios:
                scenarios[kind].append(peer.ret)
            elif event_key in source:
                pairs[kind].append((source[event_key], peer.ret))
    for key, label in (("delay", "推迟 1 个交易日尝试成交"), ("variant", "探索执行" if engine.cfg.strict else "严格执行")):
        v = scenarios[key]
        stress.append({"label": label, "n": len(v), "avg_pct": _r(statistics.mean(v)) if len(v) >= MIN_SAMPLES else None})
    out = []
    for key, label, note in (
        ("pool", "同日股票池", "同日股票池剔除已入选股票后按固定日期种子等概率不放回抽样。"),
        ("matched", "同板块匹配", "同板块、同涨停状态，流通市值和成交额各相差不超过一倍，按对数距离最近不放回匹配。")
    ):
        p = pairs[key]
        enough = len(p) >= MIN_SAMPLES
        a = statistics.mean(x for x, _ in p) if enough else None
        b = statistics.mean(y for _, y in p) if enough else None
        out.append({"label": label, "n": len(p), "paired_pct": _r(a), "control_pct": _r(b),
                    "diff_pct": _r(a - b) if a is not None and b is not None else None,
                    "note": note + "沿用买入和卖出规则，仅统计两边均结算的配对，少于 20 对不出均值。"})
    return out


def run_days(tactic: dict, days: Iterable[dict], start: str, end: str, *, config: Optional[Config] = None,
             starts: Optional[dict[str, Optional[str]]] = None, oos_ratio: float = 0.0) -> dict:
    """在给定的面板日序列上跑一次（days 按日期升序，可以含 start 之前的预热日和 end 之后的日子）。

    返回报告里与数据有关的部分；头部由 run_backtest 补。tactic 必须已校验。
    """
    t = normalize(tactic)
    engine = _ResearchEngine(t, config, starts)
    ordered = list(columnar.as_light(days))
    before = [d["date"] for d in ordered if d["date"] < start]
    seed_day = before[-1] if before else None
    for day in ordered:
        d = day["date"]
        mode = "select" if start <= d <= end else "seed" if d == seed_day else "warm" if d < start else "after"
        engine.feed(day, mode)
    engine.finish()
    return build(engine, t, oos_ratio)


def _audit(engine: Engine, t: dict, trades: list[dict], samples: list[dict], cross_boundary: int) -> dict:
    by_day: dict[str, list[float]] = {}
    by_code: dict[str, list[float]] = {}
    rets = sorted(x["ret"] for x in trades)
    n, total = len(rets), sum(rets)
    for tr in trades:
        by_day.setdefault(tr["event_date"], []).append(tr["ret"])
        by_code.setdefault(tr["code"], []).append(tr["ret"])

    def without_best(groups: dict[str, list[float]]) -> Optional[float]:
        if len(groups) < 2:
            return None
        best = max(groups.values(), key=sum)  # 按对样本总收益的贡献剔除
        return _r((total - sum(best)) / (n - len(best)))

    stress = []
    slip = engine.cfg.slippage
    for bp in (5, 10, 20):
        extra = bp / 10000
        multiplier = (1 - slip - extra) / (1 - slip) * (1 + slip) / (1 + slip + extra)
        avg = _r((100 + total / n) * multiplier - 100) if n >= MIN_SAMPLES else None
        stress.append({"label": f"同笔重估 · 单边滑点 +{bp}bp", "avg_pct": avg, "n": n})
    controls = _control_audit(engine, trades, stress)
    windows = []
    days = engine.event_days
    open_days = {x["event_date"] for x in samples if x["status"] == "holding"}
    settled = [tr for tr in trades if tr["event_date"] not in open_days]
    # 固定日历窗口，不使用跨出窗口后才知道的卖价。
    for i in range(0, len(days), 21):
        span = days[i:i+21]
        group = [tr for tr in trades if span[0] <= tr["event_date"] <= tr["sell_date"] <= span[-1]]
        # 上面这组只收「窗内买、窗内卖完」的，拿得久的单子（多半是赚的）会被漏掉，均值偏低。
        # event_* 按信号日归窗，卖在窗外的也算进它出信号的那一窗；当天还有没了结的样本的信号日整天不计。
        whole = [tr for tr in trades if span[0] <= tr["event_date"] <= span[-1] and tr["event_date"] not in open_days]
        windows.append({"start": span[0], "end": span[-1], "n": len(group), "days": len(span),
                        "avg_pct": _r(sum(x["ret"] for x in group) / len(group)) if len(group) >= MIN_SAMPLES else None,
                        "win_pct": _r(100 * sum(x["ret"] > 0 for x in group) / len(group)) if group else None,
                        "event_n": len(whole),
                        "event_avg_pct": _r(sum(x["ret"] for x in whole) / len(whole)) if len(whole) >= MIN_SAMPLES else None,
                        "event_win_pct": _r(100 * sum(x["ret"] > 0 for x in whole) / len(whole)) if whole else None})
    filled = sum(s["buy_price"] is not None for s in samples)
    known = sum(s["status"] not in ("no_buy_data", "no_minute") for s in samples)
    day_amounts = sorted(s["buy_day_amount"] for s in samples if s.get("buy_day_amount"))
    open_amounts = sorted(s["open_auction_amount"] for s in samples if s.get("open_auction_amount"))

    def cut(values: list[float], q: float) -> Optional[float]:
        return _r(values[min(len(values) - 1, int(len(values) * q))] / 1e4) if len(values) >= MIN_SAMPLES else None
    return {**audit_metadata(t, None, engine.cfg),
            "rank_missing": engine.rank_missing, "stock_count": len(by_code),
            "day_equal_pct": _r(statistics.mean(statistics.mean(v) for v in by_day.values())) if n >= MIN_SAMPLES else None,
            "without_best_day_pct": without_best(by_day) if n >= MIN_SAMPLES else None,
            "without_best_stock_pct": without_best(by_code) if n >= MIN_SAMPLES else None,
            "tail5_pct": _r(statistics.mean(rets[:math.ceil(n * 0.05)])) if n >= MIN_SAMPLES else None,
            "fill_pct": _r(100 * filled / known) if known else None, "fill_known": known,
            "fill_unknown": len(samples) - known,
            "ambiguous": sum(bool(s.get("ambiguous")) for s in samples),
            "ci_note": "模拟成交率排除缺行情及缺分钟线、无法判断的样本。90% 区间按信号日聚类，连续信号日分块重采样 500 次。少于 20 笔或 5 个日期不展示区间。"
                       "按贡献剔除最佳日、最佳股票。滑点压力按原成交重估。延迟和执行对照重新模拟成交。分窗每 21 个交易日，原数字仅统计窗内已退出样本，另列按信号日归窗的数字。",
            "controls": controls, "stress": stress, "windows": windows, "cross_boundary": cross_boundary,
            # 区间末尾几天的信号，卖得快的（多半是止损）已经计入、还拿着的没计入，均值会被拉偏：
            # 这里给出「有样本还没了结的信号日整天不计」之后的均值，和主统计对照着看。
            "tail": {"open_days": len(open_days), "n": len(settled),
                     "avg_pct": _r(sum(x["ret"] for x in settled) / len(settled)) if len(settled) >= MIN_SAMPLES else None,
                     "note": "当天还有样本没了结的信号日整天不计后的逐笔均值。和主统计差得多，说明区间末尾只算了卖得快的那几笔。"},
            # 回测假设想买多少都能按开盘价买到。这里列出买入日的成交额，资金量大了自己对照。单位：万元。
            "liquidity": {"n": len(day_amounts), "day_amount_p10": cut(day_amounts, 0.1), "day_amount_median": cut(day_amounts, 0.5),
                          "open_n": len(open_amounts), "open_amount_p10": cut(open_amounts, 0.1),
                          "open_amount_median": cut(open_amounts, 0.5),
                          "note": "买入日全天成交额与开盘集合竞价成交额的中位数和 10% 分位（万元，各自不足 20 笔不出）。"
                                  "回测不限制买入量，按开盘价买的实际能买到的量受集合竞价成交额限制；"
                                  "竞价成交额只有分钟池里的股票（近三个交易日触及过涨停）有。"}}


def build(engine: Engine, t: dict, oos_ratio: float, *, prep: Optional[Prepared] = None, consume: bool = False) -> dict:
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
    # 正式回测在本次调用后不再读引擎，按原顺序逐笔取出并释放。离线探针仍可复查样本。
    samples: Iterable[Sample] = engine.samples
    if consume:
        engine.samples.reverse()
        samples = (engine.samples.pop() for _ in range(len(engine.samples)))
    for s in samples:
        view: dict[str, Any] = {"event_date": s.event_date, "code": s.code, "name": s.name, "buy_date": s.buy_date,
                                "buy_price": _r(s.buy_px, 3), "buy_time": s.buy_time, "buy_group": s.buy_group,
                                "theme": s.theme, "signal_time": s.signal_time, "rank": s.rank,
                                "buy_day_amount": s.buy_amount, "open_auction_amount": _r(s.open_amount)}
        if s.leader_history:
            view["leader_history"] = s.leader_history
        if isinstance(engine, _ResearchEngine):
            probes = engine.controls[(s.event_date, s.code)]
            view["controls"] = {k: {"code": p.code, "status": p.status, "return_pct": _r(p.ret)}
                                for k, p in probes.items()}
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
    cross_boundary = 0
    split: Optional[dict] = None
    if oos_ratio > 0:
        cut = int(round(total_days * (1 - oos_ratio)))
        if 0 < cut < total_days:
            split_date = event_days[cut]
            train = [x for x in main_trades if x["sell_date"] < split_date]
            test = [x for x in main_trades if split_date <= x["event_date"] <= x["sell_date"] <= event_days[-1]]
            cross_boundary = len(main_trades) - len(train) - len(test)
            # 上面两段按「卖在分界前」取样本，分界前几天的信号只留下卖得快的。embargo 改按信号日隔离：
            # 分界前 gap 个信号日不分好坏整天不计（信号到最晚卖出的交易日数），还有样本没了结的信号日也整天不计。
            gap = default_hold + 2 + int(t["fill"].get("defer_days") or 0)
            open_days = {v["event_date"] for v in samples_out if v["status"] == "holding"}
            fence = event_days[max(0, cut - gap)]
            early = [x for x in main_trades if x["event_date"] < fence and x["event_date"] not in open_days]
            late = [x for x in main_trades if x["event_date"] >= split_date and x["event_date"] not in open_days]
            embargo = {"days": gap, "in_sample": stats(early, max(0, cut - gap)),
                       "out_of_sample": stats(late, total_days - cut),
                       "note": f"按信号日隔离：分界前 {gap} 个交易日的信号整天不计，当天还有样本没了结的信号日整天不计。"
                               "不看卖得快慢，所以不会只留下止损单。"}
            split = {
                "ratio": oos_ratio, "split_date": split_date,
                "in_sample": {"start": event_days[0], "end": event_days[cut - 1], "trading_days": cut,
                              "stats": stats(train, cut)},
                "out_of_sample": {"start": split_date, "end": event_days[-1], "trading_days": total_days - cut,
                                  "stats": stats(test, total_days - cut)},
                "embargo": embargo,
                "note": f"按事件日切分，排除 {cross_boundary} 笔跨越各段末日才退出的样本，完整事件统计仍保留。"
                        "这不是自动选优；看过样本外结果再改规则，那一段就不再是没见过的样本。",
            }
        else:
            split = {"ratio": oos_ratio, "split_date": None, "in_sample": None, "out_of_sample": None,
                     "note": "交易日太少，切不出两段"}
    summary = stats(main_trades, total_days)
    path = {}
    if isinstance(engine, _ResearchEngine):
        nav = engine.nav.result(bool(funnel["missing"] or engine.timing_missing_days))
        path["nav"] = nav
        summary.update(nav_return_pct=nav["return_pct"], nav_drawdown_pct=nav["max_drawdown_pct"],
                       nav_closed=nav["closed"], nav_win_rate=nav["win_rate"], nav_reason=nav["reason"],
                       nav_avg_return_pct=nav["avg_return_pct"], nav_avg_position_pct=nav["avg_position_pct"],
                       nav_trades=len(nav["trades"]), nav_day_count=total_days)
    return {
        **path,
        "default_hold": default_hold,
        "audit": _audit(engine, t, main_trades, samples_out, cross_boundary),
        "stats": summary,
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
        "rejected_conditions": rejected_conditions(engine.conditions(), event_days, prep),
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


GROUPS = ("daily", "prev", "lb", "pool", "cap", "lhb", "seat", "minute", "theme", "roll", "algo")


def absent_days(status: dict) -> dict[str, set[str]]:
    """按天取的几类数据，算好的日子里哪几天整天没有：当天的还没取到、取数失败，或在起点以前。引擎在这些日子读到的都是空值。"""
    coverage, days = status.get("coverage") or {}, set(status.get("sessions") or [])
    out = {group: days - set(coverage[group]) for group in ("lhb", "seat", "minute", "pool") if group in coverage}
    if "minute" in out and "pool" in out:
        out["seal"] = out["minute"] & out["pool"]             # 首封时间、开板次数：两样都没有的那天才算没有
    return out


def _missing_handling(where: str, intraday: bool) -> str:
    """缺数据的条件，程序实际是怎么处理的。"""
    if where == "排序依据":
        return "排序值缺失的不入榜，记为条件缺数据"
    if where == "自定义卖出条件":
        return "这些交易日里这条卖出条件按没满足算，不会因为它卖出"
    if intraday:
        return "买入那天判不了：这一笔记入样本去向的「缺分钟数据」，不计入统计"
    return "这些交易日里该条件不参与判定，按缺数据处理：受影响的股票记入样本去向的「条件缺数据」，不计入统计"


def rejected_conditions(engine_conditions: list, event_days: list[str], prep: Optional[Prepared] = None) -> list[dict]:
    """哪些条件在哪些信号日没有数据可判，和引擎一个口径：看这条条件当时读的是哪一天（写了「上个交易日」就是上个交易日，
    盘中买点是信号日的下一个交易日），那天早于这类数据的起点，或者起点之后那天整天没取到，都算。
    prep 是读磁盘面板时的准备结果；内存里的小段数据没有，只按起点算。"""
    days = prep.days if prep else event_days
    absent = absent_days(prep.status) if prep else {}
    at = {d: i for i, d in enumerate(days)}
    out = []
    for where, c in engine_conditions:
        nowhere, intraday = c.valid_from == NEVER, c.spec["layer"] == "intraday"
        shift = int(intraday) - c.back
        # 面板第一天再往前没有交易日，按第一天算；盘中买点的买入日还没有行情的，另记在「买入日还没有行情」里
        read = [days[max(at[d] + shift, 0)] for d in event_days if at[d] + shift < len(days)]
        early = len(event_days) if nowhere else sum(1 for d in read if d < c.valid_from)
        gone = [] if nowhere else [d for d in read if d >= c.valid_from and d in absent.get(c.spec["group"], ())]
        if not early and not gone:
            continue
        reasons = ["本机面板里完全没有这个指标的数据"] if nowhere else []
        if early and not nowhere:
            reasons.append(f"这个指标本机从 {c.valid_from} 起才有，回测区间里有 {early} 个交易日" + ("要看的日子" if shift else "") + "早于它")
        if gone:
            reasons.append(f"有 {len(gone)} 个交易日的数据没取到（{'、'.join(gone[-3:])}{' 等' if len(gone) > 3 else ''}）")
        out.append({
            "where": where, "indicator": c.ind, "condition": c.spec["label"] if where == "排序依据" else c.text,
            "data_start": None if nowhere else c.valid_from, "affected_days": early + len(gone), "total_days": len(event_days),
            "reason": "；".join(reasons),
            "handling": _missing_handling(where, intraday),
        })
    return out


PanelChanging = columnar.Changing     # 读面板的中途发现它正在被重算（新旧派生数据混在一起）。重读几次仍这样就拒绝。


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


def cutoff(as_of: Any, today: date) -> str:
    if as_of is None:
        return today.isoformat()
    try:
        bound = date.fromisoformat(str(as_of))
    except ValueError as exc:
        raise Refused("数据截止日必须是 YYYY-MM-DD") from exc
    if bound.isoformat() != as_of or bound > today:
        raise Refused("数据截止日须为 YYYY-MM-DD 且不能晚于今天")
    return bound.isoformat()


def prepare(rng: Any, root: Optional[Path], today: date, *, as_of: Any = None) -> Prepared:
    status, days, files = usable_days(root)
    bound = cutoff(as_of, today)
    days = [d for d in days if d <= bound]
    files = [d for d in files if d <= bound]
    if not days:
        raise Refused(f"截至 {bound} 没有可用行情", "将数据截止日移到已覆盖的交易区间内")
    req_start, req_end, start, end, notes = resolve_range(rng, days, today, files)
    if as_of is not None:
        notes.append(f"数据截止 {bound}，此后行情不用于成交、退出或统计。尚未退出的样本保留为持有。")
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
    """按日期顺序给出 days 里 [load_from, load_to] 的每日行情（列式，见 columnar.stream），边给边自检派生链；
    不连贯、或面板正在被改写就抛 PanelChanging。每天带上题材成分；minute=True 时从 minute_from 起再带上分钟线
    （盘中买点、跌破分时均价、盘中风控要用）。"""
    yield from columnar.stream([d for d in days if load_from <= d <= load_to], root, minute=minute, minute_from=minute_from)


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
                               "note": "缺少定稿快照时，封单金额不可用，首封时间和开板次数可用分钟行情近似。"
                                       "换手率、流通市值优先按当日股本计算，缺股本才取涨停池数据。两者都缺时跳过相关判定。"},
        "costs": costs,
        "notes": prep.notes + extras.active().notes(history=True),
    }


def method_notes(exits: Iterable[str], samples: list[dict], last_day: str, valued: int) -> list[str]:
    """这次回测真的碰到了才写的口径说明（单战法和模式共用）。
    exits 用到的卖点类型；last_day 样本跟踪到的最后一天；valued 仍持有的里面，浮动盈亏进了累计收益的笔数。"""
    notes = []
    no_minute = sum(s["status"] == "no_minute" for s in samples)
    if no_minute:
        bias = "已计入的样本偏强，结果偏乐观。" if any(s["buy_date"] for s in samples) else ""
        # no_minute 有两种来历：买入日这只股票没有分钟线；有分钟线、但盘中条件要用的读数（比如排名范围里别的股票的分钟线）不全，判不出来
        notes.append(f"有 {no_minute} 笔买入因分钟数据不够被剔除：分钟线只覆盖当日或前两日触及涨停的沪深股票，没触板的买入日没有分钟线；"
                     f"有分钟线、但盘中条件要用的读数算不出来的也在内。{bias}")
    held = sum(s["status"] == "holding" for s in samples)
    if held:
        where = ("它们的浮动盈亏计入累计收益，" if valued == held else
                 f"其中 {valued} 笔的浮动盈亏计入累计收益，" if valued else "它们的浮动盈亏")
        notes.append(f"截至 {last_day} 仍持有 {held} 笔（含停牌），{where}不计入胜率和单笔平均。")
    if {"stop_loss", "trailing", "take_profit"} & set(exits):
        notes.append("盘中止损、移动止损、止盈按触发价成交，实盘触线后的成交价可能更差。")
    return notes


def valued_holdings(body: dict) -> int:
    """仍持有的样本里，浮动盈亏进了累计收益的笔数：净值那本账里还没卖的那些。
    累计收益算不出来（净值作废）时那本账是空的，一笔也不算，说明里就不会写「计入累计收益」。"""
    open_lots = {(x["event_date"], x["code"]) for x in body["nav"]["trades"] if x["sell_date"] is None}
    return sum(s["status"] == "holding" and (s["event_date"], s["code"]) in open_lots for s in body["samples"])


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
    execution = req.get("execution", "strict")
    if execution not in ("strict", "explore"):
        raise Refused("执行口径只能是 strict 或 explore")
    cfg = Config(commission=commission_bps / 10000, slippage=slippage_pct / 100, ex_right=ex_right,
                 strict=execution == "strict")
    t = normalize(tactic)

    def once() -> tuple[Prepared, dict]:
        prep = prepare(req.get("range"), root, today, as_of=req.get("as_of"))
        engine = _ResearchEngine(t, cfg, prep.starts)
        pacer = _CpuPacer()
        for day in stream_days(prep.load_from, prep.days[-1], prep.days, root, minute=engine.needs_minute or engine.minute_for_order,
                               minute_from=prep.start):
            current = day["date"]
            engine.feed(day, prep.mode_of(current))
            engine.release_day()
            pacer.tick()
            if current >= prep.end and not engine.needs_followup():
                break
        engine.finish()
        # 构建报告只读已结算的样本与净值，释放共享的行情窗口。
        engine.recent.clear()
        engine.hist.clear()
        engine.cum.clear()
        engine.theme_hist.clear()
        result = build(engine, t, oos_ratio, prep=prep, consume=True)
        pacer.tick(flush=True)
        if os.environ.get("VRA_TACTICS_TRACE"):
            print(f"[tactics] {engine.stats}", file=sys.stderr, flush=True)
        return prep, result

    prep, body = with_stable_panel(once)
    body["audit"].update(audit_metadata(t, prep, cfg))
    if not body["stats"]["n"]:
        unavailable = sum(item["count"] for item in body["funnel"]["items"]
                          if item["id"] in ("missing", "no_minute", "no_buy_data"))
        if unavailable or body["funnel"]["timing_missing_days"] or body["rejected_conditions"]:
            prep.notes.append("没有可结算样本，存在数据缺口。请核对样本去向和指标覆盖，不能据此认定规则从未触发。")
    prep.notes.append("严格执行，涨停不追价、跌停顺延，收盘后才确认的卖点次日开盘执行。" if cfg.strict else
                      "探索口径，可含不可成交价格或收盘确认同价成交，仅供敏感性分析。")
    prep.notes += method_notes((x["type"] for x in t["exits"]), body["samples"], prep.days[-1], valued_holdings(body))
    header = header_of(prep, {
        "execution": execution,
        "commission_bps": commission_bps, "slippage_pct": slippage_pct, "ex_right": ex_right,
        "note": "佣金按成交金额单边计（无固定本金，不设 5 元最低）；"
                "印花税和过户费按成交日查 datasources/cn_equity_fees.json；滑点买入加价、卖出减价"})
    header["as_of"] = req.get("as_of")
    return {
        "header": header,
        "tactic": t,
        "rules_text": render_text(t, strict=cfg.strict),
        "rules": render(t, strict=cfg.strict),
        **body,
        "disclosures": DISCLOSURES,
    }


DISCLOSURES = [
    "历史统计不代表未来收益，不构成投资建议。",
    "T 日收盘后用当日及更早的数据选股，T+1 成交；买入当天不能卖（T+1）。",
    "价格是不复权日线；涨跌停价按前收 × (1 ± 比例) 四舍五入到分自算。持有期跨除权日时按交易所参考价算出的因子复权。",
    "有分钟数据时按首个可执行事件退出。缺少路径或同根冲突时优先下行，冲突笔数在审计中列示。",
    "超额为净收益减同期上证指数涨跌幅。缺少对应的指数时点或分时成交时不提供超额。",
    "总收益按默认持有档模拟，初始净值 1。每日预算取昨收净值除以持有天数与昨收现金的较小值，盘前待买单等分，同股可分批。"
    "未成交份额留现金，卖出款次日可用。期末持仓按收盘估值，明确停牌沿用前值。忽略整手和最低佣金。",
    "路径胜率和单笔均值只统计区间内实际模拟平仓的批次。事件统计逐笔等权，可跟踪到区间外的数据截止日。",
    "平均收益 90% 区间按连续信号日分块重采样，不能消除同股、市场状态及持仓重叠带来的相关性。",
    "ST 按当日简称字面判，上市交易日数在面板起点前上市的股票是估算，都是近似。",
    "回测不按成交量限制买入量，默认每一笔都能按开盘价加滑点买到。资金量大、或买的是开盘成交很少的股票时，实际买不到这么多，"
    "结果偏乐观。审计里列了买入日成交额和开盘竞价成交额的中位数，可以对着自己的资金量看。",
    "盘后数据不收停牌的股票。停牌不打断连板，复牌当天涨停接着停牌前的板数算。持仓停牌期间按停牌前收盘估值。",
    "主统计只算已经卖出的样本。区间最后几天选出的股票里，卖得快的进了统计、还拿着的没进。"
    "分窗和样本内外的原口径只算窗内买卖都完成的样本，同样偏向卖得快的。审计里另列了按信号日整天归类的对照数字。",
]
