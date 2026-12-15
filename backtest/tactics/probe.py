"""离线复核预设。仅手动调用 python -m backtest.tactics.probe，不登记 HTTP 动作或后台任务。

使用当前已发布的连续日线段。逐日增量读取，所有预设共用价格历史，各自的订单、
去重集合、对照和收益独立。只输出汇总和固定预设标识，禁止输出证券或用户信息。
"""
from __future__ import annotations

import json
import sys
from collections import deque
from dataclasses import replace
from datetime import date
from pathlib import Path
from time import perf_counter
from typing import Any, Optional

from . import ast, panel, report, today
from .engine import Config, DayCtx, Engine, HISTORY


def _rss() -> Optional[float]:
    try:
        import resource
    except ImportError:
        return None
    n = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(n / (1024 ** 2 if sys.platform == "darwin" else 1024), 1)


def _memory_guard() -> None:
    # 留出至少一日新面板解压和序列化的空间。
    if (_rss() or 0) > 325:
        raise report.Refused("探针内存已到保护阈值，停止读取。请在内存更充足的离线环境复核")


class _PresetEngine(report._ResearchEngine):
    """feed 的行情来自同一流式读取器。仅解码和滚动指标共用。"""

    def __init__(self, t: dict, prep: report.Prepared, source: Engine):
        super().__init__(t, Config(), prep.starts)
        self.source = source
        for branch in (self, self.baseline, self.other):
            branch.hist, branch.cum, branch.theme_hist = source.hist, source.cum, source.theme_hist
        self.elapsed = 0.0

    def _ingest(self, day: dict) -> DayCtx:
        ctx = self.source.recent[-1]
        if ctx.date != day["date"]:
            raise report.PanelChanging()
        self.idx = ctx.idx
        current = replace(ctx, cache={})
        self.recent.append(current)
        return current

    def check_today(self, prep: report.Prepared, previous: set[str]) -> tuple[int, bool]:
        # 筛选读取同一行情但不复用本次事件排名、去重结果或执行缓存。
        checker = Engine(self.t, Config(), prep.starts)
        checker.hist, checker.cum, checker.theme_hist = self.hist, self.cum, self.theme_hist
        checker.idx, checker.prev_passed = self.idx, previous
        checker.recent.extend(replace(ctx, cache={}) for ctx in self.recent)
        out = today.picks_from_context({"date": prep.end}, prep.status, prep.days, prep.end, checker, checker.recent[-1])
        picks = [(s["code"], s["order"], s["theme"]) for s in out["picks"]]
        events = [(s.code, s.rank, s.theme) for s in self.samples if s.event_date == prep.end]
        return len(picks), picks == events

    def summary(self, prep: report.Prepared, previous: set[str]) -> dict:
        start = perf_counter()
        self.finish()
        count, equal = self.check_today(prep, previous)
        payload = report.build(self, self.t, 0.3)
        reasons = []
        if not equal:
            reasons.append("今日筛选与事件的代码顺序、排名或题材不一致")
        if not payload["funnel"]["sum_matches"]:
            reasons.append("样本去向未守恒")
        if payload["rejected_conditions"]:
            reasons.append("部分指标历史覆盖不完整")
        missing = self.funnel["missing"]
        samples = len(self.samples)
        completed = payload["stats"]["n"]
        if not samples:
            note = "数据不足，无法判定" if missing or self.timing_missing_days else "期间没有满足规则的入选事件"
        elif not completed:
            note = "有入选事件，尚无可结算样本"
        elif payload["stats"]["low_sample"]:
            note = "样本或信号日期较少"
        else:
            note = None
        return {"ok": not reasons, "reasons": reasons, "note": note, "today_count": count,
                "ordered_match": equal, "events": samples, "settled": completed, "missing": missing,
                "signal_days": payload["stats"]["covered_days"], "seconds": round(self.elapsed + perf_counter() - start, 4)}


