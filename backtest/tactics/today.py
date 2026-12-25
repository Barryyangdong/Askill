"""今日入选：按一条战法的盘后选股层（股票池、择时、择题材、择股、每天取前几只），在最近一个已算好的交易日上选一次，
列出入选的股票和逐条依据。和回测用同一个引擎、同一套取值，只是不成交、不判卖点。

- 「最近一个已收盘交易日」= 面板里已算好派生数据的最后一天（收盘后的定时任务把面板补到当天）。
- 去连续入选按规则来：前一个交易日也满足条件的，记在「前一交易日已入选」，不算今日入选。
- 条件遇到缺数据的股票单独列出，写明哪一条缺、为什么；不当成不满足，也不当成 0。
- 不经过模型；结果只是规则的确定性结果，不是买卖建议。
"""
from __future__ import annotations

import re
from datetime import date, datetime
from pathlib import Path
from typing import Any, Optional

from backtest.tactics import extras, report
from backtest.tactics.ast import normalize, rank_label, render_text, validate
from backtest.tactics.bse_codes import current_code
from backtest.tactics.engine import NEVER, WARMUP_DAYS, Compiled, Config, DayCtx, Engine, compare
from backtest.tactics.report import Refused

MAX_MISSING = 100
MAX_LISTED = 30
STATEMENT = "这是程序按这条战法的规则算出的结果，不是买卖建议；历史统计不代表未来收益，不构成投资建议"
FILL_TEXT = {"open": "下一个交易日开盘", "close": "下一个交易日收盘", "intraday": "下一个交易日盘中买点组触发时"}
GROUP_REASON = {
    "daily": "这一天这只股票的行情不全（停牌或刚上市）",
    "prev": "前面的交易日不够，或中间停牌，算不出",
    "lb": "连板从面板起点之前延续过来，连板数数不全",
    "pool": "本机没有这一天的涨停池定稿快照，或这只股票当天不在涨停池里",
    "seal": "这一天既没有涨停池快照，这只股票也没有分钟线，首封时间、开板次数推不出",
    "cap": "没有这只股票的股本记录（北交所没有），这一天也不在涨停池快照里",
    "lhb": "这一天的龙虎榜还没回补",
    "seat": "这一天的龙虎榜还没回补，或这只股票的榜没有营业部明细（只按投资者类别给合计）、明细和汇总对不上账",
    "minute": "这只股票这一天没有分钟线",
    "theme": "这一天没有题材成分快照，或这只股票不属于任何题材",
    "theme_any": "这一天没有题材成分快照，或这只股票不属于任何题材",
    "roll": "这只股票在面板里不足 120 个交易日",
    "algo": "回看的交易日不够",
}


def _fmt_num(v: float) -> str:
    text = f"{v:.2f}".rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


def show(c: Compiled, v: Any) -> str:
    """一条条件这只股票的实际读数，给人看的写法。"""
    spec = c.spec
    if v is None:
        return "缺数据"
    labels = {x["value"]: x["label"] for x in spec.get("values", [])}
    if isinstance(v, bool):
        return "是" if v else "否"
    if isinstance(v, list):
        return "、".join(labels.get(x, str(x)) for x in v) if v else "无"
    if isinstance(v, str):
        return labels.get(v, v)
    if isinstance(v, (int, float)):
        unit = spec.get("unit") or ""
        if unit == "HHMM":
            return f"{int(v) // 100:02d}:{int(v) % 100:02d}"
        body = _fmt_num(float(v))
        text = f"{body}%" if unit == "%" else f"{body} {unit}" if unit else body
        return f"{text}（亏损）" if c.ind == "pe_ttm" and v < 0 else text
    return str(v)


def why_missing(engine: Engine, c: Compiled, ctx: DayCtx, code: str) -> str:
    target = engine._ctx(c.back)
    if target is None:
        return "预热的交易日不够，取不到 T−1 / T−2 日"
    if target.date < c.valid_from:
        return "本机面板里没有这个读数的数据" if c.valid_from == NEVER else f"本机从 {c.valid_from} 起才有这个读数"
    if c.ind == "theme_recent_leader":
        return f"近 {c.param} 个交易日的题材成分或龙一记录不全，不能用今天的名单补算"
    special = extras.active().missing_reason(c.ind, code, target.date, c.value)
    if special:
        return special
    return GROUP_REASON.get(c.spec["group"], "这一天没有这个读数")


