"""战法 AST：校验、补默认值、渲染成逐行中文规则文字。

校验返回逐条中文错误（`path` 指到出错的位置），不抛异常；前端直接显示。
规则文字由这里出，编辑器和详情页显示同一份，不在前端另拼一套。
"""
from __future__ import annotations

import copy
import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent
MAX_ITEMS = 10
MAX_EXITS = 8
MAX_BUY_GROUPS = 5
MAX_HOLD_TIERS = 6
MAX_HOLD_DAYS = 60
MAX_TOP = 50
MAX_DEFER = 5
OFFSETS = (0, -1, -2)
EXIT_TYPES = ("board_break", "stop_loss", "take_profit", "trailing", "limit_broken", "below_vwap", "theme_fade", "custom")
CUSTOM_EXIT_LAYERS = ("holding", "stock", "market")
OP_TEXT = {">=": "≥", "<=": "≤", ">": ">", "<": "<", "between": "介于", "is": "为", "in": "属于", "not_in": "不属于"}
LAYER_OF_BLOCK = {"pool_exclude": "stock", "timing": "market", "theme": "theme", "stock": "stock"}
# 2026-12-25 席位对照表重做以前，这三个能当「游资名」填；现在各归一类席位，存着它们的战法校验时写明改到哪里
MOVED_SEATS = {"T王": "拉萨天团", "量化打板": "量化", "量化基金": "量化"}
DEFAULTS: dict[str, Any] = {
    "scope": "stock",
    "pool_exclude": [],
    "timing": {"mode": "all", "items": []},
    "theme": {"mode": "all", "items": []},
    "stock": {"mode": "all", "items": []},
    "rank": {"by": "amount", "dir": "desc", "top": 5, "skip_prev_selected": True},
    "buy_groups": [],
    "fill": {"at": "open", "skip_limit_open": True, "defer_days": 0},
    "exits": [],
    "hold_days": [1, 3, 5, 10],
    "default_hold": 10,
    "expire_at": "close",
    "defer_on_limit_down": True,
}


@lru_cache(maxsize=1)
def catalog() -> dict[str, dict]:
    data = json.loads((HERE / "indicators.json").read_text(encoding="utf-8"))
    return {item["id"]: item for item in data["indicators"]}