def _error(exc: Exception) -> str:
    # 不透传原始异常中的路径、证券、账号或完整请求。
    if isinstance(exc, report.Refused):
        if "内存" in exc.reason:
            return "内存达到保护阈值，探针已停止"
        return "没有可验证的连续历史面板，或面板尚未完成派生"
    if isinstance(exc, report.PanelChanging):
        return "面板发布状态发生变化，需重跑"
    if isinstance(exc, (OSError, EOFError)):
        return "离线文件不可读或不完整"
    return "计算失败（" + type(exc).__name__ + "）"


def _probe(root: Optional[Path], now: date) -> dict:
    start = perf_counter()
    prep = report.prepare({"months": 3}, root, now)
    data = json.loads(Path(__file__).with_name("presets.json").read_text(encoding="utf-8"))
    source = Engine(ast.normalize({"name": "行情缓存"}))
    states: dict[str, _PresetEngine] = {}
    rows: dict[str, Any] = {}
    previous: dict[str, set[str]] = {}
    lookback = 7
    for item in data["presets"]:
        key, rule = item["id"], item["tactic"]
        rows[key] = {}
        try:
            if ast.validate(rule):
                rows[key] = {"ok": False, "reasons": ["预设规则未通过校验"]}
                continue
            engine = _PresetEngine(ast.normalize(rule), prep, source)
            if engine.needs_minute or any(c.spec["group"] in ("watch", "val", "index") for _, c in engine.conditions()):
                rows[key] = {"ok": False, "reasons": ["预设需要额外的分钟、用户或外部数据"]}
                continue
            for _, c in engine.conditions():
                lookback = max(lookback, int(c.param or 0) + c.back + 2)
            states[key] = engine
        except Exception as exc:
            rows[key] = {"ok": False, "reasons": [_error(exc)]}

    history = min(lookback, HISTORY)
    loaded = 0
    # 当前 13 条预设均为日线输入。省去分钟旁路，止盈止损同日冲突按下行优先。
    for day in report.stream_days(prep.load_from, prep.end, prep.days, root):
        _memory_guard()
        for row in day["rows"]:
            if row[0] not in source.hist:
                source.hist[row[0]] = deque(maxlen=history)
                source.cum[row[0]] = 1.0
        source._ingest(day)
        loaded += 1
        mode = prep.mode_of(day["date"])
        for key, engine in list(states.items()):
            started = perf_counter()
            try:
                if day["date"] == prep.end:
                    previous[key] = set(engine.prev_passed)
                engine.feed(day, mode)
                engine.elapsed += perf_counter() - started
            except Exception as exc:
                rows[key] = {"ok": False, "reasons": [_error(exc)]}
                del states[key]

    for key in list(states):
        _memory_guard()
        try:
            rows[key] = states.pop(key).summary(prep, previous[key])
        except Exception as exc:
            rows[key] = {"ok": False, "reasons": [_error(exc)]}
    after = panel.status(root)
    if [d for d in panel.ready_days(root) if d <= now.isoformat()] != prep.days or any(
            after.get(k) != prep.status.get(k) for k in ("snapshot", "built_at")):
        raise report.PanelChanging()
    return {"ok": bool(rows) and all(x.get("ok") for x in rows.values()), "start": prep.start, "end": prep.end,
            "requested_start": prep.req_start, "days": len(prep.in_range), "loaded_days": loaded,
            "execution": "strict_daily", "minute_paths": False, "presets": rows,
            "ordered_matches": sum(x.get("ordered_match") is True for x in rows.values()),
            "nonempty_today": sum(bool(x.get("today_count")) for x in rows.values()),
            "timing_note": "总耗时含共享读盘、预热和计算，各条耗时仅含单独执行、筛选和事件报告。",
            "seconds": round(perf_counter() - start, 4), "peak_mib": _rss()}


def probe(root: Optional[Path] = None, *, now: Optional[date] = None) -> dict:
    """离线入口。使用 panel.ready_days 的已发布区间，不能刷新面板或下载数据。"""
    try:
        return _probe(root, now or date.today())
    except Exception as exc:
        return {"ok": False, "reason": _error(exc), "peak_mib": _rss()}


if __name__ == "__main__":
    result = probe()
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    sys.exit(0 if result["ok"] else 1)