def _line(section: str, kind: str, c: Compiled, v: Any, ok: Optional[bool]) -> dict:
    return {"section": section, "kind": kind, "condition": c.text, "value": show(c, v), "ok": ok}


def basis(engine: Engine, ctx: DayCtx, code: str) -> list[dict]:
    """入选股票的逐条依据：股票池剔除条件（都没触发）、择题材（哪个题材满足）、择股。择时是全市场的，单独给。"""
    lines: list[dict] = []
    for c in engine.pool_exclude:
        v = engine.value(c, code)
        hit = compare(v, c.op, c.value)
        lines.append(_line("股票池", "exclude", c, v, None if hit is None else not hit))
    if engine.theme:
        tag = engine.signal_theme(ctx, code)
        for c in engine.theme:
            v = engine.value(c, code, tag)
            line = _line(f"择题材（{tag}）" if tag else "择题材", "require", c, v, compare(v, c.op, c.value))
            if c.ind == "theme_recent_leader" and v and c.value:
                evidence = engine.leader_evidence(ctx, code)
                if evidence:
                    age = f"距选股日 {evidence['days_ago']} 个交易日" if evidence["days_ago"] else "选股日"
                    line["value"] = f"是 · {evidence['date']} 龙一（{age}） · 成分快照 {evidence['snapshot']}"
            lines.append(line)
    for c in engine.stock:
        v = engine.value(c, code)
        lines.append(_line("择股", "require", c, v, compare(v, c.op, c.value)))
    return lines


def missing_conditions(engine: Engine, ctx: DayCtx, code: str) -> list[dict]:
    out: list[dict] = []
    tags = engine.themes_of(ctx, code)
    for section, items in (("股票池", engine.pool_exclude), ("择股", engine.stock)):
        for c in items:
            if engine.value(c, code) is None:
                out.append({"section": section, "condition": c.text, "reason": why_missing(engine, c, ctx, code)})
    if engine.theme:
        if not tags:
            reason = ("没有可用的当日成分或题材记录，无法追踪历史龙一" if engine.leader_rules
                      else "这一天没有这只股票的题材数据（没有成分快照，或它涨停了但不在涨停池快照里）")
            out.append({"section": "择题材", "condition": "所属题材", "reason": reason})
        else:
            for c in engine.theme:
                if any(engine.value(c, code, t) is None for t in tags):
                    out.append({"section": "择题材", "condition": c.text, "reason": why_missing(engine, c, ctx, code)})
    return out


def today_picks(req: dict, *, root: Optional[Path] = None, today: Optional[date] = None) -> dict:
    """请求：{tactic, date?（默认面板最后一天）, context?: {watchlist}}。"""
    tactic = req.get("tactic")
    errors = validate(tactic)
    if errors:
        raise Refused("战法规则没有通过校验：" + "；".join(e["message"] for e in errors[:5]), "按提示改好规则再看")
    assert isinstance(tactic, dict)
    t = normalize(tactic)
    bound = report.cutoff(req.get("as_of"), today or datetime.now().date())
    explain_code = req.get("explain_code")
    if explain_code is not None and (not isinstance(explain_code, str) or not re.fullmatch(r"[0-9]{6}", explain_code)):
        raise Refused("反查代码须为六位数字")
    want = req.get("date")
    if want is not None:
        try:
            want = date.fromisoformat(str(want)).isoformat()
        except ValueError as exc:
            raise Refused("日期要写成 YYYY-MM-DD", "检查 date") from exc
        if want > (today or datetime.now().date()).isoformat():
            raise Refused(f"{want} 是未来日期，还没有收盘数据", "不带日期，看最近一个交易日")

    def once() -> tuple[dict, list[str], str, Engine, DayCtx]:
        status, days, _files = report.usable_days(root)
        days = [d for d in days if d <= bound]
        if not days:
            raise Refused(f"截至 {bound} 没有可用行情")
        target = days[-1] if want is None else want
        if target not in days:
            raise Refused(f"面板里没有 {target} 这一天（能用的是 {days[0]} 至 {days[-1]}，非交易日没有行情）",
                          "换一个交易日，或不带日期看最近一个交易日")
        i = days.index(target)
        seed = days[i - 1] if i > 0 else None
        engine = Engine(t, Config(strict=req.get("execution", "strict") == "strict"), report.effective_starts(status))
        engine.history_limit = engine.required_history()
        ctx: Optional[DayCtx] = None
        for day in report.stream_days(days[max(0, i - WARMUP_DAYS)], target, days, root):
            c = engine._ingest(day)
            if day["date"] == target:
                ctx = c
            elif day["date"] == seed:
                engine._select(c, record=False)
            else:
                engine.prev_passed = set()
        assert ctx is not None
        return status, days, target, engine, ctx

    return picks_from_context(req, *report.with_stable_panel(once))