def _is_num(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value and abs(value) < 1e15


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def normalize(tactic: dict) -> dict:
    """补默认值（不改传入的对象）。只在校验通过后用。"""
    out = copy.deepcopy(DEFAULTS)
    for key, value in tactic.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = {**out[key], **copy.deepcopy(value)}
        else:
            out[key] = copy.deepcopy(value)
    if "dedupe" in out["rank"]:
        out["rank"]["skip_prev_selected"] = out["rank"]["dedupe"] != "none"
    for block in ("pool_exclude",):
        out[block] = [_norm_condition(c) for c in out[block]]
    for block in ("timing", "theme", "stock"):
        out[block]["items"] = [_norm_condition(c) for c in out[block]["items"]]
    out["buy_groups"] = [{**g, "items": [_norm_condition(c) for c in g.get("items", [])]} for g in out["buy_groups"]]
    if out["buy_groups"]:
        out["fill"]["at"] = "intraday"
    exits = []
    for item in out["exits"]:
        if isinstance(item, dict) and item.get("type") == "custom":
            item = {**item, "items": [_norm_condition(c) for c in item.get("items", [])]}
        exits.append(item)
    out["exits"] = exits
    if "default_hold" not in tactic and out["hold_days"]:
        out["default_hold"] = max(out["hold_days"])
    return out


def _norm_condition(cond: dict) -> dict:
    out = dict(cond)
    out.setdefault("offset", 0)
    return out


def validate(tactic: Any) -> list[dict]:
    """返回 [{path, message}]；空列表 = 通过。"""
    errors: list[dict] = []

    def err(path: str, message: str) -> None:
        errors.append({"path": path, "message": message})

    if not isinstance(tactic, dict):
        return [{"path": "", "message": "战法必须是一个 JSON 对象"}]
    known = set(DEFAULTS) | {"name", "note", "version"}
    for key in tactic:
        if key not in known:
            err(key, f"不认识的字段「{key}」")
    name = tactic.get("name")
    if not isinstance(name, str) or not name.strip():
        err("name", "战法名称不能为空")
    elif len(name) > 40:
        err("name", "战法名称最多 40 个字")
    scope = tactic.get("scope", DEFAULTS["scope"])
    if scope not in ("stock", "theme"):
        err("scope", "选股范围只能是 stock（独立个股）或 theme（看题材）")

    excl = tactic.get("pool_exclude", [])
    if not isinstance(excl, list):
        err("pool_exclude", "股票池剔除条件必须是数组")
        excl = []
    _check_items(excl, "pool_exclude", "stock", err)

    counts: dict[str, int] = {}
    for block in ("timing", "theme", "stock"):
        value = tactic.get(block, DEFAULTS[block])
        if not isinstance(value, dict):
            err(block, f"{_block_label(block)}必须是 {{mode, items}} 对象")
            counts[block] = 0
            continue
        if value.get("mode", "all") not in ("all", "any"):
            err(f"{block}.mode", "只能是 all（全部满足）或 any（任一满足）")
        items = value.get("items", [])
        if not isinstance(items, list):
            err(f"{block}.items", "条件必须是数组")
            items = []
        counts[block] = len(items)
        _check_items(items, f"{block}.items", LAYER_OF_BLOCK[block], err)
    if scope == "stock" and counts.get("theme"):
        err("theme", "选股范围是「独立个股」时不能填择题材条件；要用题材条件请把选股范围改成「看题材」")
    if not counts.get("stock") and not counts.get("theme"):
        err("stock", "至少要有一条择股或择题材条件，否则等于选中全市场")

    _check_rank(tactic.get("rank", DEFAULTS["rank"]), err)
    groups = tactic.get("buy_groups", [])
    _check_buy_groups(groups, err)
    _check_fill(tactic.get("fill", DEFAULTS["fill"]), err, bool(groups) and isinstance(groups, list))
    _check_exits(tactic.get("exits", []), err)

    hold = tactic.get("hold_days", DEFAULTS["hold_days"])
    hold_ok = False
    if not isinstance(hold, list) or not hold:
        err("hold_days", "最长持有天数至少填一档")
    elif len(hold) > MAX_HOLD_TIERS:
        err("hold_days", f"最长持有最多 {MAX_HOLD_TIERS} 档")
    elif not all(_is_int(d) and 1 <= d <= MAX_HOLD_DAYS for d in hold):
        err("hold_days", f"每一档必须是 1 到 {MAX_HOLD_DAYS} 的整数（交易日）")
    elif len(set(hold)) != len(hold):
        err("hold_days", "最长持有的档位不能重复")
    else:
        hold_ok = True
    if "default_hold" in tactic and hold_ok and tactic["default_hold"] not in hold:
        err("default_hold", "默认持有天数必须是 hold_days 里的一档")
    if tactic.get("expire_at", "close") not in ("open", "close"):
        err("expire_at", "到期卖出只能是 open（开盘卖）或 close（收盘卖）")
    if not isinstance(tactic.get("defer_on_limit_down", True), bool):
        err("defer_on_limit_down", "跌停卖不出是否顺延必须是 true 或 false")
    return errors


def _block_label(block: str) -> str:
    return {"pool_exclude": "股票池", "timing": "择时", "theme": "择题材", "stock": "择股"}[block]


def _check_items(items: list, path: str, layer: str, err) -> None:
    if len(items) > MAX_ITEMS:
        err(path, f"{_block_label(path.split('.')[0])}最多 {MAX_ITEMS} 条条件，现在有 {len(items)} 条")
    for i, cond in enumerate(items):
        check_condition(cond, f"{path}[{i}]", layer, err)


LAYER_TEXT = {"market": "大盘层，可以放在择时和自定义卖出条件里（模式里还可以放进仓位档位、启用条件和风控）",
              "theme": "题材层，只能放在择题材里",
              "stock": "个股层（盘后），可以放在股票池、择股和自定义卖出条件里",
              "intraday": "个股层（盘中），只能放在盘中买点组里",
              "account": "账户层，只能放在模式的风控规则里",
              "holding": "持仓层，可以放在战法的自定义卖出条件和模式的风控规则里"}


def _check_buy_groups(groups: Any, err) -> None:
    """盘中买点组：组与组之间任一满足即买，组内同一分钟全部满足。"""
    if not isinstance(groups, list):
        err("buy_groups", "盘中买点组必须是数组")
        return
    if len(groups) > MAX_BUY_GROUPS:
        err("buy_groups", f"盘中买点组最多 {MAX_BUY_GROUPS} 组，现在有 {len(groups)} 组")
    for i, group in enumerate(groups):
        path = f"buy_groups[{i}]"
        if not isinstance(group, dict):
            err(path, "买点组必须是 {name, items} 对象")
            continue
        for key in group:
            if key not in ("name", "items"):
                err(f"{path}.{key}", f"不认识的字段「{key}」")
        name = group.get("name", "")
        if not isinstance(name, str) or len(name) > 20:
            err(f"{path}.name", "买点组名称最多 20 个字")
        items = group.get("items")
        if not isinstance(items, list) or not items:
            err(f"{path}.items", "每个买点组至少要有一条盘中条件")
            continue
        if len(items) > MAX_ITEMS:
            err(f"{path}.items", f"每个买点组最多 {MAX_ITEMS} 条条件，现在有 {len(items)} 条")
        for j, cond in enumerate(items):
            check_condition(cond, f"{path}.items[{j}]", "intraday", err)


def check_condition(cond: Any, path: str, layer: Any, err) -> None:
    """layer：允许的指标层，一个层名或几个层名的元组。"""
    allowed_layers = (layer,) if isinstance(layer, str) else tuple(layer)
    if not isinstance(cond, dict):
        err(path, "条件必须是 {ind, op, value} 对象")
        return
    for key in cond:
        if key not in ("ind", "op", "value", "offset", "param"):
            err(f"{path}.{key}", f"不认识的字段「{key}」")
    spec = catalog().get(str(cond.get("ind")))
    if spec is None:
        err(f"{path}.ind", f"没有「{cond.get('ind')}」这个指标（做不了的指标见 not_in_phase1.json）")
        return
    label = spec["label"]
    if spec["layer"] not in allowed_layers:
        err(f"{path}.ind", f"「{label}」是{LAYER_TEXT[spec['layer']]}")
    op = cond.get("op")
    if op not in spec["ops"]:
        err(f"{path}.op", f"「{label}」不支持比较符 {op!r}，可用：{'、'.join(spec['ops'])}")
        return
    value = cond.get("value")
    kind = spec["type"]
    allowed = [v["value"] for v in spec.get("values", [])]
    if op == "between":
        if not (isinstance(value, list) and len(value) == 2 and all(_is_num(v) for v in value)):
            err(f"{path}.value", f"「{label}」用「介于」时值必须是 [下限, 上限] 两个数")
        elif value[0] > value[1]:
            err(f"{path}.value", f"「{label}」的下限 {value[0]} 大于上限 {value[1]}")
    elif op in ("in", "not_in"):
        if not (isinstance(value, list) and value and all(isinstance(v, str) and v.strip() for v in value)):
            err(f"{path}.value", f"「{label}」用「属于 / 不属于」时值必须是非空的文字数组")
        elif kind == "enum" and any(v not in allowed for v in value):
            err(f"{path}.value", _not_an_option(spec, [v for v in value if v not in allowed]))
        elif len(value) > 50:
            err(f"{path}.value", f"「{label}」最多填 50 个值")
    elif op == "is":
        if kind == "bool" and not isinstance(value, bool):
            err(f"{path}.value", f"「{label}」的值必须是 true 或 false")
        elif kind == "enum" and value not in allowed:
            err(f"{path}.value", _not_an_option(spec, [value]))
        elif kind == "text" and not (isinstance(value, str) and value.strip()):
            err(f"{path}.value", f"「{label}」的值必须是非空文字")
    elif not _is_num(value):
        err(f"{path}.value", f"「{label}」的值必须是数字")
    offset = cond.get("offset", 0)
    if offset not in OFFSETS or isinstance(offset, bool):
        err(f"{path}.offset", "日偏移只能是 0（当天）、-1（上个交易日）或 -2（上上个交易日）")
    elif offset != 0 and not spec["offsets"]:
        err(f"{path}.offset", f"「{label}」不支持日偏移")
    _check_param(spec, cond.get("param"), "param" in cond and cond["param"] is not None, f"{path}.param", err)


def _not_an_option(spec: dict, bad: list) -> str:
    """值不在可选项里：写明是哪几个、该怎么改。"""
    names = [v for v in dict.fromkeys(bad) if isinstance(v, str) and v.strip()]
    if not names:
        return f"「{spec['label']}」还没选，可以选：{'、'.join(v['label'] for v in spec['values'])}"
    if spec["id"] != "lhb_hot_money":
        return f"「{spec['label']}」只能取：{'、'.join(v['value'] for v in spec['values'])}"
    def quoted(vs: list) -> str:
        return "".join(f"「{v}」" for v in vs)

    kinds = [k for k in dict.fromkeys(MOVED_SEATS.values()) if any(MOVED_SEATS.get(v) == k for v in names)]
    why = [f"{quoted([v for v in names if MOVED_SEATS.get(v) == k])}归到席位类型「{k}」" for k in kinds]
    gone = [v for v in names if v not in MOVED_SEATS]
    if gone:
        why.append(f"{quoted(gone)}不在席位对照表里")
    todo = f"。删掉{'它' if len(names) == 1 else '它们'}，或换成能选的"
    if kinds:
        todo += f"；要看{'、'.join(kinds)}，改用条件「龙虎榜席位类型」"
    return "「游资名」里有不能再选的：" + "，".join(why) + todo


def _check_param(spec: dict, value: Any, given: bool, path: str, err) -> None:
    param = spec.get("param")
    if param is None:
        if given:
            err(path, f"「{spec['label']}」没有参数 N")
        return
    if not given:
        err(path, f"「{spec['label']}」要填参数 N（{param['min']} 到 {param['max']}）")
    elif not _is_int(value) or not param["min"] <= value <= param["max"]:
        err(path, f"「{spec['label']}」的参数 N 必须是 {param['min']} 到 {param['max']} 的整数")


def _check_rank(rank: Any, err) -> None:
    if not isinstance(rank, dict):
        err("rank", "「每天取前几只」必须是 {by, dir, top} 对象")
        return
    for key in rank:
        if key not in ("by", "param", "dir", "top", "skip_prev_selected", "dedupe", "limit_tiers"):
            err(f"rank.{key}", f"不认识的字段「{key}」")
    spec = catalog().get(str(rank.get("by", DEFAULTS["rank"]["by"])))
    if spec is None or not spec.get("rankable"):
        err("rank.by", "排序依据必须是个股层的数值指标")
    else:
        _check_param(spec, rank.get("param"), rank.get("param") is not None, "rank.param", err)
    if rank.get("dir", "desc") not in ("desc", "asc"):
        err("rank.dir", "排序方向只能是 desc（从大到小）或 asc（从小到大）")
    if not isinstance(rank.get("limit_tiers", False), bool):
        err("rank.limit_tiers", "是否按涨停分档必须是 true 或 false")
    elif rank.get("limit_tiers") and (rank.get("by", "amount") != "amount" or rank.get("dir", "desc") != "desc"):
        err("rank.limit_tiers", "涨停分档固定按成交额从大到小排序，其他股票按涨幅从大到小排序")
    top = rank.get("top", DEFAULTS["rank"]["top"])
    if not _is_int(top) or not 1 <= top <= MAX_TOP:
        err("rank.top", f"每天取前几只必须是 1 到 {MAX_TOP} 的整数")
    if not isinstance(rank.get("skip_prev_selected", True), bool):
        err("rank.skip_prev_selected", "是否去掉前一日曾达标的必须是 true 或 false")
    if rank.get("dedupe", "passed") not in ("none", "passed", "ranked"):
        err("rank.dedupe", "去重范围只能是 none、passed 或 ranked")


def rank_label(rank: dict) -> str:
    """战法规则、按日筛选和模拟计划共用的排序说明。"""
    if rank.get("limit_tiers"):
        return "按涨停分档（先 20% 涨停，再 10% 涨停，档内按成交额降序，其他按涨幅降序）"
    spec = catalog()[rank["by"]]
    label = spec["label"].replace("N", str(rank.get("param")), 1) if spec.get("param") and rank.get("param") else spec["label"]
    return f"按「{label}」{'从大到小' if rank['dir'] == 'desc' else '从小到大'}"


def _check_fill(fill: Any, err, intraday: bool = False) -> None:
    if not isinstance(fill, dict):
        err("fill", "回测成交必须是 {at, skip_limit_open, defer_days} 对象")
        return
    for key in fill:
        if key not in ("at", "skip_limit_open", "defer_days"):
            err(f"fill.{key}", f"不认识的字段「{key}」")
    at = fill.get("at", "open")
    if at == "intraday" and not intraday:
        err("fill.at", "买入时点 intraday（盘中买点）要先填盘中买点组 buy_groups")
    elif at not in ("open", "close", "intraday"):
        err("fill.at", "买入时点只能是 open（T+1 开盘）、close（T+1 收盘）或 intraday（T+1 盘中买点，要填 buy_groups）")
    if not isinstance(fill.get("skip_limit_open", True), bool):
        err("fill.skip_limit_open", "「开盘即涨停视为买不进」必须是 true 或 false")
    defer = fill.get("defer_days", 0)
    if not _is_int(defer) or not 0 <= defer <= MAX_DEFER:
        err("fill.defer_days", f"买不进顺延天数必须是 0 到 {MAX_DEFER} 的整数")


def _check_exits(exits: Any, err) -> None:
    if not isinstance(exits, list):
        err("exits", "卖点必须是数组")
        return
    if len(exits) > MAX_EXITS:
        err("exits", f"卖点最多 {MAX_EXITS} 条")
    seen: set[str] = set()
    for i, item in enumerate(exits):
        path = f"exits[{i}]"
        if not isinstance(item, dict) or item.get("type") not in EXIT_TYPES:
            kind = item.get("type") if isinstance(item, dict) else item
            err(path, f"不认识的卖点类型 {kind!r}，可用：{'、'.join(EXIT_TYPES)}")
            continue
        kind = item["type"]
        if kind in seen:
            err(path, f"卖点「{_exit_label(kind)}」重复了")
        seen.add(kind)
        if kind in ("stop_loss", "take_profit", "trailing"):
            pct = item.get("pct")
            if not isinstance(pct, (int, float)) or not _is_num(pct) or not 0 < pct <= 50:
                err(f"{path}.pct", f"「{_exit_label(kind)}」的百分比必须大于 0、不超过 50")
        allowed = {"board_break": ("when", "days"), "below_vwap": ("pct", "after"), "theme_fade": ("drop", "when"),
                   "custom": ("mode", "items", "when")}.get(kind, ("pct",) if kind != "limit_broken" else ())
        for key in item:
            if key != "type" and key not in allowed:
                err(f"{path}.{key}", f"「{_exit_label(kind)}」没有「{key}」这个字段")
        if kind == "board_break":
            when = item.get("when", "same_day")
            if when not in ("same_day", "observe", "watch"):
                err(f"{path}.when", "断板卖出只能是 same_day（当天收盘卖）、observe（次日开盘卖）或 watch（断板后观察几天，没有重新涨停再卖）")
            days = item.get("days", 1)
            if "days" in item and when != "watch":
                err(f"{path}.days", "观察天数只在 when = watch 时有用")
            elif not _is_int(days) or not 1 <= days <= 5:
                err(f"{path}.days", "断板后观察天数必须是 1 到 5 的整数（交易日）")
        if kind == "below_vwap":
            pct = item.get("pct", 0)
            if not _is_num(pct) or not 0 <= pct <= 5:
                err(f"{path}.pct", "「跌破分时均价」的幅度必须在 0 到 5 之间（低于均价百分之几才算跌破）")
            after = item.get("after", 935)
            if not _is_int(after) or not 930 <= after <= 1455 or after % 100 > 59 or 1130 < after < 1300:
                err(f"{path}.after", "「跌破分时均价」从几点起判必须是 0930 到 1455 之间的交易时刻（四位数字 HHMM）")
        if kind == "theme_fade":
            drop = item.get("drop", 2)
            if not _is_int(drop) or not 1 <= drop <= 5:
                err(f"{path}.drop", "「题材退潮」的天梯降级数必须是 1 到 5 的整数")
            if item.get("when", "observe") not in ("same_day", "observe"):
                err(f"{path}.when", "题材退潮只能是 same_day（当天收盘卖）或 observe（次日开盘卖）")
        if kind == "custom":
            if item.get("mode", "all") not in ("all", "any"):
                err(f"{path}.mode", "只能是 all（全部满足）或 any（任一满足）")
            if item.get("when", "same_day") not in ("same_day", "observe"):
                err(f"{path}.when", "自定义条件卖出只能是 same_day（当天收盘卖）或 observe（次日开盘卖）")
            items = item.get("items")
            if not isinstance(items, list) or not items:
                err(f"{path}.items", "自定义卖出条件至少填一条")
            else:
                if len(items) > MAX_ITEMS:
                    err(f"{path}.items", f"自定义卖出条件最多 {MAX_ITEMS} 条，现在有 {len(items)} 条")
                for j, cond in enumerate(items):
                    check_condition(cond, f"{path}.items[{j}]", CUSTOM_EXIT_LAYERS, err)


def _exit_label(kind: str) -> str:
    return {"board_break": "断板卖出", "stop_loss": "止损", "take_profit": "止盈", "trailing": "移动止损",
            "limit_broken": "炸板卖出", "below_vwap": "跌破分时均价", "theme_fade": "题材退潮", "custom": "自定义条件卖出"}[kind]


def _hhmm(value: int) -> str:
    return f"{value // 100:02d}:{value % 100:02d}"


# ── 规则文字 ──

def _fmt(value: Any) -> str:
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, float) and value == int(value):
        return str(int(value))
    return str(value)


