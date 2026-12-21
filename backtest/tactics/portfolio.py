"""模式（组合）回测与模拟账本：几条战法 + 仓位档位、名额、单票 / 同题材上限、预留、风控，合成一个虚拟账户逐日记账。

全是程序按用户规则算的确定性结果，不经模型。契约见 CONTRACT.md 第 7、8 节。

- 选股、排序、去连续入选、成交假设、卖点、费率、滑点、T+1、涨跌停顺延：每条战法各用一个第一期的 Engine，口径不另写。
- 记账用的参照都是「前一交易日收盘」的总资产和持仓市值：T 日收盘后就能把 T+1 的仓位上限和每只的金额算出来，
  所以次日计划（plan）和回测里实际发生的买入用的是同一套数。
- 没有前视：Simulator 一天一天喂面板，T 日的账本和 T+1 计划只用到日期 ≤ T 的面板。
- 账本可以接着算：to_state() 存账户、持仓、待买候选；续算时用面板把战法引擎重新预热（状态里不存行情）。
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
from dataclasses import asdict, dataclass, field, replace
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

from backtest.tactics import ast, columnar, extras, intraday, report
from backtest.tactics import gate as gating
from backtest.tactics.ast import catalog, check_condition, condition_text
from backtest.tactics.engine import EXIT_REASON, WARMUP_DAYS, Compiled, Config, DayCtx, Engine, Leg, Sample, compare
from backtest.tactics.limits import fee_rates_on
from backtest.tactics.panel import board_of
from backtest.tactics.report import Refused, _r
from backtest.tactics.sources import calendar as calendar_src

STATEMENT = "历史统计不代表未来收益，不构成投资建议"
HERE = Path(__file__).resolve().parent
MAX_STRATEGIES = 10
MAX_TIERS = 6
MAX_RISK = 6
MAX_CONDITIONS = 10
DEFAULT_CAPITAL = 200_000.0
STATE_SCHEMA = 3
MIN_COMMISSION = 5.0             # 每笔佣金最低 5 元（佣金比例是 0 时不收）
RISK_ACTIONS = ("no_new", "clear_all", "reduce_to", "sell_matched")
ACCOUNT_INDICATORS = ("acct_holdings", "acct_position_pct", "acct_day_pnl_pct", "acct_drawdown_pct", "acct_candidates",
                      "acct_bought_today", "acct_bought_tenths")
INTRADAY_ACCOUNT = ("acct_holdings", "acct_position_pct", "acct_day_pnl_pct", "acct_drawdown_pct")

MODE_DEFAULTS: dict[str, Any] = {
    "tiers": [], "default_tier": 10, "max_holdings": 5, "max_per_stock": 2, "max_per_theme": None,
    "max_turnover_pct": None,
    "pick_cap": 10, "take_order": "by_order", "risk": [], "open_gate": None,
}
STRATEGY_DEFAULTS: dict[str, Any] = {
    "id": None, "version": None, "enabled": True, "pick_cap": "auto", "lot": "equal",
    "gate": {"mode": "always", "items": []}, "reserve": 0,
}

# 样本去向：前四项来自各战法引擎，其余是模式这一层的
FUNNEL_ORDER = ["missing", "consecutive", "rank_cut", "gate_off", "strategy_cap", "duplicate", "mode_cap", "no_buy_data",
                "halted", "limit_open", "no_minute", "no_trigger", "no_open", "already_held", "slot_full", "crowded", "theme_full", "no_quota",
                "ex_right", "holding", "counted"]
FUNNEL_LABEL = {
    "missing": "条件缺数据，无法判定",
    "consecutive": "昨日达标后剔除（排名前去重）",
    "rank_cut": "排序后不在该战法每天前几只里",
    "gate_off": "该战法当天的启用条件不满足",
    "strategy_cap": "超出该战法每天候选上限",
    "duplicate": "被判重去掉（另一条战法已选中，或已在待买候选里）",
    "mode_cap": "超出模式每天候选上限",
    "no_buy_data": "买入日还没有行情（区间或面板只到这里）",
    "halted": "买入日停牌",
    "limit_open": "涨停买不进（开盘即涨停，或盘中买点触发后下一分钟开在涨停价）",
    "no_minute": "缺分钟数据（买入日这只股票不在分钟池，或分钟线还没回补到那天）",
    "no_trigger": "盘中买点没有触发",
    "no_open": "空仓未买（仓位档位为 0，或风控禁止开新仓）",
    "already_held": "已持有，不重复买",
    "slot_full": "名额已满未买",
    "crowded": "同刻被挤掉（同一时刻候选多于空余名额）",
    "theme_full": "同题材已满未买",
    "no_quota": "额度不足未买（仓位上限、预留、单票上限或现金不够买一手）",
    "ex_right": "持有期遇面板缺口，按缺口前收盘价了结，不计入统计",
    "holding": "还在持有，没有了结",
    "counted": "计入统计",
}
SAMPLE_STATUSES = FUNNEL_ORDER[3:]


# ── 模式：校验、补默认值、规则文字 ──

def _is_num(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value and abs(value) < 1e15


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _presets() -> dict[str, dict]:
    data = json.loads((HERE / "presets.json").read_text(encoding="utf-8"))
    return {item["id"]: item["tactic"] for item in data["presets"]}


def _strategy_tactic(item: dict) -> Optional[dict]:
    if isinstance(item.get("tactic"), dict):
        return item["tactic"]
    preset = item.get("preset")
    return _presets().get(preset) if isinstance(preset, str) else None


def _tenths(value: Any) -> str:
    return f"{float(value):g} 成"


def validate_mode(mode: Any) -> list[dict]:
    """返回 [{path, message}]；空列表 = 通过。"""
    errors: list[dict] = []

    def err(path: str, message: str) -> None:
        errors.append({"path": path, "message": message})

    if not isinstance(mode, dict):
        return [{"path": "", "message": "模式必须是一个 JSON 对象"}]
    known = set(MODE_DEFAULTS) | {"name", "note", "version", "strategies"}
    for key in mode:
        if key not in known:
            err(key, f"不认识的字段「{key}」")
    name = mode.get("name")
    if not isinstance(name, str) or not name.strip():
        err("name", "模式名称不能为空")
    elif len(name) > 40:
        err("name", "模式名称最多 40 个字")

    strategies = mode.get("strategies")
    if not isinstance(strategies, list) or not strategies:
        err("strategies", "模式里至少要有一条战法")
        strategies = []
    elif len(strategies) > MAX_STRATEGIES:
        err("strategies", f"一个模式最多 {MAX_STRATEGIES} 条战法")
    enabled = 0
    reserved = 0.0
    for i, item in enumerate(strategies):
        path = f"strategies[{i}]"
        if not isinstance(item, dict):
            err(path, "每条战法必须是对象")
            continue
        for key in item:
            if key not in set(STRATEGY_DEFAULTS) | {"tactic", "preset"}:
                err(f"{path}.{key}", f"不认识的字段「{key}」")
        tactic = _strategy_tactic(item)
        if tactic is None:
            if "preset" in item and "tactic" not in item:
                err(f"{path}.preset", f"没有「{item.get('preset')}」这条预设战法")
            else:
                err(f"{path}.tactic", "要给这条战法的完整规则（tactic），或给预设战法的 id（preset）")
        else:
            for e in ast.validate(tactic):
                err(f"{path}.tactic.{e['path']}".rstrip("."), e["message"])
        if not isinstance(item.get("enabled", True), bool):
            err(f"{path}.enabled", "是否启用必须是 true 或 false")
        elif item.get("enabled", True):
            enabled += 1
        version = item.get("version")
        if version is not None and not (_is_int(version) and version >= 1):
            err(f"{path}.version", "战法版本必须是正整数")
        if item.get("id") is not None and not isinstance(item["id"], str):
            err(f"{path}.id", "战法 id 必须是文字")
        cap = item.get("pick_cap", "auto")
        if cap != "auto" and not (_is_int(cap) and 1 <= cap <= ast.MAX_TOP):
            err(f"{path}.pick_cap", f"每天最多候选必须是 1 到 {ast.MAX_TOP} 的整数，或 auto（按战法自己的「每天取前几只」）")
        lot = item.get("lot", "equal")
        if lot != "equal" and not (_is_num(lot) and 0 < lot <= 10):
            err(f"{path}.lot", "每只几成必须大于 0、不超过 10，或 equal（按最多持有只数等分当天的仓位上限）")
        reserve = item.get("reserve", 0)
        if not (_is_num(reserve) and 0 <= reserve <= 10):
            err(f"{path}.reserve", "预留仓位必须是 0 到 10 成")
        elif item.get("enabled", True) is True:
            reserved += float(reserve)
        gate = item.get("gate", STRATEGY_DEFAULTS["gate"])
        if not isinstance(gate, dict) or gate.get("mode", "always") not in ("always", "all", "any"):
            err(f"{path}.gate", "启用条件必须是 {mode, items}，mode 是 always（一直启用）、all（全部满足）或 any（任一满足）")
        else:
            items = gate.get("items", [])
            if not isinstance(items, list):
                err(f"{path}.gate.items", "条件必须是数组")
            elif gate.get("mode", "always") == "always":
                if items:
                    err(f"{path}.gate.items", "一直启用时不用填条件")
            elif not items:
                err(f"{path}.gate.items", "启用条件至少填一条大盘层条件，或把 mode 改成 always")
            elif len(items) > MAX_CONDITIONS:
                err(f"{path}.gate.items", f"启用条件最多 {MAX_CONDITIONS} 条")
            else:
                for j, cond in enumerate(items):
                    check_condition(cond, f"{path}.gate.items[{j}]", "market", err)
    if strategies and not enabled:
        err("strategies", "至少要启用一条战法")
    if reserved > 10 + 1e-9:
        err("strategies", f"各战法的预留仓位加起来是 {reserved:g} 成，超过了 10 成")

    max_turnover = mode.get("max_turnover_pct")
    if max_turnover is not None and (not _is_num(max_turnover) or not 0 < max_turnover <= 100):
        err("max_turnover_pct", "前日成交额占比上限需大于 0 且不超过 100%，留空表示不设限制")
    tiers = mode.get("tiers", [])
    if not isinstance(tiers, list):
        err("tiers", "仓位档位必须是数组")
        tiers = []
    elif len(tiers) > MAX_TIERS:
        err("tiers", f"仓位档位最多 {MAX_TIERS} 档")
    for i, tier in enumerate(tiers):
        path = f"tiers[{i}]"
        if not isinstance(tier, dict):
            err(path, "每一档必须是 {weight, conditions} 对象")
            continue
        for key in tier:
            if key not in ("weight", "conditions"):
                err(f"{path}.{key}", f"不认识的字段「{key}」")
        if not (_is_num(tier.get("weight")) and 0 <= tier["weight"] <= 10):
            err(f"{path}.weight", "这一档的仓位必须是 0 到 10 成")
        _check_conditions(tier.get("conditions"), f"{path}.conditions", "market", "仓位档位", err)
    default_tier = mode.get("default_tier", MODE_DEFAULTS["default_tier"])
    if not (_is_num(default_tier) and 0 <= default_tier <= 10):
        err("default_tier", "默认仓位必须是 0 到 10 成")
    holdings = mode.get("max_holdings", MODE_DEFAULTS["max_holdings"])
    if not (_is_int(holdings) and 1 <= holdings <= 50):
        err("max_holdings", "最多持有几只必须是 1 到 50 的整数")
    per_stock = mode.get("max_per_stock", MODE_DEFAULTS["max_per_stock"])
    if not (_is_num(per_stock) and 0 < per_stock <= 10):
        err("max_per_stock", "单票上限必须大于 0、不超过 10 成")
    per_theme = mode.get("max_per_theme")
    if per_theme is not None and not (_is_int(per_theme) and 1 <= per_theme <= 50):
        err("max_per_theme", "同题材上限必须是 1 到 50 的整数，不限就填 null")
    pick_cap = mode.get("pick_cap", MODE_DEFAULTS["pick_cap"])
    if not (_is_int(pick_cap) and 1 <= pick_cap <= 100):
        err("pick_cap", "模式每天候选上限必须是 1 到 100 的整数")
    if mode.get("take_order", "by_order") not in ("by_order", "round_robin"):
        err("take_order", "取票方式只能是 by_order（按战法顺序）或 round_robin（各战法轮流）")

    risk = mode.get("risk", [])
    if not isinstance(risk, list):
        err("risk", "风控规则必须是数组")
        risk = []
    elif len(risk) > MAX_RISK:
        err("risk", f"风控规则最多 {MAX_RISK} 条")
    for i, rule in enumerate(risk):
        path = f"risk[{i}]"
        if not isinstance(rule, dict):
            err(path, "每条风控规则必须是 {when, conditions, action, value} 对象")
            continue
        for key in rule:
            if key not in ("when", "at", "conditions", "action", "value"):
                err(f"{path}.{key}", f"不认识的字段「{key}」")
        when = rule.get("when", "close")
        action = rule.get("action")
        value: Any = rule.get("value")
        conds = rule.get("conditions")
        layers_used = {catalog().get(str(c.get("ind")), {}).get("layer") for c in conds if isinstance(c, dict)} \
            if isinstance(conds, list) else set()
        if when not in ("close", "intraday"):
            err(f"{path}.when", "只能是 close（每天收盘后判，次日执行）或 intraday（盘中某个时刻判，当场执行）")
        if when == "intraday":
            at: Any = rule.get("at")
            if not _is_int(at) or not 931 <= at <= 1455 or at % 100 > 59 or 1130 < at < 1300:
                err(f"{path}.at", "盘中风控要填判定时刻 at：0931 到 1455 之间的交易时刻（四位数字 HHMM）")
            _check_conditions(conds, f"{path}.conditions", "account", "盘中风控规则", err)
            for j, cond in enumerate(conds if isinstance(conds, list) else []):
                if isinstance(cond, dict) and cond.get("ind") in ACCOUNT_INDICATORS and cond.get("ind") not in INTRADAY_ACCOUNT:
                    err(f"{path}.conditions[{j}].ind", "盘中风控只能用：持仓只数、仓位、当日盈亏、回撤这四个账户读数")
            if action == "sell_matched":
                err(f"{path}.action", "盘中风控不支持 sell_matched（按持仓条件卖），持仓条件只在收盘后判")
        else:
            if "at" in rule:
                err(f"{path}.at", "判定时刻 at 只在 when = intraday 时有用")
            _check_conditions(conds, f"{path}.conditions", ("market", "account", "holding"), "风控规则", err)
            if "holding" in layers_used and action in RISK_ACTIONS and action != "sell_matched":
                err(f"{path}.action", "用了持仓层条件的风控规则是逐只持仓判的，动作只能是 sell_matched（卖出满足条件的那几只）")
            if action == "sell_matched" and "holding" not in layers_used:
                err(f"{path}.conditions", "sell_matched 至少要有一条持仓层条件（持有期浮盈、自峰值回撤、未创新高天数等）")
        if action not in RISK_ACTIONS:
            err(f"{path}.action", "动作只能是 no_new（不开新仓）、clear_all（清仓）、reduce_to（减仓到几成）或 sell_matched（卖出满足持仓条件的那几只）")
        elif action == "reduce_to":
            if not (_is_num(value) and 0 <= value <= 10):
                err(f"{path}.value", "减仓到几成：value 必须是 0 到 10")
        elif action == "no_new":
            if value is not None and not (_is_int(value) and 1 <= value <= 20):
                err(f"{path}.value", "不开新仓几个交易日：value 必须是 1 到 20 的整数（不填 = 1）")
        elif value is not None:
            err(f"{path}.value", "清仓和按持仓条件卖出不用填 value")
    errors.extend(gating.validate_config(mode.get("open_gate"), "open_gate"))
    return errors


def _check_conditions(items: Any, path: str, layers: Any, what: str, err: Any) -> None:
    if not isinstance(items, list) or not items:
        err(path, f"{what}至少要有一条条件")
        return
    if len(items) > MAX_CONDITIONS:
        err(path, f"{what}最多 {MAX_CONDITIONS} 条条件")
    for j, cond in enumerate(items):
        check_condition(cond, f"{path}[{j}]", layers, err)
        if isinstance(cond, dict) and catalog().get(str(cond.get("ind")), {}).get("layer") in ("account", "holding") \
                and cond.get("offset"):
            err(f"{path}[{j}].offset", "账户层、持仓层指标只能取当日")


def normalize_mode(mode: dict) -> dict:
    """补默认值、把预设引用换成完整规则（不改传入的对象）。只在校验通过后用。"""
    out = copy.deepcopy(MODE_DEFAULTS)
    for key, value in mode.items():
        if key != "strategies":
            out[key] = copy.deepcopy(value)
    strategies = []
    for item in mode["strategies"]:
        tactic = ast.normalize(_strategy_tactic(item) or {})
        s = copy.deepcopy(STRATEGY_DEFAULTS)
        s.update({k: copy.deepcopy(v) for k, v in item.items() if k not in ("tactic", "preset")})
        if s["id"] is None and isinstance(item.get("preset"), str) and "tactic" not in item:
            s["id"] = f"preset:{item['preset']}"
        s["gate"] = {"mode": s["gate"].get("mode", "always"),
                     "items": [{**c, "offset": c.get("offset", 0)} for c in s["gate"].get("items", [])]}
        s["tactic"] = tactic
        strategies.append(s)
    out["strategies"] = strategies
    out["tiers"] = [{"weight": t["weight"], "conditions": [{**c, "offset": c.get("offset", 0)} for c in t["conditions"]]}
                    for t in out["tiers"]]
    out["risk"] = [{"when": r.get("when", "close"), **({"at": r["at"]} if r.get("when") == "intraday" else {}),
                    "conditions": [{**c, "offset": c.get("offset", 0)} for c in r["conditions"]],
                    "action": r["action"], "value": r.get("value", 1 if r["action"] == "no_new" else None)}
                   for r in out["risk"]]
    out["open_gate"] = None if out.get("open_gate") is None else gating.merged(out["open_gate"])
    return out


def _strategy_label(s: dict) -> str:
    return s["tactic"]["name"] + (f"（v{s['version']}）" if s.get("version") else "")


def _tick_down(level: float) -> float:
    """写给人看的触发价向下取到分：引擎拿没取整的线和最低价比，股价最小变动 0.01 元，
    「最低价 ≤ 6.4954」就是「≤ 6.49」；四舍五入会写成 6.50，比真正触发的价高一分。"""
    return math.floor(level * 100 + 1e-6) / 100


def _tick_up(level: float) -> float:
    """止盈同理向上取到分：「最高价 ≥ 13.2046」就是「≥ 13.21」。"""
    return math.ceil(level * 100 - 1e-6) / 100


def _risk_action_text(rule: dict) -> str:
    if rule.get("when") == "intraday":
        if rule["action"] == "no_new":
            days = rule.get("value") or 1
            return "当天这一刻之后不再买" + ("" if days == 1 else f"，之后 {days - 1} 个交易日也不开新仓")
        if rule["action"] == "clear_all":
            return "按下一分钟的开盘价把能卖的持仓全部卖出（当天买的要到次日），当天不再买"
        return f"按下一分钟的开盘价把仓位减到 {_tenths(rule['value'])}以内（从浮亏最多的整只卖起），当天之后的买入仓位上限不超过 {_tenths(rule['value'])}"
    if rule["action"] == "sell_matched":
        return "下一个交易日开盘卖出满足条件的那几只"
    if rule["action"] == "no_new":
        days = rule.get("value") or 1
        return "下一个交易日不开新仓" if days == 1 else f"接下来 {days} 个交易日不开新仓"
    if rule["action"] == "clear_all":
        return "下一个交易日开盘全部卖出，当天不开新仓"
    return f"下一个交易日开盘把仓位减到 {_tenths(rule['value'])}以内（从浮亏最多的整只卖起），当天仓位上限不超过 {_tenths(rule['value'])}"


def render_mode(mode: dict) -> list[dict]:
    """把（已校验的）模式渲染成逐行规则文字：[{section, text}]。"""
    m = normalize_mode(mode)
    lines: list[dict] = []

    def add(section: str, text: str) -> None:
        lines.append({"section": section, "text": text})

    for i, s in enumerate(m["strategies"]):
        t = s["tactic"]
        cap = f"每天最多 {t['rank']['top']} 只候选（按战法自己的「每天取前几只」）" if s["pick_cap"] == "auto" \
            else f"每天最多 {min(s['pick_cap'], t['rank']['top'])} 只候选"
        lot = "每只按最多持有只数等分当天的仓位上限" if s["lot"] == "equal" else f"每只 {_tenths(s['lot'])}"
        gate = "一直启用" if s["gate"]["mode"] == "always" else \
            ("全部满足" if s["gate"]["mode"] == "all" else "任一满足") + "才启用：" + "；".join(condition_text(c) for c in s["gate"]["items"])
        reserve = f"预留 {_tenths(s['reserve'])}" if s["reserve"] else "不预留"
        state = "" if s["enabled"] else "（已停用，不参与）"
        add(f"战法 {i + 1}", f"{_strategy_label(s)}{state}：{cap}；{lot}；{gate}；{reserve}；"
                           f"卖点和最长持有按这条战法自己的规则，持有期用它的默认档（{t['default_hold']} 日）")
    if m["tiers"]:
        parts = [f"{'；'.join(condition_text(c) for c in t['conditions'])} → {_tenths(t['weight'])}" for t in m["tiers"]]
        add("仓位档位", "每天收盘后从上往下判，先满足的一档生效：" + "；否则 ".join(parts) + f"；都不满足 → {_tenths(m['default_tier'])}")
    else:
        add("仓位档位", f"固定 {_tenths(m['default_tier'])}")
    theme = "同题材不限" if m["max_per_theme"] is None else \
        f"同题材最多 {m['max_per_theme']} 只（题材 = 入选当天的主题材；没有题材成分、也没有涨停原因快照的日子这一条不生效）"
    add("名额", f"最多同时持有 {m['max_holdings']} 只；单票不超过 {_tenths(m['max_per_stock'])}；{theme}")
    order = "按战法的排列顺序依次取完" if m["take_order"] == "by_order" else "各战法轮流各取一只"
    add("候选", f"模式每天最多 {m['pick_cap']} 只候选；{order}；几条战法选中同一只只算一次（记在先取到它的那条战法名下）")
    if m["risk"]:
        for i, rule in enumerate(m["risk"]):
            head = f"每天 {rule['at'] // 100:02d}:{rule['at'] % 100:02d} 按当时的价格估算账户读数，全部满足时" \
                if rule["when"] == "intraday" else "每天收盘后判，全部满足时"
            add(f"风控 {i + 1}", f"{head}：{'；'.join(condition_text(c) for c in rule['conditions'])} → {_risk_action_text(rule)}")
    else:
        add("风控", "没有设风控规则")
    if m["open_gate"] is not None:
        og = m["open_gate"]
        add("开仓判定", f"每天收盘后算开仓打分和绝对规则（权重、阈值是这个模式自己配的）；打分 ≥ {og['risk']['low_min']:g} 记低风险、"
                        f"≤ {og['risk']['high_max']:g} 或绝对规则触发记高风险；" +
                        ("高风险时下一个交易日不开新仓" if og["enforce"] else "只显示读数，不拦买入") + f"。{gating.STATEMENT}")
    if m["max_turnover_pct"] is not None:
        add("流动性", f"单次模拟买入金额不超过前一交易日成交额的 {m['max_turnover_pct']:g}%，不足时缩量，缺少成交额不买")
    add("记账", "T 日收盘后选出候选，T+1 按各战法的成交假设买入（有盘中买点组的在盘中买）；主板、创业板按 100 股一手，"
               "科创板 200 股起、北交所 100 股起，之后 1 股递增；每笔佣金最低 5 元；现金分红单独记进现金；"
               "仓位上限、每只金额按前一交易日收盘的总资产算；卖出当天回笼的资金当天可用")
    return lines


def render_mode_text(mode: dict) -> list[str]:
    return [f"【{line['section']}】{line['text']}" for line in render_mode(mode)]


def checked_mode(mode: Any) -> dict:
    errors = validate_mode(mode)
    if errors:
        raise Refused("模式没有通过校验：" + "；".join(e["message"] for e in errors[:5]), "按提示改好再跑")
    return normalize_mode(mode)


# ── 模拟器 ──

@dataclass
class Position:
    sample: Sample
    si: int                    # 第几条战法（模式里的下标）
    shares: int
    cost: float                # 买入总成本（含佣金、过户费）
    rec: int                   # samples 里的下标
    themes: list[str] = field(default_factory=list)
    age: int = 0               # 买入后过了几个市场交易日（买入日 = 0）
    value: float = 0.0         # 最近一个收盘的市值
    basis: float = 0.0         # 算仓位占用时用的金额：昨收市值；当天新买的是成本
    resid: float = 1.0         # 没有分红送转明细的除权：折进持仓的倍数（市值 = 收盘价 × 股数 × resid）
    dividends: float = 0.0     # 持有期收到的现金分红合计（已进现金）

    @property
    def leg(self) -> Leg:
        return next(iter(self.sample.legs.values()))


@dataclass
class Candidate:
    sample: Sample
    si: int
    rec: int
    themes: Optional[list[str]]     # None = 入选当天没有涨停原因快照，或这只票当天没涨停
    rank_value: Optional[float]


def _lot_size(code: str) -> tuple[int, int]:
    """(递增单位, 最少买几股)。主板、创业板 100 股一手；科创板 200 股起、1 股递增；北交所 100 股起、1 股递增。"""
    board = board_of(code)
    if board == "star":
        return 1, 200
    if board == "bse":
        return 1, 100
    return 100, 100


def _next_weekdays(day: str, n: int) -> str:
    cursor = date.fromisoformat(day)
    while n > 0:
        cursor += timedelta(days=1)
        if cursor.weekday() < 5:
            n -= 1
    return cursor.isoformat()


class Simulator:
    def __init__(self, mode: dict, config: Optional[Config] = None, starts: Optional[dict[str, Optional[str]]] = None,
                 capital: float = DEFAULT_CAPITAL):
        """mode 必须已经 normalize_mode 过。"""
        self.mode = mode
        self.keep_rank_cut = False
        self.rank_cut: list[dict] = []
        self.relax_slots = False  # 对照只跳过名额检查，等分金额仍按原定持股数
        base = config or Config()
        self.cfg = Config(commission=base.commission, slippage=base.slippage, ex_right="adjust", strict=base.strict)
        self.active = [i for i, s in enumerate(mode["strategies"]) if s["enabled"]]
        self.engines: dict[int, Engine] = {}
        self.calendar: Optional[Callable[[str, int], tuple[list[str], bool]]] = None   # 之后 n 个交易日（官方日历）
        for i in self.active:
            t = copy.deepcopy(mode["strategies"][i]["tactic"])
            t["hold_days"] = [t["default_hold"]]          # 模式里每条战法只用它的默认档
            self.engines[i] = Engine(t, self.cfg, starts)
        self.lead = self.engines[self.active[0]]            # 大盘层条件借它来取值
        # 候选读数里的「近 20 个交易日涨幅」也要 20 天前的收盘，历史至少留 22 根（N + 2）。
        self.lead.history_limit = max([FACT_HISTORY] + [engine.required_history() for engine in self.engines.values()])
        self.gates = {i: [self.lead._compile(c) for c in mode["strategies"][i]["gate"]["items"]] for i in self.active}
        self.tiers = [[self.lead._compile(c) for c in t["conditions"]] for t in mode["tiers"]]
        self.risk = [[self.lead._compile(c) for c in r["conditions"]] for r in mode["risk"]]
        self.needs_minute = any(e.needs_minute or e.minute_for_order for e in self.engines.values()) or \
            any(r["when"] == "intraday" for r in mode["risk"])
        self.tail_curve: list[dict] = []
        self.dividend_log: list[dict] = []
        self.dividends_today: list[dict] = []
        self.gate_last: Optional[dict] = None
        self.screening: list[dict] = []
        self._after: list[dict] = []  # 按风控发生时刻保留不可变快照，买入只能读早于本次撮合的约束。
        self._risk_today: list[dict] = []
        self.initial = float(capital)
        self.cash = float(capital)
        self.equity = float(capital)
        self.peak = float(capital)
        self.positions: list[Position] = []
        self.pending: list[Candidate] = []
        self.samples: list[dict] = []
        self.curve: list[dict] = []
        self.risk_log: list[dict] = []
        self.next: dict[str, Any] = self._default_next()
        self.no_new_left = 0
        self.gate_open: dict[int, bool] = {i: True for i in self.active}
        self.start: Optional[str] = None
        self.as_of: Optional[str] = None
        self.days = 0
        self.theme_known_days = 0
        self.missing_days = {"tier": 0, "gate": 0, "risk": 0}
        self._missing_on: dict[str, str] = {}
        self._unknown_market = False
        self.buys_today: list[dict] = []
        self.sells_today: list[dict] = []
        self.skipped_today: list[dict] = []
        self.account: dict[str, Optional[float]] = {k: None for k in ACCOUNT_INDICATORS}

    def _default_next(self) -> dict[str, Any]:
        return {"cap": float(self.mode["default_tier"]), "tier": None, "no_new": False, "reasons": [], "risk": [],
                "open_gate": None}

    # ── 预热（只进历史，不记账） ──

    def _contexts(self, day: dict) -> dict[int, DayCtx]:
        """同一账户内的规则只解码一次行情。订单、筛选集合和派生值缓存仍各自持有。"""
        ctx = self.lead._ingest(day)
        views = {self.active[0]: ctx}
        for i in self.active[1:]:
            engine = self.engines[i]
            engine.hist, engine.cum, engine.theme_hist = self.lead.hist, self.lead.cum, self.lead.theme_hist
            engine.idx = ctx.idx
            current = replace(ctx, cache={})
            engine.recent.append(current)
            views[i] = current
        return views

    def warm(self, day: dict, seed: bool) -> None:
        contexts = self._contexts(day)
        for i, engine in self.engines.items():
            ctx = contexts[i]
            if seed:
                engine._select(ctx, record=False)
            else:
                engine.prev_passed = set()

    # ── 一个交易日 ──

    def step(self, day: dict, tail: bool = False) -> None:
        """tail：区间结束之后的跟踪日——只推进持仓和已选出的候选，不再选股，资金曲线记在 tail_curve。"""
        ctxs = self._contexts(day)
        ctx = ctxs[self.active[0]]
        today = ctx.date
        if self.start is None:
            self.start = today
        plan = self.next
        ref = self.equity                               # 前一交易日收盘的总资产：当天所有额度都按它算
        self.buys_today, self.sells_today, self.skipped_today, self.dividends_today = [], [], [], []
        self._dividends(day, ctx)
        self._risk_intraday(ctxs, ctx)

        still: list[Position] = []
        sold_late: list[Position] = []
        late_cash = 0.0
        for pos in self.positions:
            pos.age += 1
            s = pos.sample
            # 引擎的日序号随滚动预热改变；峰值只按买入后的相对日龄推进。
            peak_age = max(0, pos.leg.peak_idx - s.buy_idx)
            s.buy_idx = ctx.idx - pos.age
            pos.leg.peak_idx = s.buy_idx + peak_age
            self.engines[pos.si]._step(s, ctxs[pos.si])
            leg = pos.leg
            if leg.status == "done":
                proceeds = self._settle(pos, leg, today)
                if leg.sell_at == "open":
                    self.cash += proceeds
                else:
                    late_cash += proceeds
                    sold_late.append(pos)
            elif leg.status == "ex_right":
                self._settle_gap(pos, today)
                self.cash += pos.value
            else:
                still.append(pos)

        carry: list[Candidate] = []
        at_open = [c for c in self.pending if self.engines[c.si].t["fill"]["at"] == "open"]
        at_mid = self._by_trigger_time([c for c in self.pending if self.engines[c.si].t["fill"]["at"] == "intraday"], ctxs)
        at_close = [c for c in self.pending if self.engines[c.si].t["fill"]["at"] == "close"]
        held = still + sold_late                        # 开盘那一刻占着名额的：盘中、收盘才卖掉的也还占着
        occupied = len(held)
        self._buy_round(at_open, held, ctxs, ref, plan, carry, "open")
        self._buy_round(at_mid, held, ctxs, ref, plan, carry, "intraday")   # 盘中买入只用得上开盘卖出回笼的资金
        bought = held[occupied:]
        self.cash += late_cash                          # 盘中和收盘卖出回笼的资金，收盘买入时可用
        held = still + bought
        self._buy_round(at_close, held, ctxs, ref, plan, carry, "close")
        self.positions = held
        self.pending = carry

        market_value = 0.0
        for pos in self.positions:
            s = pos.sample
            raw = (s.last_close / (s.factor or 1.0)) if s.last_close is not None else (s.buy_px or 0.0)
            pos.value = raw * pos.shares * pos.resid
            pos.basis = pos.value
            market_value += pos.value
        prev_equity = self.equity
        self.equity = self.cash + market_value
        self.peak = max(self.peak, self.equity)
        self.days += 1
        self.as_of = today
        self.account = {
            "acct_holdings": float(len(self.positions)),
            "acct_position_pct": market_value / self.equity * 100 if self.equity > 0 else 0.0,
            "acct_day_pnl_pct": (self.equity / prev_equity - 1) * 100 if prev_equity > 0 else 0.0,
            "acct_drawdown_pct": (self.peak - self.equity) / self.peak * 100 if self.peak > 0 else 0.0,
            "acct_candidates": float(len(self.pending)),
            "acct_bought_today": float(len(self.buys_today)),
            "acct_bought_tenths": sum(b["amount"] or 0.0 for b in self.buys_today) / ref * 10 if ref > 0 else 0.0,
        }
        (self.tail_curve if tail else self.curve).append({
            "date": today, "equity": _r(self.equity), "cash": _r(self.cash), "market_value": _r(market_value),
            "position_pct": _r(self.account["acct_position_pct"]), "holdings": len(self.positions),
            "day_pnl": _r(self.equity - prev_equity), "day_return_pct": _r(self.account["acct_day_pnl_pct"], 3),
            "drawdown_pct": _r(self.account["acct_drawdown_pct"], 3), "cap": plan["cap"], "no_new": plan["no_new"],
            "buys": len(self.buys_today), "sells": len(self.sells_today),
            "dividends": _r(sum(d["cash"] for d in self.dividends_today)),
        })
        if tail:
            for engine in self.engines.values():
                engine.prev_passed = set()
        else:
            if ctx.modern or ctx.pool_available:
                self.theme_known_days += 1
            self._select(ctxs, ctx)
        self.account["acct_candidates"] = float(len(self.pending))
        self._decide_next(today, ctxs)

    def day_summary(self) -> dict:
        """刚走完的这一天（账本一次推进多天时，逐日返回）。"""
        point = (self.tail_curve or self.curve)[-1] if not self.curve else self.curve[-1]
        return {**point, "buys_list": self.buys_today, "sells_list": self.sells_today, "skipped_list": self.skipped_today,
                "dividends_list": self.dividends_today, "risk_triggered": self._risk_today + self.next["risk"],
                "next_cap": self.next["cap"], "next_no_new": self.next["no_new"]}

    # ── 分红送转 ──

    def _dividends(self, day: dict, ctx: DayCtx) -> None:
        """除权日：有分红送转明细的，现金分红进现金、送转加股数；没有明细（或有配股）的，把除权因子折进持仓。"""
        xdiv = day.get("xdiv") or {}
        for pos in self.positions:
            row = ctx.rows.get(pos.sample.code)
            if row is None or row["xr"] is None or abs(row["xr"] - 1.0) < 1e-9:
                continue
            div = xdiv.get(pos.sample.code)
            if not div or (len(div) > 2 and div[2]):
                pos.resid *= row["xr"]
                continue
            cash = pos.shares * float(div[0] or 0.0) / 10
            bonus = int(math.floor(pos.shares * float(div[1] or 0.0) / 10 + 1e-9))
            pos.shares += bonus
            pos.dividends += cash
            self.cash += cash
            if cash or bonus:
                item = {"date": ctx.date, "code": pos.sample.code, "name": pos.sample.name, "cash": _r(cash) or 0.0,
                        "bonus_shares": bonus, "per10_cash": div[0], "per10_shares": div[1], "shares_after": pos.shares}
                self.dividends_today.append(item)
                self.dividend_log.append(item)

    # ── 盘中风控 ──

    def _risk_intraday(self, ctxs: dict[int, DayCtx], ctx: DayCtx) -> None:
        """在规则给的时刻，按「开盘前的持仓 × 那一刻的价格」估账户读数；触发就按下一分钟的开盘价卖。
        按持仓快照观察，不含当日新仓。必要分钟报价缺失时不估价卖出，暂停后续新增模拟仓位。"""
        self._after = []
        self._risk_today = []
        rules = sorted(((r["at"], i) for i, r in enumerate(self.mode["risk"]) if r["when"] == "intraday"))
        if not rules or not self.positions:
            return
        for at, i in rules:
            rule = self.mode["risk"][i]
            mi = intraday.minute_index(at)
            est: list[tuple[Position, float, Optional[float]]] = []
            next_ticks: dict[str, int] = {}
            unavailable = []
            for pos in self.positions:
                code = pos.sample.code
                row = ctx.rows.get(code)
                if row is not None and row["halt"]:
                    est.append((pos, pos.value, None))
                    continue
                me = self.engines[pos.si].minute_of(ctxs[pos.si], code)
                k = me.at_or_before(mi) if me is not None else None
                if me is None or k is None or me.t[k] != at:
                    unavailable.append(code)
                    est.append((pos, pos.value, None))
                    continue
                nxt = k + 1
                sell = None
                if nxt < len(me) and me.t[nxt] <= intraday.LAST_FILL and me.o[nxt] > 0:
                    sell = me.o[nxt]
                    next_ticks[code] = me.t[nxt]
                est.append((pos, me.c[k] * pos.shares * pos.resid, sell))
            after = {**(self._after[-1] if self._after else {"no_new": False, "cap": None}), "at": at}
            if unavailable and (any(c.ind != "acct_holdings" for c in self.risk[i]) or rule["action"] == "reduce_to"):
                self._note_missing("risk", ctx.date)
                self._after.append({**after, "no_new": True})
                self._risk_today.append({"when": "intraday", "at": at, "rule": i, "sell": [], "action": "unverified",
                                         "text": f"{at//100:02d}:{at%100:02d} 风控 {i+1} 缺 {len(unavailable)} 只持仓分钟价，暂停此后的新仓"})
                self.risk_log.append({**self._risk_today[-1], "date": ctx.date})
                continue
            value = sum(v for _p, v, _s in est)
            equity = self.cash + value
            peak = max(self.peak, equity)
            acct = {"acct_holdings": float(len(self.positions)),
                    "acct_position_pct": value / equity * 100 if equity > 0 else 0.0,
                    "acct_day_pnl_pct": (equity / self.equity - 1) * 100 if self.equity > 0 else 0.0,
                    "acct_drawdown_pct": (peak - equity) / peak * 100 if peak > 0 else 0.0}
            if not all(compare(acct.get(c.ind), c.op, c.value) is True for c in self.risk[i]):
                continue
            sold: list[str] = []
            if rule["action"] == "no_new":
                after["no_new"] = True
                self.no_new_left = max(self.no_new_left, int(rule.get("value") or 1) - 1)
            elif rule["action"] == "clear_all":
                after["no_new"] = True
                for pos, _v, sell in est:
                    if sell is not None and pos.leg.force is None:
                        pos.leg.force = [sell, "risk_intraday", next_ticks[pos.sample.code]]
                        sold.append(pos.sample.code)
            else:
                target = float(rule["value"])
                after["cap"] = target if after["cap"] is None else min(after["cap"], target)
                left = sum(v for p, v, _s in est if p.leg.force is None)
                for pos, v, sell in sorted(est, key=lambda e: ((e[1] / e[0].cost - 1) if e[0].cost else 0.0, e[0].sample.code)):
                    if equity <= 0 or left / equity * 10 <= target + 1e-9:
                        break
                    if sell is None or pos.leg.force is not None:
                        continue
                    pos.leg.force = [sell, "risk_intraday", next_ticks[pos.sample.code]]
                    left -= v
                    sold.append(pos.sample.code)
            self._after.append(after)
            event = {"date": ctx.date, "rule": i, "action": rule["action"], "sell": sold, "when": "intraday",
                     "at": at, "account": {k: _r(v, 3) if not unavailable or k == "acct_holdings" else None for k, v in acct.items()}}
            self.risk_log.append(event)
            self._risk_today.append({**event, "text": f"{at//100:02d}:{at%100:02d} 风控 {i+1} 触发，{_risk_action_text(rule)}"})

    def _by_trigger_time(self, cands: list[Candidate], ctxs: dict[int, DayCtx]) -> list[Candidate]:
        """盘中买点的候选按触发后成交的时刻排（同一分钟按原来的顺序）；没触发的排在后面。"""
        keyed = []
        for n, c in enumerate(cands):
            engine, ctx = self.engines[c.si], ctxs[c.si]
            fail, _px = engine.fill_check(c.sample, ctx)
            info = engine._fills.get((c.sample.code, ctx.idx))
            keyed.append((int(info["time"]) if not fail and info else 9999, n, c))
        keyed.sort(key=lambda x: (x[0], x[1]))
        return [c for _t, _n, c in keyed]

    def _commission(self, amount: float) -> float:
        return max(MIN_COMMISSION, amount * self.cfg.commission) if amount > 0 and self.cfg.commission > 0 else 0.0

    # ── 卖出结算 ──

    def _fees(self, day: str) -> dict:
        return fee_rates_on(date.fromisoformat(day))

    def _settle(self, pos: Position, leg: Leg, today: str) -> float:
        s = pos.sample
        rates = self._fees(today)
        gross = (leg.sell_px or 0.0) * pos.shares * pos.resid
        fee = self._commission(gross)
        proceeds = gross * (1 - rates["transfer_fee"] - rates["stamp_tax_sell"]) - fee
        reason = EXIT_REASON.get(leg.reason or "", leg.reason or "")
        if leg.deferred:
            reason = f"{reason}（跌停或停牌顺延 {leg.deferred} 日）"
        pnl = proceeds + pos.dividends - pos.cost
        ret = pnl / pos.cost * 100 if pos.cost > 0 else None          # 按这一笔实际的现金进出算（含最低佣金、现金分红）
        excess = None if leg.bench is None or ret is None else ret - leg.bench
        rec = self.samples[pos.rec]
        rec.update({"status": "counted", "status_label": FUNNEL_LABEL["counted"], "sell_date": today,
                    "sell_at": "开盘" if leg.sell_at == "open" else "盘中或收盘",
                    "sell_price": _r(leg.sell_px, 3), "exit_reason": reason, "return_pct": _r(ret),
                    "excess_pct": _r(excess), "pnl": _r(pnl), "holding": False, "hold_days": pos.age,
                    "shares_sold": pos.shares, "dividends": _r(pos.dividends), "sell_commission": _r(fee),
                    "sell_tax": _r(gross - proceeds - fee), "sell_notional": _r(gross),
                    "_ret": ret, "_excess": excess})
        self.sells_today.append({"code": s.code, "name": s.name, "strategy": pos.si, "strategy_name": rec["strategy_name"],
                                 "buy_date": s.buy_date, "price": _r(leg.sell_px, 3), "shares": pos.shares,
                                 "amount": _r(proceeds), "commission": _r(fee), "reason": reason, "return_pct": _r(ret),
                                 "pnl": _r(pnl), "at": "开盘" if leg.sell_at == "open" else "盘中或收盘"})
        return proceeds

    def _settle_gap(self, pos: Position, today: str) -> None:
        s = pos.sample
        rec = self.samples[pos.rec]
        reason = EXIT_REASON["panel_gap"]
        rec.update({"status": "ex_right", "status_label": FUNNEL_LABEL["ex_right"], "sell_date": today, "sell_price": None,
                    "exit_reason": reason, "return_pct": None, "excess_pct": None,
                    "pnl": _r(pos.value + pos.dividends - pos.cost), "dividends": _r(pos.dividends),
                    "holding": False, "hold_days": pos.age})
        self.sells_today.append({"code": s.code, "name": s.name, "strategy": pos.si, "strategy_name": rec["strategy_name"],
                                 "buy_date": s.buy_date, "price": None, "shares": pos.shares, "amount": _r(pos.value),
                                 "reason": reason, "return_pct": None, "pnl": _r(pos.value + pos.dividends - pos.cost),
                                 "at": "开盘"})

    # ── 买入 ──

    def _drop(self, c: Candidate, status: str) -> None:
        rec = self.samples[c.rec]
        rec.update({"status": status, "status_label": FUNNEL_LABEL[status]})
        if status == "no_quota" and rec.get("capacity_limited"):
            rec["status_label"] = "流动性上限不足起买量" if rec.get("prior_amount") else "缺上一交易日成交额"
        self.skipped_today.append({"code": c.sample.code, "name": c.sample.name, "strategy": c.si,
                                   "strategy_name": rec["strategy_name"], "event_date": c.sample.event_date,
                                   "status": status, "reason": rec["status_label"]})

    def _reserved_for_others(self, si: int, held: list[Position], ref: float) -> float:
        total = 0.0
        for i in self.active:
            if i == si or not self.gate_open.get(i, True):
                continue
            quota = float(self.mode["strategies"][i]["reserve"]) / 10 * ref
            if quota > 0:
                total += max(0.0, quota - sum(p.basis for p in held if p.si == i))
        return total

    def lot_amount(self, si: int, cap: float, ref: float) -> float:
        lot = self.mode["strategies"][si]["lot"]
        amount = cap / 10 * ref / self.mode["max_holdings"] if lot == "equal" else float(lot) / 10 * ref
        return min(amount, float(self.mode["max_per_stock"]) / 10 * ref)

    def _buy_round(self, cands: list[Candidate], held: list[Position], ctxs: dict[int, DayCtx], ref: float,
                   plan: dict, carry: list[Candidate], kind: str = "open") -> None:
        """同一轮（开盘 / 盘中 / 收盘）的一批候选，按合并后的顺序逐只处理。held 会被就地加上新买的。"""
        mode = self.mode
        free_at_start = mode["max_holdings"] - len(held)
        for c in cands:
            engine, ctx, s = self.engines[c.si], ctxs[c.si], c.sample
            self.samples[c.rec].update({"decision_day": ctx.date, "slots_before": max(0, mode["max_holdings"] - len(held)),
                                        "cash_before": _r(self.cash)})
            fail, px = engine.fill_check(s, ctx)
            if fail:
                if s.attempts_left > 0 and fail != "no_minute":
                    s.attempts_left -= 1
                    s.last_fail = fail
                    carry.append(c)
                else:
                    self._drop(c, fail)
                continue
            info = engine._fills.get((s.code, ctx.idx))
            when = int(info["time"]) if info else None
            # 分钟开盘成交先于同分钟收盘信号，不把之后发生的风控套用到更早的订单。
            cutoff = 1500 if kind == "close" else (when or 0)
            after = next((a for a in reversed(self._after) if a["at"] < cutoff), None)
            day_cap = float(plan["cap"]) if not after or after["cap"] is None else min(float(plan["cap"]), float(after["cap"]))
            if plan["no_new"] or day_cap <= 0 or (after and after["no_new"]):
                engine._fills.pop((s.code, ctx.idx), None)
                self._drop(c, "no_open")
                continue
            def blocked_by(positions: list[Position]) -> None:
                # 只读当时仍占名额的头寸，交易日结束前的成交不回填。
                self.samples[c.rec]["occupied"] = [
                    {"name": p.sample.name, "code": p.sample.code, "strategy": p.si,
                     "buy_date": p.sample.buy_date} for p in positions[:3]]
            if any(p.sample.code == s.code for p in held):
                blocked_by([p for p in held if p.sample.code == s.code])
                self._drop(c, "already_held")
                continue
            if not self.relax_slots and free_at_start <= 0:
                blocked_by(held)
                self._drop(c, "slot_full")
                continue
            if not self.relax_slots and mode["max_holdings"] - len(held) <= 0:
                blocked_by(held)
                self._drop(c, "crowded")
                continue
            limit = mode["max_per_theme"]
            if limit is not None and c.themes:
                tags = set(c.themes)
                if sum(1 for p in held if tags & set(p.themes)) >= limit:
                    blocked_by([p for p in held if tags.intersection(p.themes)])
                    self._drop(c, "theme_full")
                    continue
            reserved = self._reserved_for_others(c.si, held, ref)
            room = day_cap / 10 * ref - sum(p.basis for p in held) - reserved
            amount = min(self.lot_amount(c.si, day_cap, ref), room, self.cash)
            prior = engine._ctx(1)
            prior_value = (prior.rows.get(s.code) or {}).get("amt") if prior is not None else None
            limited = mode["max_turnover_pct"]
            rec = self.samples[c.rec]
            rec.update({"attempt_day": ctx.date, "budget": _r(max(0.0, amount)),
                        "prior_amount": _r(prior_value) if prior_value and prior_value > 0 else None,
                        "capacity_limited": False})
            if limited is not None:
                available = max(0.0, prior_value or 0.0) * limited / 100
                if available < amount:
                    rec["capacity_limited"] = True
                    amount = available
            rates = self._fees(ctx.date)
            other = 1 + rates["transfer_fee"] + rates["stamp_tax_buy"]
            unit_cost = px * (other + self.cfg.commission)
            lot, least = _lot_size(s.code)
            shares = int(math.floor(amount / unit_cost / lot + 1e-9)) * lot if amount > 0 and unit_cost > 0 else 0
            while shares >= least and px * shares * other + self._commission(px * shares) > amount + 1e-6:
                shares -= lot                                  # 佣金不到 5 元按 5 元收，可能要少买一手
            rec["available_budget"] = _r(max(amount, 0.0))
            if shares < least:
                minimum = px * least * other + self._commission(px * least)
                rec.update({"minimum_cost": _r(minimum), "reserved_other": _r(reserved)})
                if rec["capacity_limited"]:
                    rec["constraint"] = "成交额上限"
                elif self.cash <= room and self.cash <= self.lot_amount(c.si, day_cap, ref):
                    rec["constraint"] = "可用现金"
                elif room < self.lot_amount(c.si, day_cap, ref):
                    rec["constraint"] = "为其他战法预留" if reserved and room + reserved >= minimum else "剩余仓位"
                else:
                    rec["constraint"] = "单只预算"
                engine._fills.pop((s.code, ctx.idx), None)
                self._drop(c, "no_quota")
                continue
            fee = self._commission(px * shares)
            rec.update({"buy_tax": _r(px * shares * (other - 1)), "buy_notional": _r(px * shares)})
            cost = px * shares * other + fee
            engine.fill_apply(s, ctx, px)
            pos = Position(s, c.si, shares, cost, c.rec, list(c.themes or []), 0, cost, cost)
            held.append(pos)
            self.cash -= cost
            at = "开盘" if kind == "open" else "收盘" if kind == "close" else \
                f"盘中 {(s.buy_time or 0) // 100:02d}:{(s.buy_time or 0) % 100:02d}"
            rec = self.samples[c.rec]
            rec.update({"status": "holding", "status_label": FUNNEL_LABEL["holding"], "buy_date": ctx.date,
                        "buy_price": _r(px, 3), "shares": shares, "amount": _r(cost), "buy_commission": _r(fee),
                        "buy_at": at, "buy_time": s.buy_time, "buy_group": s.buy_group,
                        "position_pct": _r(cost / ref * 100) if ref > 0 else None, "holding": True})
            self.buys_today.append({"code": s.code, "name": s.name, "strategy": c.si, "strategy_name": rec["strategy_name"],
                                    "event_date": s.event_date, "price": _r(px, 3), "shares": shares, "amount": _r(cost),
                                    "commission": _r(fee), "position_pct": rec["position_pct"], "at": at,
                                    "buy_time": s.buy_time, "capacity_limited": rec["capacity_limited"],
                                    "budget": rec["budget"], "prior_amount": rec["prior_amount"]})

    # ── 选股、合并、判重 ──

    def _note_missing(self, what: str, day: str) -> None:
        if self._missing_on.get(what) != day:
            self.missing_days[what] += 1
            self._missing_on[what] = day

    def _market(self, conds: list[Compiled], mode: str, what: str) -> bool:
        """大盘层 / 账户层条件。缺数据按不满足算，并记一天。"""
        results: list[Optional[bool]] = []
        for c in conds:
            if c.spec["layer"] == "account":
                results.append(compare(self.account.get(c.ind), c.op, c.value))
            else:
                results.append(self.lead._eval(c, None))
        hit = any(r is True for r in results) if mode == "any" else all(r is True for r in results)
        self._unknown_market = not hit and any(r is None for r in results) and (mode == "any" or False not in results)
        if self._unknown_market and self.as_of is not None:
            self._note_missing(what, self.as_of)
        return hit

    def _ranking(self, i: int, ctx: DayCtx, code: str) -> dict:
        engine = self.engines[i]
        metric, value, tier = engine.rank_reading(code)
        basis: dict[str, Any] = {"rank_by": metric, "rank_value": _r(value, 4) if isinstance(value, (int, float)) else None}
        if tier:
            basis["rank_tier"] = tier
        if engine.theme or engine.stock:
            evidence = engine.leader_evidence(ctx, code)
            if evidence:
                basis["leader_history"] = evidence
        return basis

    def _select(self, ctxs: dict[int, DayCtx], ctx: DayCtx) -> None:
        mode = self.mode
        lists: list[list[Candidate]] = []
        self.screening = []
        for i in self.active:
            engine, spec = self.engines[i], mode["strategies"][i]
            blocked, unknown = engine.timing_blocked_days, engine.timing_missing_days
            missing, repeated = engine.funnel["missing"], engine.funnel["consecutive"]
            engine._select(ctxs[i], record=True)
            fresh, engine.pending, engine.samples = engine.pending, [], []
            gate = spec["gate"]
            is_open = True if gate["mode"] == "always" else self._market(self.gates[i], gate["mode"], "gate")
            self.gate_open[i] = is_open
            # 同一次筛选的增量；不另跑选股，且不把未能判断的股票计作落选。
            reason = ""
            if blocked != engine.timing_blocked_days or unknown != engine.timing_missing_days:
                checks = []
                for cond in engine.timing:
                    v = engine.value(cond, None)
                    if compare(v, cond.op, cond.value) is True:
                        continue
                    actual = "缺数据" if v is None else str(v) + str(cond.spec.get("unit") or "")
                    checks.append(f"{cond.text}（实际 {actual}）")
                reason = ("择时未通过" if blocked != engine.timing_blocked_days else "择时数据不足") + " · " + "，".join(checks)
            elif not is_open:
                reason = "启用条件缺数据" if self._unknown_market else "未满足模式的战法启用条件"
            elif not fresh:
                if engine.funnel["consecutive"] > repeated:
                    reason = "剔除连续入选后没有新候选"
                elif engine.funnel["missing"] > missing:
                    reason = "部分筛选或排序数据缺失，其余股票未入选"
                else:
                    reason = "没有股票满足选股条件"
            self.screening.append({"index": i, "name": _strategy_label(spec), "shortlist": len(fresh),
                                   "missing": engine.funnel["missing"] - missing, "reason": reason})
            cap = len(fresh) if spec["pick_cap"] == "auto" else int(spec["pick_cap"])
            # 不把未入围的票送入撮合、样本分母或次日计划。只保存紧邻门槛的备选。
            if self.keep_rank_cut and len(self.rank_cut) < MAX_CUT_ROWS:
                top = engine.t["rank"]["top"]
                for code, (rank, _) in engine.rank_by_code.items():
                    if rank <= top:
                        continue
                    if rank > top + 3 or len(self.rank_cut) >= MAX_CUT_ROWS:
                        break
                    self.rank_cut.append({
                        "event_date": ctx.date, "code": code, "name": ctxs[i].rows[code]["name"], "strategy": i,
                        "strategy_name": _strategy_label(spec), "strategy_id": spec["id"], "strategy_version": spec["version"],
                        "status": "rank_cut", "status_label": "排名未入围", "rank_in_strategy": rank,
                        "rank_top": top, **self._ranking(i, ctxs[i], code)})
            mine: list[Candidate] = []
            for n, s in enumerate(fresh):
                row = ctxs[i].rows[s.code]
                if ctxs[i].modern:
                    themes: Optional[list[str]] = [s.theme] if s.theme else []
                else:
                    themes = list(row["tags"]) if ctx.pool_available and row["tags"] else None
                ranking = self._ranking(i, ctxs[i], s.code)
                rank_value = ranking["rank_value"]
                self.samples.append({
                    "event_date": s.event_date, "code": s.code, "name": s.name, "strategy": i,
                    "strategy_name": _strategy_label(spec), "strategy_id": spec["id"], "strategy_version": spec["version"],
                    "status": "pending", "status_label": "等待买入", "rank_in_strategy": n + 1,
                    **ranking,
                    "themes": themes, "buy_date": None, "buy_price": None, "shares": None, "amount": None,
                    "position_pct": None, "sell_date": None, "sell_price": None, "exit_reason": None,
                    "return_pct": None, "excess_pct": None, "pnl": None, "holding": False,
                    "_facts": candidate_facts(engine, s.code), "_checks": candidate_checks(engine, s.code),
                })
                cand = Candidate(s, i, len(self.samples) - 1, themes, rank_value if isinstance(rank_value, (int, float)) else None)
                if not is_open:
                    self._mark(cand, "gate_off")
                elif n >= cap:
                    self._mark(cand, "strategy_cap")
                else:
                    mine.append(cand)
            lists.append(mine)
        merged: list[Candidate] = []
        if mode["take_order"] == "round_robin":
            for depth in range(max((len(x) for x in lists), default=0)):
                merged += [x[depth] for x in lists if depth < len(x)]
        else:
            for x in lists:
                merged += x
        seen = {c.sample.code for c in self.pending}
        taken = 0
        for cand in merged:
            code = cand.sample.code
            if code in seen:
                self._mark(cand, "duplicate")
            elif taken >= mode["pick_cap"]:
                self._mark(cand, "mode_cap")
            else:
                seen.add(code)
                taken += 1
                self.pending.append(cand)

        for item in self.screening:
            item["taken"] = sum(1 for c in self.pending if c.si == item["index"] and c.sample.event_date == ctx.date)
            if not item["reason"] and not item["taken"]:
                item["reason"] = "与其他候选重复或超出模式候选上限"

    def _mark(self, c: Candidate, status: str) -> None:
        self.samples[c.rec].update({"status": status, "status_label": FUNNEL_LABEL[status]})

    # ── 收盘后：次日仓位档位与风控 ──

    def _decide_next(self, today: str, ctxs: dict[int, DayCtx]) -> None:
        mode = self.mode
        cap, tier = float(mode["default_tier"]), None
        for i, conds in enumerate(self.tiers):
            if self._market(conds, "all", "tier"):
                cap, tier = float(mode["tiers"][i]["weight"]), i
                break
        reasons: list[str] = []
        fired: list[dict] = []
        for i, conds in enumerate(self.risk):
            rule = mode["risk"][i]
            if rule["when"] == "intraday":
                continue
            shared = [c for c in conds if c.spec["layer"] != "holding"]
            if shared and not self._market(shared, "all", "risk"):
                if self._unknown_market:
                    self.no_new_left = max(self.no_new_left, 1)
                    reason = f"风控 {i + 1} 数据不足，未验证，下一个交易日不开新仓"
                    reasons.append(reason)
                    fired.append({"when": "close", "rule": i, "action": "unverified", "text": reason, "sell": []})
                    self.risk_log.append({**fired[-1], "date": today})
                continue
            text = f"风控 {i + 1} 触发（{'；'.join(c.text for c in conds)}）：{_risk_action_text(rule)}"
            sold: list[str] = []
            if rule["action"] == "sell_matched":
                mine = [c for c in conds if c.spec["layer"] == "holding"]
                for pos in self.positions:
                    ectx = ctxs[pos.si]
                    row = ectx.rows.get(pos.sample.code)
                    if row is None or row["halt"] or pos.leg.pending:
                        continue
                    hold = self.engines[pos.si].hold_values(pos.sample, pos.leg, ectx, row)
                    if all(compare(hold.get(c.ind), c.op, c.value) is True for c in mine):
                        pos.leg.pending = "risk_sell"
                        sold.append(pos.sample.code)
                if not sold:
                    continue
            elif rule["action"] == "no_new":
                self.no_new_left = max(self.no_new_left, int(rule.get("value") or 1))
            elif rule["action"] == "clear_all":
                self.no_new_left = max(self.no_new_left, 1)
                for pos in self.positions:
                    pos.leg.pending = "risk_clear"
                    sold.append(pos.sample.code)
            else:
                target = float(rule["value"])
                cap = min(cap, target)
                value = sum(p.value for p in self.positions if p.leg.pending not in ("risk_clear", "risk_reduce"))
                order = sorted(self.positions, key=lambda p: ((p.value / p.cost - 1) if p.cost else 0.0, p.sample.code))
                for pos in order:
                    if self.equity <= 0 or value / self.equity * 10 <= target + 1e-9:
                        break
                    if pos.leg.pending in ("risk_clear", "risk_reduce"):
                        continue
                    pos.leg.pending = "risk_reduce"
                    value -= pos.value
                    sold.append(pos.sample.code)
            fired.append({"rule": i, "action": rule["action"], "value": rule.get("value"), "text": text, "sell": sold})
            reasons.append(text)
            self.risk_log.append({"date": today, "rule": i, "action": rule["action"], "sell": sold})
        market = ctxs[self.active[0]].market
        result = gating.evaluate(market, mode["open_gate"])
        self.gate_last = result
        enforced = False
        unknown = bool(result.get("unknown")) or result["risk"] is None
        if mode["open_gate"] is not None and mode["open_gate"]["enforce"] and (unknown or result["blocked"] or result["risk"] == "high"):
            enforced = True
            self.no_new_left = max(self.no_new_left, 1)
            if unknown and not result["blocked"]:
                self._note_missing("risk", today)
                reasons.append("开仓判定缺必要数据，未验证，下一个交易日不开新仓")
            else:
                reasons.append("开仓判定是高风险（" + (result["blocked_text"] or f"开仓打分 {result['score']['value']:.1f}") +
                               "）：下一个交易日不开新仓")
            fired.append({"when": "close", "rule": -1, "action": "unverified" if unknown else "no_new",
                          "text": reasons[-1], "sell": []})
            self.risk_log.append({**fired[-1], "date": today})
        no_new = self.no_new_left > 0
        if no_new:
            self.no_new_left -= 1
        self.next = {"cap": cap, "tier": tier, "no_new": no_new, "reasons": reasons, "risk": fired,
                     "open_gate": {"risk": result["risk"], "score": _r(result["score"]["value"], 1),
                                   "blocked": result["blocked"], "enforced": enforced, "unknown": unknown}}

    # ── 账本与次日计划 ──

    def book(self) -> dict:
        """as_of 那天收盘后的账本，和下一个交易日的计划。全部字段在 sim 对象下。"""
        mode = self.mode
        market_value = sum(p.value for p in self.positions)
        last = self.curve[-1] if self.curve else None
        holdings = []
        plan_holdings = []
        for pos in self.positions:
            s, spec, engine = pos.sample, mode["strategies"][pos.si], self.engines[pos.si]
            f = s.factor or 1.0
            float_pnl = pos.value + pos.dividends - pos.cost
            row_hold = self._hold_now(pos)
            base = {"code": s.code, "name": s.name, "strategy": pos.si, "strategy_name": _strategy_label(spec),
                    "strategy_id": spec["id"], "strategy_version": spec["version"]}
            holdings.append({
                **base, "event_date": s.event_date, "buy_date": s.buy_date, "buy_price": _r(s.buy_px, 3),
                "buy_time": s.buy_time, "dividends": _r(pos.dividends), **row_hold,
                "shares": pos.shares, "cost": _r(pos.cost), "last_price": _r((s.last_close or 0.0) / f, 3),
                "last_price_date": s.last_date, "market_value": _r(pos.value), "float_pnl": _r(float_pnl),
                "hold_float_pct": _r(float_pnl / pos.cost * 100) if pos.cost else None, "hold_days": pos.age,
                "weight_pct": _r(pos.value / self.equity * 100) if self.equity > 0 else None, "themes": pos.themes,
            })
            plan_holdings.append({**base, **self._sell_plan(pos, engine)})
        cap = float(self.next["cap"])
        can_open = not self.next["no_new"] and cap > 0
        if self.next["no_new"]:
            why = "；".join(self.next["reasons"]) or "风控规则此前触发的「不开新仓」还没到期"
        elif cap <= 0:
            why = "仓位档位是 0 成" + ("（默认档）" if self.next["tier"] is None else f"（第 {self.next['tier'] + 1} 档）")
        else:
            why = f"仓位上限 {_tenths(cap)}" + ("（默认档）" if self.next["tier"] is None else f"（第 {self.next['tier'] + 1} 档条件满足）")
        selling = sum(1 for p in self.positions if p.leg.pending)
        candidates = []
        for n, c in enumerate(self.pending):
            spec, engine = mode["strategies"][c.si], self.engines[c.si]
            rank = engine.t["rank"]
            rec = self.samples[c.rec]
            rank_spec = catalog()[rec.get("rank_by", rank["by"])]
            label = rank_spec["label"].replace("N", str(rank.get("param")), 1) if rank.get("param") else rank_spec["label"]
            current = engine._ctx(0)
            turnover = (current.rows.get(c.sample.code) or {}).get("amt") if current is not None else None
            planned = self.lot_amount(c.si, cap, self.equity) if can_open else 0.0
            capacity = None
            if mode["max_turnover_pct"] is not None:
                capacity = max(0.0, turnover or 0.0) * mode["max_turnover_pct"] / 100
                planned = min(planned, capacity)
            candidates.append({
                "order": n + 1, "code": c.sample.code, "name": c.sample.name, "strategy": c.si,
                "strategy_name": _strategy_label(spec), "strategy_id": spec["id"], "strategy_version": spec["version"],
                "event_date": c.sample.event_date, "rank_in_strategy": rec["rank_in_strategy"],
                "rank_by": rec.get("rank_by", rank["by"]), "rank_by_label": label, "rank_dir": rank["dir"], "rank_value": rec["rank_value"],
                "rank_text": (f"{rec['rank_tier']} · {label}降序 · 第 {rec['rank_in_strategy']} 名"
                              if rec.get("rank_tier") else f"{ast.rank_label(rank)}排在该战法当天第 {rec['rank_in_strategy']} 名"),
                **({"leader_history": rec["leader_history"]} if rec.get("leader_history") else {}),
                "facts": rec.get("_facts") or [], "checks": rec.get("_checks") or [],
                "buy_at": {"open": "开盘", "close": "收盘"}.get(engine.t["fill"]["at"], "盘中买点"),
                "planned_amount": _r(planned), "capacity": _r(capacity),
                "themes": c.themes, "deferred": c.sample.event_date != self.as_of,
                "note": "上一个交易日停牌或涨停没买进，按战法的顺延规则再试" if c.sample.event_date != self.as_of else None,
            })
        return {
            "statement": STATEMENT,
            "as_of": self.as_of, "start": self.start, "days": self.days,
            "initial_capital": _r(self.initial), "equity": _r(self.equity), "cash": _r(self.cash),
            "market_value": _r(market_value),
            "position_pct": _r(market_value / self.equity * 100) if self.equity > 0 else None,
            "day_pnl": last["day_pnl"] if last else None, "day_pnl_pct": last["day_return_pct"] if last else None,
            "total_pnl": _r(self.equity - self.initial), "total_pnl_pct": _r((self.equity / self.initial - 1) * 100),
            "peak_equity": _r(self.peak),
            "drawdown_pct": _r((self.peak - self.equity) / self.peak * 100) if self.peak > 0 else None,
            "account": {k: _r(v, 3) for k, v in self.account.items()},
            "holdings": holdings, "buys_today": self.buys_today, "sells_today": self.sells_today,
            "skipped_today": self.skipped_today, "dividends_today": self.dividends_today,
            "dividends_total": _r(sum(d["cash"] for d in self.dividend_log)),
            "open_gate": self.gate_last,
            "plan": {
                "for": "下一个交易日", "based_on": self.as_of,
                "open": can_open, "open_reason": why,
                "cap_tenths": cap, "cap_amount": _r(cap / 10 * self.equity), "tier": self.next["tier"],
                "position_tenths_now": _r(market_value / self.equity * 10) if self.equity > 0 else None,
                "free_slots": max(0, mode["max_holdings"] - len(self.positions)),
                "slots_freed_if_planned_sells_fill": selling, "max_holdings": mode["max_holdings"],
                "risk_triggered": self.next["risk"], "open_gate": self.next.get("open_gate"),
                "candidates": candidates, "holdings": plan_holdings, "screening": self.screening,
                "note": "候选按这个顺序在下一个交易日尝试买入；能不能买进、买多少，要到那天按成交假设、名额、仓位上限、"
                        "同题材上限和现金逐只判。金额按今天收盘的总资产算。",
            },
            "rules_text": render_mode_text(mode),
            "note": "这是程序按模式里的规则逐日记的虚拟账户，不是真实成交，也和真实持仓分开。",
        }

    def _hold_now(self, pos: Position) -> dict:
        """持仓层另外三个读数（as_of 收盘后）：持有期最高浮盈、自峰值回撤、未创新高天数。"""
        s, leg = pos.sample, pos.leg
        buy, peak = s.buy_px or 0.0, leg.peak
        close = s.last_close if s.last_close is not None else buy
        idx = s.buy_idx + pos.age
        return {"hold_peak_pct": _r((peak / buy - 1) * 100) if buy > 0 else None,
                "hold_drawdown_pct": _r((peak - close) / peak * 100) if peak > 0 else None,
                "hold_no_high_days": max(0, idx - max(leg.peak_idx, s.buy_idx))}

    def _sell_plan(self, pos: Position, engine: Engine) -> dict:
        s, leg = pos.sample, pos.leg
        f = s.factor or 1.0
        buy = s.buy_px or 0.0
        conds: list[dict] = []
        if leg.pending:
            conds.append({"type": "pending", "price": None,
                          "text": f"下一个交易日开盘卖出：{EXIT_REASON.get(leg.pending, leg.pending)}（跌停卖不出就顺延）"})
        for kind, item in engine.exits.items():
            if kind == "stop_loss":
                level = _tick_down(buy * (1 - item["pct"] / 100) / f)
                conds.append({"type": kind, "price": level, "text": f"止损：最低价跌到 {level:.2f} 元（买入价下方 {item['pct']:g}%）"})
            elif kind == "take_profit":
                level = _tick_up(buy * (1 + item["pct"] / 100) / f)
                conds.append({"type": kind, "price": level, "text": f"止盈：最高价涨到 {level:.2f} 元（买入价上方 {item['pct']:g}%）"})
            elif kind == "trailing":
                level = _tick_down(leg.peak * (1 - item["pct"] / 100) / f)
                conds.append({"type": kind, "price": level,
                              "text": f"移动止损：从买入后最高价回落 {item['pct']:g}%（按到今天为止的最高价，触发价 {level:.2f} 元）"})
            elif kind == "board_break":
                mode_ = item.get("when", "same_day")
                if self.cfg.strict and mode_ == "same_day":
                    mode_ = "observe"
                when = "当天收盘卖" if mode_ == "same_day" else "次日开盘卖" if mode_ == "observe" else \
                    f"之后 {item.get('days', 1)} 个交易日内没有重新涨停" + ("，次日开盘尝试卖" if self.cfg.strict else "就在最后一天收盘卖") + \
                    (f"（已在观察，还剩 {leg.watch} 日）" if leg.watch is not None else "")
                conds.append({"type": kind, "price": None, "text": f"断板卖出：收盘没涨停，{when}"})
            elif kind == "below_vwap":
                conds.append({"type": kind, "price": None,
                              "text": f"跌破分时均价：{item.get('after', 935) // 100:02d}:{item.get('after', 935) % 100:02d} 起某一分钟收盘价低于分时均价"
                                      + (f" {item['pct']:g}%" if item.get("pct") else "") + "，按下一分钟开盘价卖（要有当天的分钟数据）"})
            elif kind == "theme_fade":
                conds.append({"type": kind, "price": None,
                              "text": f"题材退潮：入选时的主题材「{s.theme or '无'}」退出龙头池，或天梯一天降 {item.get('drop', 2)} 级以上"})
            elif kind == "custom":
                conds.append({"type": kind, "price": None,
                              "text": "自定义条件（" + ("全部满足" if item.get("mode", "all") == "all" else "任一满足") + "）：" +
                                      "；".join(condition_text(c) for c in item["items"])})
            else:
                conds.append({"type": kind, "price": None, "text": "炸板卖出：触及涨停没封住，次日开盘尝试卖出" if self.cfg.strict else "炸板卖出：触及涨停没封住，当天收盘卖"})
        if self.cfg.strict:
            for condition in conds:
                if condition["type"] in ("theme_fade", "custom"):
                    condition["text"] += "（收盘确认，次日开盘尝试卖出）"
        left = leg.hold - pos.age
        expire = "开盘价" if engine.t["expire_at"] == "open" else "收盘价"
        latest: Optional[str] = None
        estimated = True
        base_day = self.as_of or s.buy_date
        if base_day:
            if self.calendar is not None:
                got, official = self.calendar(base_day, max(1, left))
                latest, estimated = (got[-1] if got else None), not official
            if latest is None:
                latest, estimated = _next_weekdays(base_day, max(1, left)), True
        how = "按工作日推算，遇节假日顺延" if estimated else "按交易所公布的休市安排"
        if left >= 1:
            text = f"最晚再持有 {left} 个交易日，到期按{expire}卖出（{'约 ' if estimated else ''}{latest}，{how}）"
        else:
            text = f"已到最长持有期，下一个交易日按{expire}卖出（{'约 ' if estimated else ''}{latest}）"
        return {"buy_date": s.buy_date, "hold_days": pos.age, "max_hold_days": leg.hold, "days_left": max(0, left),
                "latest_sell_date": latest, "latest_sell_date_estimated": estimated, "latest_sell_text": text,
                "sell_conditions": conds,
                "note": "任一条件触发即卖；跌停卖不出、停牌的日子顺延" if engine.t["defer_on_limit_down"] else "任一条件触发即卖"}

    # ── 状态（接着算用） ──

    def to_state(self) -> dict:
        return {
            "schema": STATE_SCHEMA, "start": self.start, "as_of": self.as_of, "days": self.days,
            "initial": self.initial, "cash": self.cash, "equity": self.equity, "peak": self.peak,
            "positions": [{"sample": asdict(p.sample), "si": p.si, "shares": p.shares, "cost": p.cost, "rec": p.rec,
                           "themes": p.themes, "age": p.age, "value": p.value, "basis": p.basis, "resid": p.resid,
                           "dividends": p.dividends, "peak_age": max(0, p.leg.peak_idx - p.sample.buy_idx)}
                          for p in self.positions],
            "pending": [{"sample": asdict(c.sample), "si": c.si, "rec": c.rec, "themes": c.themes,
                         "rank_value": c.rank_value} for c in self.pending],
            "samples": [_lean_sample(r) for r in self.samples], "curve": self.curve, "risk_log": self.risk_log, "next": self.next,
            "dividend_log": self.dividend_log, "dividends_today": self.dividends_today, "gate_last": self.gate_last, "screening": self.screening,
            "no_new_left": self.no_new_left, "gate_open": {str(k): v for k, v in self.gate_open.items()},
            "theme_known_days": self.theme_known_days, "missing_days": self.missing_days, "account": self.account,
            "buys_today": self.buys_today, "sells_today": self.sells_today, "skipped_today": self.skipped_today,
            "engines": {str(i): {"funnel": e.funnel, "passed_before_rank": e.passed_before_rank,
                                 "event_days": len(e.event_days), "timing_blocked_days": e.timing_blocked_days,
                                 "timing_missing_days": e.timing_missing_days} for i, e in self.engines.items()},
        }

    def load_state(self, state: dict) -> None:
        def sample_of(data: dict) -> Sample:
            fields = dict(data)
            legs = {int(k): Leg(**v) for k, v in (fields.pop("legs") or {}).items()}
            return Sample(**fields, legs=legs)

        self.screening = state.get("screening", [])
        self.start, self.as_of, self.days = state["start"], state["as_of"], int(state["days"])
        self.initial, self.cash = float(state["initial"]), float(state["cash"])
        self.equity, self.peak = float(state["equity"]), float(state["peak"])
        self.positions = [Position(sample_of(p["sample"]), int(p["si"]), int(p["shares"]), float(p["cost"]), int(p["rec"]),
                                   list(p["themes"]), int(p["age"]), float(p["value"]), float(p["basis"]),
                                   float(p.get("resid", 1.0)), float(p.get("dividends", 0.0)))
                          for p in state["positions"]]
        for pos, saved_pos in zip(self.positions, state["positions"]):
            pos.leg.peak_idx = pos.sample.buy_idx + int(saved_pos["peak_age"])
        self.dividend_log = list(state.get("dividend_log") or [])
        self.dividends_today = list(state.get("dividends_today") or [])
        self.gate_last = state.get("gate_last")
        self.pending = [Candidate(sample_of(c["sample"]), int(c["si"]), int(c["rec"]), c["themes"], c["rank_value"])
                        for c in state["pending"]]
        # 同一检查点可以安全重试。推进会改样本状态并追加流水，不回写调用方持有的旧状态。
        self.samples = [dict(row) for row in state["samples"]]
        self.curve, self.risk_log = list(state["curve"]), list(state["risk_log"])
        self.next, self.no_new_left = state["next"], int(state["no_new_left"])
        self.gate_open = {int(k): bool(v) for k, v in state["gate_open"].items()}
        self.theme_known_days, self.missing_days = int(state["theme_known_days"]), dict(state["missing_days"])
        self.account = dict(state["account"])
        self.buys_today, self.sells_today = state["buys_today"], state["sells_today"]
        self.skipped_today = state["skipped_today"]
        for key, saved in state["engines"].items():
            engine = self.engines[int(key)]
            engine.funnel = dict(saved["funnel"])
            engine.passed_before_rank = int(saved["passed_before_rank"])
            engine.event_days = [""] * int(saved["event_days"])
            engine.timing_blocked_days = int(saved["timing_blocked_days"])
            engine.timing_missing_days = int(saved["timing_missing_days"])


# ── 报告 ──

def _drawdown(curve: list[dict], initial: float) -> dict:
    peak, peak_date = initial, curve[0]["date"] if curve else None
    worst: dict[str, Any] = {"pct": 0.0, "amount": 0.0, "peak_date": None, "trough_date": None, "recovered_date": None, "peak_equity": None,
             "trough_equity": None}
    for point in curve:
        equity = point["equity"]
        if equity >= peak:
            peak, peak_date = equity, point["date"]
        elif peak > 0 and (peak - equity) / peak * 100 > worst["pct"]:
            worst = {"pct": (peak - equity) / peak * 100, "amount": peak - equity, "peak_date": peak_date,
                     "trough_date": point["date"], "recovered_date": None, "peak_equity": peak, "trough_equity": equity}
    if worst["trough_date"] is not None:
        for point in curve:
            if point["date"] > worst["trough_date"] and point["equity"] >= worst["peak_equity"]:
                worst["recovered_date"] = point["date"]
                break
    out: dict[str, Any] = {**worst, "pct": _r(worst["pct"]), "amount": _r(worst["amount"]),
                           "peak_equity": _r(worst["peak_equity"]), "trough_equity": _r(worst["trough_equity"])}
    out["note"] = ("区间内资金没有回撤过" if worst["trough_date"] is None else
                   "到区间结束还没有回到回撤前的高点" if worst["recovered_date"] is None else None)
    return out


def _trade(rec: dict, order: int) -> dict:
    return {"ret": rec["_ret"], "excess": rec["_excess"], "event_date": rec["event_date"], "sell_date": rec["sell_date"], "order": (rec["buy_date"], order)}


MAX_CUT_ROWS = 3000

# 次日计划里每只候选的大白话读数：都取信号日（入选那天）收盘后的值，入选时算好存进样本记录（`_facts` / `_checks`，
# 下划线开头的键不进报告），顺延的票也是它当初入选那天的读数。买进或落选后就从账本状态里去掉，状态不跟着样本数涨。
_FACT_CONDS: dict[str, Compiled] = {}
FACT_HISTORY = 22


def _fact_cond(ind: str, param: Optional[int] = None) -> Compiled:
    key = f"{ind}:{param}"
    if key not in _FACT_CONDS:
        cond: dict[str, Any] = {"ind": ind, "op": ">=", "value": 0}
        if param is not None:
            cond["param"] = param
        _FACT_CONDS[key] = Compiled(cond, "")
    return _FACT_CONDS[key]


def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _signed(v: float) -> str:
    return f"{v:+.2f}%"


def candidate_facts(engine: Engine, code: str) -> list[dict]:
    """固定几项读数（连板、当天涨幅、成交额、换手、流通市值、近 20 日涨幅），取不到的项不写。"""
    out: list[dict] = []
    zt, lb = engine.value(_fact_cond("zt"), code), engine.value(_fact_cond("lb"), code)
    if zt is False:
        out.append({"label": "连板", "text": "没涨停"})
    elif zt is True and isinstance(lb, int) and lb >= 1:
        out.append({"label": "连板", "text": "首板" if lb == 1 else f"{lb} 连板"})
    for label, ind, param, fmt in (("当天涨幅", "pct", None, _signed), ("成交额", "amount", None, lambda v: f"{v:.2f} 亿"),
                                   ("换手", "turnover", None, lambda v: f"{v:.2f}%"), ("流通市值", "float_cap", None, lambda v: f"{v:.1f} 亿"),
                                   ("近 20 个交易日涨幅", "ret_n", 20, _signed)):
        v = _num(engine.value(_fact_cond(ind, param), code))
        if v is not None:
            out.append({"label": label, "text": fmt(v)})
    return out


def _reading(value: Any, spec: dict) -> str:
    if value is None:
        return "缺数据"
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, list):
        return "、".join(str(x) for x in value) or "无"
    unit = spec.get("unit") or ""
    if unit == "HHMM" and isinstance(value, (int, float)):
        v = int(value)
        return f"{v // 100:02d}:{v % 100:02d}"
    if isinstance(value, float):
        value = round(value, 2)
        if value == int(value):
            value = int(value)
    unit = f" {unit}" if unit and unit not in ("%", "HHMM") else ("%" if unit == "%" else "")
    return f"{value}{unit}"


def candidate_checks(engine: Engine, code: str) -> list[dict]:
    """这条战法的个股条件逐条：规矩页同一套白话，和这只票信号日的读数。"""
    return [{"text": c.text, "reading": _reading(engine.value(c, code), c.spec)} for c in engine.stock]


def _lean_sample(rec: dict) -> dict:
    if rec.get("status") == "pending" or ("_facts" not in rec and "_checks" not in rec):
        return rec
    return {k: v for k, v in rec.items() if k not in ("_facts", "_checks")}


TRADE_COLUMNS = ["买入日", "代码", "名称", "买价", "卖出日", "卖价", "盈亏%", "因为什么买", "因为什么卖"]


def _buy_reason(rec: dict, mode: dict) -> str:
    spec = mode["strategies"][rec["strategy"]]
    rank = spec["tactic"]["rank"]
    n = rec.get("rank_in_strategy")
    if rec.get("rank_tier"):
        why = f"{rec['rank_tier']}，排第 {n} 名"
    else:
        why = f"{ast.rank_label(rank)}排在该战法当天第 {n} 名"
    return f"{rec['strategy_name']}：{why}"


def trade_rows(samples: list[dict], mode: dict) -> list[list[Any]]:
    """逐笔成交表（战绩页和打法目录的内置模式共用）：每笔一行，列见 TRADE_COLUMNS。
    还没卖的卖出日、卖价、盈亏% 是 null；面板缺口了结的有卖出日、没有卖价和盈亏%。按买入日、代码排。"""
    rows = []
    for rec in samples:
        if not rec.get("buy_date") or rec.get("status") not in ("counted", "holding", "ex_right"):
            continue
        holding = rec["status"] == "holding"
        rows.append([rec["buy_date"], rec["code"], rec["name"], rec.get("buy_price"),
                     None if holding else rec.get("sell_date"), None if holding else rec.get("sell_price"),
                     None if holding else rec.get("return_pct"), _buy_reason(rec, mode),
                     None if holding else rec.get("exit_reason")])
    rows.sort(key=lambda r: (r[0], r[1]))
    return rows


def _attribution(samples: list[dict]) -> dict:
    wins = [r for r in samples if r["status"] == "counted" and (r.get("pnl") or 0) > 0]
    wins.sort(key=lambda r: -r["pnl"])
    return {"closed_wins": len(wins), "gross_profit": _r(sum(r["pnl"] for r in wins)),
            "top_wins": [{k: r[k] for k in ("code", "name", "sell_date", "pnl", "strategy", "strategy_name")}
                         for r in wins[:5]]}


def build_report(sim: Simulator, oos_ratio: float, event_days: list[str]) -> dict:
    mode = sim.mode
    total_days = len(event_days)
    funnel: dict[str, int] = {k: 0 for k in FUNNEL_ORDER}
    selected = passed = 0
    for engine in sim.engines.values():
        selected += engine.funnel["selected"]
        passed += engine.passed_before_rank
        for key in ("missing", "consecutive", "rank_cut"):
            funnel[key] += engine.funnel[key]
    samples: list[dict] = []
    trades: list[dict] = []
    by_strategy: dict[int, dict[str, Any]] = {
        i: {"trades": [], "taken": 0, "duplicate": 0, "bought": 0, "holding": 0, "pnl": 0.0} for i in sim.active}
    held = {p.rec: p for p in sim.positions}
    float_pnl = 0.0
    for n, rec in enumerate(sim.samples):
        view = {k: v for k, v in rec.items() if not k.startswith("_")}
        status = rec["status"]
        if status == "pending":
            status = "no_buy_data"
            view.update({"status": status, "status_label": FUNNEL_LABEL[status]})
        funnel[status] += 1
        bucket = by_strategy[rec["strategy"]]
        bucket["taken"] += 1
        if status == "duplicate":
            bucket["duplicate"] += 1
        if status in ("counted", "holding", "ex_right"):
            bucket["bought"] += 1
            bucket["pnl"] += rec["pnl"] or 0.0
        if status == "counted":
            trade = _trade(rec, n)
            trades.append(trade)
            bucket["trades"].append(trade)
        if status == "holding":
            pos = held[n]
            bucket["holding"] += 1
            gain = pos.value + pos.dividends - pos.cost
            bucket["pnl"] += gain
            float_pnl += gain
            view.update({"float_pnl": _r(gain), "hold_days": pos.age, "dividends": _r(pos.dividends),
                         "float_return_pct": _r(gain / pos.cost * 100) if pos.cost else None,
                         "float_as_of": pos.sample.last_date})
        samples.append(view)
    total = sum(funnel.values())
    stats = report.stats(trades, total_days)
    stats["holding"] = len(sim.positions)
    stats["holding_float_pnl"] = _r(float_pnl)
    cost_held = sum(p.cost for p in sim.positions)
    stats["holding_float_pct"] = _r(float_pnl / cost_held * 100) if cost_held else None

    curve = sim.curve
    final = curve[-1]["equity"] if curve else sim.initial
    tail = sim.tail_curve
    last_equity = sim.equity if (curve or tail) else sim.initial
    flat = sum(1 for p in curve if p["holdings"] == 0)
    closed_pnl = sum(r["pnl"] or 0.0 for r in sim.samples if r["status"] in ("counted", "ex_right"))
    monthly_equity = []
    prev = sim.initial
    months: dict[str, dict] = {}
    for point in curve:
        months[point["date"][:7]] = point
    for month, point in sorted(months.items()):
        monthly_equity.append({"month": month, "end_equity": point["equity"], "pnl": _r(point["equity"] - prev),
                               "return_pct": _r((point["equity"] / prev - 1) * 100) if prev > 0 else None})
        prev = point["equity"]
    monthly: dict[str, list[float]] = {}
    for trade in trades:
        monthly.setdefault(trade["event_date"][:7], []).append(trade["ret"])

    split: Optional[dict] = None
    if oos_ratio > 0:
        cut = int(round(total_days * (1 - oos_ratio)))
        if 0 < cut < total_days:
            split_date = event_days[cut]
            before = [p for p in curve if p["date"] < split_date]
            mid = before[-1]["equity"] if before else sim.initial
            settled = [x for x in trades if x["event_date"] < split_date and x["sell_date"] < split_date]
            withheld = [r for r in sim.samples if r["event_date"] < split_date and
                        (r.get("sell_date") is None or r["sell_date"] >= split_date)
                        and (r.get("buy_date") or r["status"] == "pending")]
            split = {
                "ratio": oos_ratio, "split_date": split_date,
                "cross_boundary": len(withheld),
                "in_sample": {"start": event_days[0], "end": event_days[cut - 1], "trading_days": cut,
                              "stats": report.stats(settled, cut),
                              "equity_return_pct": _r((mid / sim.initial - 1) * 100)},
                "out_of_sample": {"start": split_date, "end": event_days[-1], "trading_days": total_days - cut,
                                  "stats": report.stats([x for x in trades if x["event_date"] >= split_date and x["sell_date"] <= event_days[-1]], total_days - cut),
                                  "equity_return_pct": _r((final / mid - 1) * 100) if mid > 0 else None},
                "note": f"样本内剔除 {len(withheld)} 笔切分时尚未结清的信号。时间分段只统计信号与退出都在同一段的完整交易；资金收益按切分日前后的总资产算，是同一个账户接着记的"
                        "（样本外那一段开始时可能带着样本内买的持仓）。两段用同一套固定规则，不是自动选优。",
            }
        else:
            split = {"ratio": oos_ratio, "split_date": None, "in_sample": None, "out_of_sample": None,
                     "note": "交易日太少，切不出两段"}

    strategies = []
    for i in sim.active:
        spec, engine, bucket = mode["strategies"][i], sim.engines[i], by_strategy[i]
        st = report.stats(bucket["trades"], total_days)
        strategies.append({
            "index": i, "name": spec["tactic"]["name"], "label": _strategy_label(spec), "id": spec["id"],
            "version": spec["version"], "n": st["n"], "win_rate": st["win_rate"],
            "profit_loss_ratio": st["profit_loss_ratio"], "avg_return": st["avg_return"], "stats": st,
            "selected": engine.funnel["selected"], "top_ranked": bucket["taken"], "bought": bucket["bought"],
            "holding": bucket["holding"], "duplicates_removed": bucket["duplicate"], "pnl": _r(bucket["pnl"]),
            "timing_blocked_days": engine.timing_blocked_days,
            "rejected_conditions": report.rejected_conditions(engine.conditions(), event_days),
        })
    theme_note = None
    if mode["max_per_theme"] is not None:
        theme_note = (f"同题材上限只在有题材数据的日子生效：区间 {total_days} 个交易日里有 {sim.theme_known_days} 个有，"
                      f"其余 {total_days - sim.theme_known_days} 个交易日入选的股票没有题材，这一条不生效")
    # 冲击测算固定成交与持仓路径，仅统计回测区间内当时可见的成本与买入容量。
    end = curve[-1]["date"] if curve else ""
    buys = [s for s in sim.samples if s.get("buy_date") and s["buy_date"] <= end]
    sells = [s for s in sim.samples if s.get("sell_date") and s["sell_date"] <= end and s.get("sell_notional") is not None]
    gross = sum(s["buy_notional"] for s in buys) + sum(s["sell_notional"] for s in sells)
    fees = sum(s["buy_commission"] + s["buy_tax"] for s in buys) + sum(s["sell_commission"] + s["sell_tax"] for s in sells)
    rates = [s["buy_notional"] / s["prior_amount"] * 100 for s in buys if s.get("prior_amount")]
    adverse = []
    for bp in (5, 10, 20):
        impact = gross * bp / 10000
        adverse.append({"bps": bp, "drag": _r(impact), "return_pct": _r((final - impact - sim.initial) / sim.initial * 100)})
    cap_pct = mode["max_turnover_pct"] or 1.0
    below = duration = 0
    for point in curve:
        below = below + 1 if point["drawdown_pct"] > 0 else 0
        duration = max(duration, below)
    stress = {"gross": _r(gross), "fees": _r(fees), "limit": mode["max_turnover_pct"],
              "avg_invested": _r(sum(p["position_pct"] for p in curve) / len(curve)) if curve else None,
              "underwater": duration, "assumed_limit": cap_pct,
              "limited": sum(1 for r in sim.samples if r.get("capacity_limited") and r["attempt_day"] <= end),
              "measured": len(rates), "filled": len(buys), "max_ratio": _r(max(rates), 4) if rates else None,
              "scale": [{"multiple": k, "over": sum(1 for rate in rates if rate * k > cap_pct)} for k in (1, 2, 5)],
              "slippage": adverse}
    return {
        "stats": stats, "execution_stress": stress, "trade_columns": TRADE_COLUMNS, "trade_rows": trade_rows(samples, mode),
        "capital": {
            "initial": _r(sim.initial), "final": _r(final), "total_return_pct": _r((final / sim.initial - 1) * 100),
            "pnl": _r(final - sim.initial), "realized_pnl": _r(closed_pnl), "float_pnl": _r(float_pnl),
            "pnl_matches": abs((last_equity - sim.initial) - (closed_pnl + float_pnl)) < max(1.0, sim.initial * 1e-6),
            "dividends": _r(sum(d["cash"] for d in sim.dividend_log)), "dividend_log": sim.dividend_log,
            "tracked": {
                "through": tail[-1]["date"] if tail else (curve[-1]["date"] if curve else None), "days": len(tail),
                "final": _r(last_equity), "pnl": _r(last_equity - sim.initial),
                "total_return_pct": _r((last_equity / sim.initial - 1) * 100), "still_holding": len(sim.positions),
                "curve": tail,
                "note": "区间最后一天之后不再选股，只把已经选出的候选和没卖掉的持仓接着记到卖出或面板最后一天。"
                        "realized_pnl、float_pnl 和各笔样本是记到 through 这一天的；final、total_return_pct、最大回撤、资金曲线只算区间内",
            },
            "max_drawdown": _drawdown(curve, sim.initial),
            "flat_days": flat, "flat_days_pct": _r(flat / len(curve) * 100) if curve else None,
            "note": "复利总收益 = 区间最后一天的总资产 ÷ 初始资金 − 1；总资产 = 现金 + 持仓按当日收盘价的市值（停牌按最近收盘价）",
        },
        "position_impact": {
            "slot_full": funnel["slot_full"], "crowded": funnel["crowded"], "no_quota": funnel["no_quota"],
            "no_open": funnel["no_open"], "theme_full": funnel["theme_full"], "already_held": funnel["already_held"],
            "flat_days_pct": _r(flat / len(curve) * 100) if curve else None,
            "risk_triggered": sum(1 for r in sim.risk_log if r["action"] != "unverified"), "theme_limit_days": sim.theme_known_days, "theme_note": theme_note,
            "note": "slot_full = 因名额已满没买的信号数；crowded = 同刻被挤掉的笔数；flat_days_pct = 无持仓日占比",
        },
        "curve": curve,
        "monthly_equity": monthly_equity,
        "monthly": [{"month": m, "n": len(v), "avg_return": _r(sum(v) / len(v)),
                     "win_rate": _r(sum(1 for x in v if x > 0) / len(v) * 100),
                     "low_sample": len(v) < report.MIN_MONTH_SAMPLES} for m, v in sorted(monthly.items())],
        "strategies": strategies,
        "attribution": _attribution(samples),
        "rank_cut_rows": sim.rank_cut,
        "rank_cut_summary": {"total": funnel["rank_cut"], "shown": len(sim.rank_cut), "limit": MAX_CUT_ROWS},
        "distribution": report.distribution(x["ret"] for x in trades),
        "split": split,
        "funnel": {
            "selected": selected, "items": [{"id": k, "label": FUNNEL_LABEL[k], "count": funnel[k]} for k in FUNNEL_ORDER],
            "sum": total, "sum_matches": total == selected, "passed_before_rank": passed,
            "note": "选中 = 各战法条件满足的股票·日 + 因缺数据无法判定的股票·日，逐条战法相加（同一只票被两条战法选中算两次，"
                    "其中一次记在「被判重去掉」）。各项相加等于选中数。",
        },
        "samples": samples,
        "risk_log": sim.risk_log,
        "event_days": total_days,
        "condition_missing_days": {**sim.missing_days,
                                   "note": "仓位档位、启用条件、风控规则里的条件当天缺数据的交易日数。启用条件缺失按不满足算，关键风控未验证则暂停新仓"},
    }


DISCLOSURES = [
    STATEMENT + "。",
    "这是程序按模式里的规则逐日记的虚拟账户，不是真实成交；规则和数字都不经过模型。",
    "T 日收盘后各战法用当日及更早的数据选出候选，T+1 按各自的成交假设买入；买入当天不能卖（T+1）。",
    "仓位上限、每只的金额按前一交易日收盘的总资产算；主板、创业板按 100 股一手，科创板 200 股起、北交所 100 股起，之后 1 股递增；"
    "不够起买量记「额度不足未买」。",
    "同一天的顺序：开盘卖出 → 开盘买入 → 盘中买点（按触发时刻先后）→ 收盘买入；盘中和收盘卖出回笼的资金只有收盘买入的战法当天能用。",
    "有盘中买点组的战法按 1 分钟线撮合：买点在某一分钟满足，按下一分钟的开盘价成交；买入日这只股票没有分钟数据记「缺分钟数据」。",
    "按严格时序处理收盘确认的条件，最早于下一个交易日尝试卖出。无法区分同一根行情内的先后时按模型假设，成交不能保证。",
    "盘中风控按开盘前持仓快照与时点价格估算，不含当日买卖。必要报价缺失时暂停后续新仓，卖出须有可执行价格；触发后下一分钟起生效。",
    "除权日：有分红送转明细的，现金分红按每股派现记进现金（不扣红利税）、送转股加到股数；没有明细的（北交所、配股）把除权因子折进持仓。"
    "卖点的触发价始终按除权因子换算。",
    "费用：佣金按成交金额单边计，每笔最低 5 元；印花税、过户费按成交日的费率；滑点买入加价、卖出减价。单笔收益按这一笔实际的现金进出算。",
    "区间最后一天之后不再选股，没卖掉的持仓接着记到卖出或面板最后一天（capital.tracked）；资金曲线和复利总收益只算区间内。",
    "超额为相同时点的上证指数对照。没有同频基准时不计算该笔超额。压力测算固定成交路径，使用上一交易日成交额观察容量，不模拟真实排队。",
    "题材按入选当天的主题材计算。成分取当天或此前最近的名单，首次记录前缺成分数据。没有题材数据的日子「同题材上限」不生效。",
    "开仓判定、情绪指数等读数是对已发生盘面的分类，是用户自己设的权重和阈值算出来的，不是开仓建议。",
]


# ── 入口 ──

def _capital(req: dict) -> float:
    return report._num(req, "capital", DEFAULT_CAPITAL, 10_000, 1_000_000_000, "初始资金（元）")


def _costs(commission_bps: float, slippage_pct: float, capital: float) -> dict:
    return {"commission_bps": commission_bps, "slippage_pct": slippage_pct, "ex_right": "adjust", "capital": capital,
            "min_commission": MIN_COMMISSION if commission_bps > 0 else 0.0,
            "note": "佣金按成交金额单边计，每笔最低 5 元；印花税和过户费按成交日查 datasources/cn_equity_fees.json；"
                    "滑点买入加价、卖出减价；现金分红单独记，送转加股数"}


def run_mode_days(mode: dict, days: Iterable[dict], start: str, end: str, *, config: Optional[Config] = None,
                  starts: Optional[dict[str, Optional[str]]] = None, capital: float = DEFAULT_CAPITAL,
                  oos_ratio: float = 0.0) -> dict:
    """在给定的面板日序列上跑一次模式回测（days 按日期升序，可含 start 之前的预热日；end 之后的日子只用来跟踪没了结的持仓）。"""
    m = checked_mode(mode)
    sim = Simulator(m, config, starts, capital)
    sim.keep_rank_cut = True
    ordered = list(columnar.as_light(days))
    before = [d["date"] for d in ordered if d["date"] < start]
    seed_day = before[-1] if before else None
    event_days: list[str] = []
    for day in ordered:
        if day["date"] < start:
            sim.warm(day, seed=day["date"] == seed_day)
        elif day["date"] <= end:
            sim.step(day)
            event_days.append(day["date"])
        elif sim.positions or sim.pending:
            sim.step(day, tail=True)                       # 区间结束之后：只跟踪没了结的
        else:
            break
    return build_report(sim, oos_ratio, event_days)


def run_mode(req: dict, *, root: Optional[Path] = None, today: Optional[date] = None) -> dict:
    today = today or datetime.now().date()
    m = checked_mode(req.get("mode"))
    if req.get("execution", "strict") != "strict":
        raise Refused("组合与模拟账本只支持严格成交", "使用严格口径重跑")
    commission_bps, slippage_pct = report.cost_settings(req)
    oos_ratio = report._num(req, "oos_ratio", 0.3, 0, 0.5, "样本外比例")
    capital = _capital(req)
    cfg = Config(commission=commission_bps / 10000, slippage=slippage_pct / 100)

    axis = req.get("contrast", "none")
    labels = {"buy_clock": "买入日开盘与收盘互换", "sell_clock": "信号日收盘卖出", "expiry_clock": "到期开盘与收盘互换",
              "slots": "持股名额", "liquidity": "前日成交额限制", "theme": "同题材上限", "picks": "模式候选上限"}
    if axis != "none" and (not isinstance(axis, str) or axis not in labels):
        raise Refused("组合对照项无效", "每次只能改变一项")

    def once() -> tuple[report.Prepared, Simulator, Optional[Simulator]]:
        prep = report.prepare(req.get("range"), root, today)
        sim = Simulator(m, cfg, prep.starts, capital)
        sim.keep_rank_cut = True
        other = None
        if axis != "none":
            variant = copy.deepcopy(m)
            if axis == "liquidity":
                variant["max_turnover_pct"] = None
            if axis == "theme":
                variant["max_per_theme"] = None
            if axis == "picks":
                variant["pick_cap"] = 10**9
            for spec in variant["strategies"]:
                if not spec["enabled"]:
                    continue
                tactic = spec["tactic"]
                fill = tactic["fill"]
                if axis == "buy_clock" and fill["at"] in ("open", "close") and not tactic.get("buy_groups"):
                    fill["at"] = "close" if fill["at"] == "open" else "open"
                if axis == "expiry_clock":
                    tactic["expire_at"] = "close" if tactic["expire_at"] == "open" else "open"
            other = Simulator(variant, cfg, prep.starts, capital)
            if axis == "sell_clock":
                for engine in other.engines.values():
                    engine.research_close_exits = True
            other.relax_slots = axis == "slots"
        for day in report.stream_days(prep.load_from, prep.days[-1], prep.days, root, minute=sim.needs_minute,
                                      minute_from=prep.start):
            kind = prep.mode_of(day["date"])
            active = [account for account in (sim, other) if account is not None and
                      (kind != "after" or account.positions or account.pending)]
            if not active:
                break
            for account in active:
                if kind == "select":
                    account.step(day)
                elif kind == "after":
                    account.step(day, tail=True)
                else:
                    account.warm(day, seed=kind == "seed")
        return prep, sim, other

    prep, sim, other = report.with_stable_panel(once)
    main = build_report(sim, oos_ratio, prep.in_range)
    if other is not None:
        alt = build_report(other, oos_ratio, prep.in_range)
        def record_id(r: dict) -> tuple:
            return r["event_date"], r["strategy"], r["code"], r["rank_in_strategy"]
        variants = {record_id(s): s for s in alt["samples"]}
        if len(variants) != len(main["samples"]) or set(variants) != {record_id(s) for s in main["samples"]}:
            raise Refused("两组候选无法逐一对齐", "请单独运行原组合，不能比较不同信号池")
        changes = []
        for rec in main["samples"]:
            alt_row = variants[record_id(rec)]
            entry_diff = any(rec.get(k) != alt_row.get(k) for k in
                             ("buy_date", "buy_at", "buy_price", "shares", "amount"))
            if entry_diff or any(rec.get(k) != alt_row.get(k) for k in
                                 ("status", "sell_date", "sell_at", "sell_price", "pnl")):
                rec["alternate"] = {k: alt_row.get(k) for k in ("status_label", "buy_date", "buy_at", "buy_price", "shares", "amount", "sell_date", "sell_at", "sell_price", "pnl")}
                dates = [r.get("decision_day") or r["event_date"] for r in (rec, alt_row)]
                if not entry_diff and rec.get("buy_date"):
                    sold = [r["sell_date"] for r in (rec, alt_row) if r.get("sell_date")]
                    dates = sold or dates
                if axis == "picks" and "mode_cap" in (rec["status"], alt_row["status"]):
                    dates.append(rec["event_date"])
                rec["difference_day"] = min(dates)
                changes.append(rec)
        first = min(changes, key=lambda r: r["difference_day"], default=None)
        main["contrast"] = {"axis": axis, "label": labels[axis], "changed": len(changes),
                            "total": alt["capital"]["total_return_pct"], "final": alt["capital"]["final"],
                            "first": first, "through": prep.in_range[-1],
                            "drawdown": alt["capital"]["max_drawdown"]["pct"],
                            "buys": sum(bool(r["buy_date"] and r["buy_date"] <= prep.in_range[-1]) for r in alt["samples"]),
                            "base_buys": sum(bool(r["buy_date"] and r["buy_date"] <= prep.in_range[-1]) for r in main["samples"]),
                            "path": [p["equity"] for p in alt["curve"]]}
    header = report.header_of(prep, _costs(commission_bps, slippage_pct, capital))
    header["audit"] = report.audit_metadata(m, prep, cfg)
    return {
        "header": header, "mode": m, "rules_text": render_mode_text(m), "rules": render_mode(m),
        **main,
        "statement": STATEMENT, "disclosures": DISCLOSURES,
    }


def state_key(mode: dict, capital: float, cfg: Config, start: str) -> str:
    blob = json.dumps([mode, capital, cfg.commission, cfg.slippage, cfg.strict, start], ensure_ascii=False, sort_keys=True)
    return hashlib.sha1(blob.encode("utf-8")).hexdigest()


def book_days(mode: dict, days: Iterable[dict], start: str, *, config: Optional[Config] = None,
              starts: Optional[dict[str, Optional[str]]] = None, capital: float = DEFAULT_CAPITAL,
              state: Optional[dict] = None, key_start: Optional[str] = None, day_keys: Optional[list[str]] = None, recent: int = 0,
              calendar: Optional[Callable[[str, int], tuple[list[str], bool]]] = None) -> dict:
    """账本与次日计划的纯函数：days 是截至 T 日的面板（升序，含 start 之前的预热日），T = days 的最后一天。

    state 给了就从它的 as_of 之后接着记（days 里要有 as_of 之前的预热日）；没给就从 start 起从头记。一次可以推进很多天。
    → {"sim": 账本与计划, "state": 新状态, "steps": 这一次推进的每一天（成交、分红、风控、收盘资产）}
    """
    m = checked_mode(mode)
    cfg = config or Config()
    sim = Simulator(m, cfg, starts, capital)
    sim.calendar = calendar
    steps: list[dict] = []
    key = state_key(m, float(capital), sim.cfg, key_start or start)   # key_start：用户请求的开始记账日（start 可能被夹过）
    days = columnar.as_light(days)
    if day_keys is None:
        days = list(days)
        day_keys = [d["date"] for d in days]
    if not day_keys:
        raise Refused("没有面板数据", "先回补行情")
    last = day_keys[-1]
    # 首次记账一次推进多日，逐日收盘当场留档。只保存所需末段，避免反复启动进程和重读预热行情。
    keep = set(day_keys[-min(recent, 20):-1]) if recent > 1 else set()
    snapshots: list[dict] = []
    if state is None and start > last:
        raise Refused(f"开始记账日 {start} 晚于面板最后一天 {last}", "把开始记账日改到有行情的日子")
    resume: Optional[str] = None
    if state is not None:
        if state.get("schema") != STATE_SCHEMA or state.get("key") != key:
            raise Refused("账本状态和现在的模式或设置对不上（模式改过，或开始记账日、资金、费率变了）",
                          "不带 state，从开始记账日重新算一遍")
        resume = str(state["as_of"])
        if resume > last or resume not in day_keys:
            raise Refused(f"账本状态记到 {resume}，但给的面板里没有这一天", "不带 state，从开始记账日重新算一遍")
        sim.load_state(state)
    edge = resume if resume is not None else start
    before = [d for d in day_keys if (d <= edge if resume is not None else d < edge)]
    seed_day = before[-1] if before else None
    for day in days:
        d = day["date"]
        if (resume is not None and d <= resume) or (resume is None and d < start):
            sim.warm(day, seed=d == seed_day)
        else:
            sim.step(day)
            steps.append(json.loads(json.dumps(sim.day_summary())))
            if d in keep:
                snapshots.append(copy.deepcopy(sim.book()))
    if sim.as_of is None:
        raise Refused(f"{start} 之后还没有交易日的行情", "等有行情了再看")
    new_state = sim.to_state()
    new_state["key"] = key
    return {"sim": sim.book(), "state": json.loads(json.dumps(new_state)), "steps": steps,
            **({"recent": snapshots} if recent else {})}


def mode_book(req: dict, *, root: Optional[Path] = None, today: Optional[date] = None) -> dict:
    """请求：{mode, start(开始记账日), as_of?(默认面板最后一天), capital?, commission_bps?, slippage_pct?, state?}"""
    today = today or datetime.now().date()
    checked_mode(req.get("mode"))
    commission_bps, slippage_pct = report.cost_settings(req)
    capital = _capital(req)
    cfg = Config(commission=commission_bps / 10000, slippage=slippage_pct / 100)
    try:
        start = date.fromisoformat(str(req.get("start"))).isoformat()
        as_of = None if req.get("as_of") is None else date.fromisoformat(str(req["as_of"])).isoformat()
    except ValueError as exc:
        raise Refused("开始记账日和截至日必须是 YYYY-MM-DD", "检查 start 和 as_of") from exc
    if start > today.isoformat() or (as_of is not None and as_of > today.isoformat()):
        raise Refused("开始记账日或截至日是未来日期，没有行情", "最晚选今天")
    state = req.get("state")
    if state is not None and not isinstance(state, dict):
        raise Refused("state 必须是上一次返回的账本状态对象", "不带 state，从开始记账日重新算一遍")

    def once() -> tuple[dict, list[str], dict, list[str]]:
        status, days, files = report.usable_days(root)
        notes: list[str] = []
        usable = [d for d in days if as_of is None or d <= as_of]
        if not usable or usable[-1] < start:
            raise Refused(f"开始记账日 {start} 之后还没有算好的行情（能用的是 {days[0]} 至 {days[-1]}）",
                          "等面板补到那一天再看")
        first = start
        if start < days[0] and state is None:
            notes.append(f"开始记账日 {start} 早于本机能用的行情起点 {days[0]}，实际从 {days[0]} 记起")
            first = days[0]
        elif state is not None and state.get("start") and str(state["start"]) > start:
            notes.append(f"开始记账日 {start} 早于当时能用的行情起点，账本实际从 {state['start']} 记起")
        if as_of is not None and usable[-1] < as_of:
            notes.append(f"请求截至 {as_of}，那天不是交易日或面板还没有，实际截至 {usable[-1]}")
        resume = str(state["as_of"]) if state is not None else None
        anchor = resume if resume is not None and resume in usable else next((d for d in usable if d >= first), usable[-1])
        load_from = usable[max(0, usable.index(anchor) - WARMUP_DAYS)]
        probe = Simulator(checked_mode(req["mode"]), cfg, None, capital)
        loaded = report.stream_days(load_from, usable[-1], usable, root, minute=probe.needs_minute,
                                    minute_from=resume or first)
        out = book_days(req["mode"], loaded, first, config=cfg, starts=report.effective_starts(status),
                        day_keys=[d for d in usable if d >= load_from],
                        capital=capital, state=state, key_start=start, recent=20 if req.get("recent") is True else 0,
                        calendar=lambda after, n: calendar_src.next_open_days(after, n, root, usable))
        return out, notes, status, days

    out, notes, status, days = report.with_stable_panel(once)
    sim = out["sim"]
    sim["requested_start"] = start
    sim["notes"] = notes + extras.active().notes(history=True)
    sim["computed_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
    sim["panel"] = {"first": days[0], "last": days[-1], "days": len(days), "pending": status.get("pending"),
                    "updating": status.get("updating")}
    sim["costs"] = _costs(commission_bps, slippage_pct, capital)
    book_start = str(sim.get("start") or start)
    sim["calendar"] = {"days": [d for d in days if d >= book_start and (as_of is None or d <= as_of)],
                       "source": "面板里真实有行情的交易日", "first": book_start, "last": sim.get("as_of")}
    for snap in out.get("recent", []):
        snap["notes"] = sim["notes"]
        snap["requested_start"] = start
        snap["computed_at"] = sim["computed_at"]
        snap["costs"] = sim["costs"]
    return {"sim": sim, "steps": out["steps"], "statement": STATEMENT,
            **({"recent": out["recent"]} if "recent" in out else {}),
            "state": out["state"] if req.get("include_state", True) else None}