def picks_from_context(req: dict, status: dict, days: list[str], target: str, engine: Engine, ctx: DayCtx) -> dict:
    """共享最终日的只读行情。engine.prev_passed 必须仍为前一日的集合。"""
    t = engine.t
    explain_code = req.get("explain_code")
    want = req.get("date")
    prev = set(engine.prev_passed)
    trace: dict[str, tuple] = {}
    timing, passed, missing = engine.screen(ctx, trace=trace)
    rank = t["rank"]
    fresh = [c for c in passed if c not in prev] if rank["skip_prev_selected"] else list(passed)
    order, rank_missing = engine.rank_candidates(fresh)
    unknown_rank = set(rank_missing)
    missing.extend(rank_missing)
    picks, cut = order[:rank["top"]], order[rank["top"]:]
    ranking = rank_label(rank)
    name_of = lambda code: ctx.rows[code]["name"]  # noqa: E731

    timing_lines: list[dict] = []
    for c in engine.timing:
        v = engine.value(c, None)
        timing_lines.append({"condition": c.text, "value": show(c, v), "ok": compare(v, c.op, c.value),
                             "reason": why_missing(engine, c, ctx, "") if v is None else None})
    def rank_details(code: str) -> tuple[Compiled, str]:
        ind, value, tier = engine.rank_reading(code)
        spec = engine.rank_pct if engine.rank_pct and ind == "pct" else engine.rank
        return spec, (tier + " · " if tier else "") + show(spec, value)

    out_picks = []
    for n, (code, v) in enumerate(picks):
        out_picks.append({
            "order": n + 1, "code": code, "name": name_of(code), "theme": engine.signal_theme(ctx, code),
            "rank_value": None if v is None else round(float(v), 4), "rank_shown": rank_details(code)[1],
            "rank_text": f"分档第 {n + 1} 名" if rank.get("limit_tiers") else f"{ranking}排在第 {n + 1} 名",
            "basis": basis(engine, ctx, code),
        })
    by_condition: dict[str, int] = {}
    missing_rows: list[dict] = []
    for code in sorted(missing):
        conds = ([{"section": "排序", "condition": ranking, "reason": why_missing(engine, rank_details(code)[0], ctx, code)}]
                 if code in unknown_rank else missing_conditions(engine, ctx, code))
        if timing is None:
            conds.extend({"section": "择时", "condition": x["condition"], "reason": x["reason"]}
                         for x in timing_lines if x["ok"] is None)
        for item in conds:
            by_condition[item["condition"]] = by_condition.get(item["condition"], 0) + 1
        if len(missing_rows) < MAX_MISSING:
            missing_rows.append({"code": code, "name": name_of(code), "conditions": conds})
    notes: list[str] = list(extras.active().notes(history=False, day=target))
    if timing is None:
        notes.append("择时条件缺数据：这一天符合其余条件的股票都记为「缺数据，无法判定」，没有列为入选")
    files = status.get("files") or {}
    if files.get("last") and files["last"] > target and want is None and req.get("as_of") is None:
        notes.append(f"{files['last']} 的行情已下载但派生数据还没算好，这里看的是 {target}")
    if status.get("updating"):
        notes.append(str(status["updating"].get("text") or "面板正在更新"))
    if t["buy_groups"]:
        notes.append("这条战法有盘中买点组：要到下一个交易日盘中逐分钟判，这里只列盘后选出的股票")
    live = sum(1 for r in ctx.rows.values() if not r["halt"])
    dedupe_label = "前一交易日榜内" if rank.get("dedupe") == "ranked" else "前一交易日曾达标"
    stages: list[dict] = []
    remaining = live

    def stage(label: str, ok: int, missing_count: int = 0) -> None:
        nonlocal remaining
        stages.append({"label": label, "input": remaining, "passed": ok, "missing": missing_count})
        remaining = ok

    if engine.timing:
        stage("择时", live if timing else 0, live if timing is None else 0)
    active = list(trace.values()) if timing else []
    for i, (label, conditions) in enumerate((("股票池", engine.pool_exclude), ("择股", engine.stock), ("择题材", engine.theme))):
        if conditions:
            count = sum(values[i] is None for values in active)
            active = [values for values in active if values[i] is True]
            stage(label, len(active), count)
    if rank["skip_prev_selected"]:
        stage("去重", len(fresh))
    stage("排序有效", len(order), len(rank_missing))
    stage("入选", len(picks))
    explain = None
    if explain_code:
        code = current_code(explain_code)      # 旧报告、旧链接里的北交所老代码
        row = ctx.rows.get(code)
        place = next((i + 1 for i, pair in enumerate(order) if pair[0] == code), None)
        details = basis(engine, ctx, code) if row and not row["halt"] else []
        shown = rank_details(code)[1] if row and not row["halt"] else "缺数据"
        if not row:
            state, reason = "无行情", "当日面板中没有这只股票"
        elif row["halt"]:
            state, reason = "停牌", "当日停牌，不参加筛选"
        elif timing is False:
            state, reason = "择时未通过", "当日市场条件未满足"
        elif code in unknown_rank:
            state, reason = "排序缺数据", why_missing(engine, rank_details(code)[0], ctx, code)
        elif code in missing:
            gaps = missing_conditions(engine, ctx, code)
            state = "条件缺数据"
            reason = "择时条件缺数据" if timing is None else "、".join(x["condition"] for x in gaps) or "条件无法判断"
        elif place is not None:
            state = "入选" if place <= rank["top"] else "排名落选"
            reason = f"{ranking}第 {place} 名，取前 {rank['top']} 只"
        elif code in passed:
            state, reason = "去重", dedupe_label
        else:
            values = trace[code]
            state = "股票池剔除" if values[0] is False else "择股未通过" if values[1] is False else "择题材未通过"
            reason = next((x["condition"] for x in details if x["ok"] is False and x["section"].startswith(state[:2])),
                          "所属题材未达标" if values[2] is False else "未通过当前条件组合")
        explain = {"code": code, "name": name_of(code) if row else "", "status": state, "reason": reason,
                   "rank": place, "rank_shown": shown, "basis": details}
    return {
        "stages": stages, "explain": explain,
        "date": target, "panel": {"first": days[0], "last": days[-1]},
        "tactic_name": t["name"], "rules_text": render_text(t, strict=req.get("execution", "strict") == "strict"),
        "timing": {"result": timing, "mode": t["timing"]["mode"], "items": timing_lines},
        "rank": {"text": f"{'先去掉' + dedupe_label + '的，再' if rank['skip_prev_selected'] else ''}{ranking}取前 {rank['top']} 只",
                 "top": rank["top"], "skip_prev_selected": rank["skip_prev_selected"],
                 "dedupe": rank.get("dedupe") or ("passed" if rank["skip_prev_selected"] else "none")},
        "buy_at": FILL_TEXT.get(t["fill"]["at"], "下一个交易日"),
        "picks": out_picks,
        "counts": {"stocks": live, "passed": len(passed), "missing": len(missing), "consecutive": len(passed) - len(fresh),
                   "rank_cut": len(cut), "picked": len(out_picks)},
        "consecutive": [{"code": c, "name": name_of(c)} for c in sorted(set(passed) - set(fresh))][:MAX_LISTED],
        "rank_cut": [{"code": c, "name": name_of(c), "rank_shown": rank_details(c)[1]} for c, _ in cut[:MAX_LISTED]],
        "missing": missing_rows,
        "missing_by_condition": [{"condition": k, "count": v} for k, v in sorted(by_condition.items(), key=lambda kv: (-kv[1], kv[0]))],
        "notes": notes,
        "computed_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "statement": STATEMENT,
        "note": "按这条战法的盘后选股层在这一天选一次，程序计算，不经过模型；入选的股票按规则在" +
                FILL_TEXT.get(t["fill"]["at"], "下一个交易日") + "买入，能不能买进要看那天的成交假设",
    }