def condition_text(cond: dict) -> str:
    spec = catalog()[cond["ind"]]
    label = spec["label"]
    if spec.get("param") is not None and cond.get("param") is not None:
        label = label.replace("N", str(cond["param"]), 1)
    unit = spec.get("unit") or ""
    # 时刻类指标（契约里是 HHMM 整数）在规则文字里写成 09:25
    clock = unit == "HHMM"
    if clock:
        unit = ""

    def fmt(v: Any) -> str:
        return _hhmm(int(v)) if clock and _is_num(v) else _fmt(v)
    op, value = cond["op"], cond["value"]
    values = {v["value"]: v["label"] for v in spec.get("values", [])}
    unit = f" {unit}" if unit and unit != "%" else unit
    if op == "between" and value[0] == value[1]:
        body = f"{label} = {fmt(value[0])}{unit}"
    elif op == "between":
        body = f"{label} 介于 {fmt(value[0])}{unit} 到 {fmt(value[1])}{unit}"
    elif op in ("in", "not_in"):
        body = f"{label} {OP_TEXT[op]} {'、'.join(values.get(v, v) for v in value)}"
    elif op == "is":
        body = f"{label}：{_fmt(value)}" if isinstance(value, bool) else f"{label} 为 {values.get(value, value)}"
    else:
        body = f"{label} {OP_TEXT[op]} {fmt(value)}{unit}"
    offset = cond.get("offset", 0)
    if offset == 0:
        return body
    day = "上个交易日" if offset == -1 else "上上个交易日"
    return f"{day}（T−{-offset}）{body}"


def _block_text(block: dict) -> str:
    mode = "全部满足" if block.get("mode", "all") == "all" else "任一满足"
    return f"（{mode}）" + "；".join(condition_text(c) for c in block["items"])


def render(tactic: dict, *, strict: bool = False) -> list[dict]:
    """把（已校验的）战法渲染成逐行规则文字：[{section, text}]。"""
    t = normalize(tactic)
    if strict:
        t["fill"]["skip_limit_open"] = True
        t["defer_on_limit_down"] = True
        for exit_rule in t["exits"]:
            if exit_rule["type"] in ("board_break", "theme_fade", "custom") and exit_rule.get("when", "same_day") == "same_day":
                exit_rule["when"] = "observe"
    lines: list[dict] = []

    def add(section: str, text: str) -> None:
        lines.append({"section": section, "text": text})

    scope = "看题材（题材 = 板块成分快照里的概念和行业；没有快照的日子退回涨停原因里的题材词）" if t["scope"] == "theme" else "独立个股"
    if t["scope"] == "theme" and any(c["ind"] == "theme_recent_leader" for c in t["theme"]["items"]):
        scope = "看题材（近期龙一只认当时已有的成分快照，缺快照或窗口不全按缺数据处理）"
    add("选股范围", scope)
    if t["pool_exclude"]:
        add("股票池", "满足任一条即剔除：" + "；".join(condition_text(c) for c in t["pool_exclude"]))
    else:
        add("股票池", "全部 A 股股票（沪深北），不剔除")
    add("择时", _block_text(t["timing"]) if t["timing"]["items"] else "不限，每个交易日都选")
    if t["scope"] == "theme":
        add("择题材", _block_text(t["theme"]) if t["theme"]["items"] else "不限")
    add("择股", _block_text(t["stock"]) if t["stock"]["items"] else "不限")
    rank = t["rank"]
    head = ("先去掉前一交易日达标榜前 K 名（去重前），再" if rank.get("dedupe") == "ranked" else
            "先去掉前一交易日曾达标的，再" if rank["skip_prev_selected"] else "")
    add("每天取前几只", f"{head}{rank_label(rank)}取前 {rank['top']} 只（同值按代码顺序）")
    fill = t["fill"]
    for i, group in enumerate(t["buy_groups"]):
        name = f"「{group['name']}」" if group.get("name") else ""
        add("盘中买点", f"第 {i + 1} 组{name}（同一分钟全部满足）" + "；".join(condition_text(c) for c in group["items"]))
    if t["buy_groups"]:
        when = "下个交易日（T+1）盘中逐分钟判买点组（任一组满足即触发），按触发后下一分钟的开盘价买入，14:57 起不再买"
        limit = "下一分钟开在涨停价视为买不进，继续等下一次触发" if fill["skip_limit_open"] else "涨停也按能买进算"
        defer = (f"没触发、买不进或停牌最多顺延 {fill['defer_days']} 个交易日" if fill["defer_days"]
                 else "没触发、买不进或停牌不顺延，这一笔不计入") + "；买入日没有分钟数据的记为「缺分钟数据」，不计入"
    else:
        when = "下个交易日（T+1）开盘价买入" if fill["at"] == "open" else "下个交易日（T+1）收盘价买入"
        limit = ("开盘即涨停视为买不进" if fill["at"] == "open" else "收盘封在涨停价视为买不进") if fill["skip_limit_open"] \
            else "涨停也按能买进算"
        defer = f"买不进或停牌最多顺延 {fill['defer_days']} 个交易日" if fill["defer_days"] else "买不进或停牌不顺延，这一笔不计入"
    add("回测成交", f"收盘后选股，{when}；{limit}；{defer}")
    exits = []
    for item in t["exits"]:
        kind = item["type"]
        if kind == "board_break":
            mode = item.get("when", "same_day")
            tail = "当天收盘卖）" if mode == "same_day" else "观察到次日开盘卖）" if mode == "observe" else \
                f"之后 {item.get('days', 1)} 个交易日内没有重新涨停，在最后一天收盘卖）"
            if strict and mode == "watch":
                tail = f"之后 {item.get('days', 1)} 个交易日内没有重新涨停，下一交易日开盘尝试卖出）"
            exits.append("断板卖出（收盘没涨停，" + tail)
        elif kind == "below_vwap":
            pct = item.get("pct", 0)
            depth = f"低于分时均价 {_fmt(pct)}%" if pct else "低于分时均价"
            exits.append(f"跌破分时均价（{_hhmm(item.get('after', 935))} 起某一分钟收盘价{depth}，按下一分钟开盘价卖；那天没有分钟数据就不判）")
        elif kind == "theme_fade":
            tail = "次日开盘卖" if item.get("when", "observe") == "observe" else "当天收盘卖"
            exits.append(f"题材退潮（入选时的主题材退出龙头池，或天梯等级一天降 {item.get('drop', 2)} 级以上，{tail}）")
        elif kind == "custom":
            mode = "全部满足" if item.get("mode", "all") == "all" else "任一满足"
            tail = "次日开盘卖" if item.get("when", "same_day") == "observe" else "当天收盘卖"
            exits.append(f"自定义条件（{mode}）" + "；".join(condition_text(c) for c in item["items"]) + f"（收盘后判，{tail}）")
        elif kind == "stop_loss":
            exits.append(f"止损 {_fmt(item['pct'])}%（相对买入价）")
        elif kind == "take_profit":
            exits.append(f"止盈 {_fmt(item['pct'])}%（相对买入价）")
        elif kind == "trailing":
            exits.append(f"移动止损 {_fmt(item['pct'])}%（从买入后最高价回落）")
        else:
            exits.append("炸板卖出（触及涨停没封住，次日开盘尝试卖出）" if strict else "炸板卖出（触及涨停没封住，当天收盘卖）")
    add("卖点", "；".join(exits) + "（任一触发即卖；买入当天不能卖）" if exits else "不设卖点，持有到期")
    tiers = " / ".join(str(d) for d in sorted(t["hold_days"]))
    expire = "开盘价" if t["expire_at"] == "open" else "收盘价"
    down = "跌停卖不出顺延到能卖出的那天" if t["defer_on_limit_down"] else "跌停也按能卖出算"
    add("最长持有", f"{tiers} 个交易日分别回测，默认看 {t['default_hold']} 日；到期按{expire}卖出；{down}")
    return lines


def render_text(tactic: dict, *, strict: bool = False) -> list[str]:
    return [f"【{line['section']}】{line['text']}" for line in render(tactic, strict=strict)]
