"""开仓管理读数：情绪指数（0–100，五档）、多空日判定、开仓打分、绝对规则。纯函数，不联网、不经模型。

全部是「把已经发生的读数按固定公式折成分数」的分析框架，不是买卖建议，也不预测以后。公式、锚点和权重见 CONTRACT.md 第 9 节；
都可以在模式的 `open_gate` 里改。面板里存的 emotion_index / market_mood / long_short_day / open_score / open_risk 用的是这里的默认配置。
"""
from __future__ import annotations

import copy
from typing import Any, Optional

STATEMENT = "这是按固定公式把当日读数折算成的分数和档位，只描述已经发生的盘面，不构成投资建议，也不预测以后"
MOODS = [("ice", "冰点"), ("cold", "低迷"), ("neutral", "中性"), ("warm", "活跃"), ("hot", "高潮")]
VERDICTS = {"long": "多头日", "short": "空头日", "neutral": "中性日"}
RISKS = {"low": "低", "mid": "中", "high": "高"}
LABELS = {
    "zt_count": "涨停家数", "zb_rate": "炸板率", "promote_rate": "连板晋级率", "zt_premium": "昨日涨停溢价",
    "up_ratio": "上涨占比", "dt_count": "跌停家数", "sh_index_pct": "上证指数涨跌幅", "emotion_index": "情绪指数",
    "main_zt_count": "主线题材涨停家数", "main_dt_count": "主线题材跌停家数", "sh_ma20_dist": "上证收盘距 20 日均线",
    "leader_dt_count": "龙头跌停只数", "prev_top_dt": "昨日最高板今日跌停", "zb_premium": "昨日炸板溢价",
    "max_lb": "最高连板", "amount_chg_pct": "成交额较前一日变化", "bull_bear_strength": "多空强度",
    "above_vwap_ratio": "均价之上占比",
}
# 读数单位，和指标目录同名指标一致；目录里没有的几项（主线题材涨跌停家数、上证距 20 日均线）只在这里。页面按它格式化原始读数
UNITS = {
    "zt_count": "家", "zb_rate": "%", "promote_rate": "%", "zt_premium": "%", "up_ratio": "%", "dt_count": "家",
    "sh_index_pct": "%", "emotion_index": "分", "main_zt_count": "家", "main_dt_count": "家", "sh_ma20_dist": "%",
    "leader_dt_count": "只", "prev_top_dt": "", "zb_premium": "%", "max_lb": "板", "amount_chg_pct": "%",
    "bull_bear_strength": "", "above_vwap_ratio": "%",
}
OPS = (">=", "<=", ">", "<", "is")
DEFAULT: dict[str, Any] = {
    "emotion": {
        "items": [
            {"ind": "zt_count", "lo": 20, "hi": 100, "weight": 20},
            {"ind": "zb_rate", "lo": 50, "hi": 15, "weight": 15},
            {"ind": "promote_rate", "lo": 10, "hi": 50, "weight": 15},
            {"ind": "zt_premium", "lo": -3, "hi": 4, "weight": 20},
            {"ind": "up_ratio", "lo": 20, "hi": 75, "weight": 15},
            {"ind": "dt_count", "lo": 30, "hi": 2, "weight": 15},
        ],
        "tiers": [20, 40, 60, 80],
    },
    "long_short": {
        "criteria": [
            {"ind": "sh_index_pct", "op": ">=", "value": 0},
            {"ind": "up_ratio", "op": ">=", "value": 50},
            {"ind": "zt_premium", "op": ">=", "value": 0},
            {"ind": "zb_rate", "op": "<=", "value": 35},
            {"ind": "promote_rate", "op": ">=", "value": 25},
        ],
        "long_min": 4, "short_max": 1,
    },
    "score": {
        "items": [
            {"ind": "emotion_index", "lo": 0, "hi": 100, "weight": 40},
            {"ind": "promote_rate", "lo": 10, "hi": 50, "weight": 15},
            {"ind": "zt_premium", "lo": -3, "hi": 4, "weight": 15},
            {"ind": "main_zt_count", "lo": 3, "hi": 10, "weight": 15},
            {"ind": "sh_ma20_dist", "lo": -3, "hi": 3, "weight": 15},
        ],
    },
    "rules": [
        {"ind": "main_dt_count", "op": ">=", "value": 2},
        {"ind": "leader_dt_count", "op": ">=", "value": 2},
        {"ind": "prev_top_dt", "op": "is", "value": True},
    ],
    "risk": {"low_min": 65, "high_max": 35},
    "enforce": False,
}
MIN_WEIGHT_SHARE = 0.5      # 有数的分项权重不到一半，就不出分


def _num(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value and abs(value) < 1e12


def validate_config(config: Any, path: str = "open_gate") -> list[dict]:
    errors: list[dict] = []

    def err(where: str, message: str) -> None:
        errors.append({"path": f"{path}.{where}" if where else path, "message": message})

    if config is None:
        return errors
    if not isinstance(config, dict):
        return [{"path": path, "message": "开仓判定配置必须是对象"}]
    for key in config:
        if key not in DEFAULT:
            err(key, f"不认识的字段「{key}」")
    for block in ("emotion", "score"):
        part = config.get(block)
        if part is None:
            continue
        items = part.get("items") if isinstance(part, dict) else None
        if not isinstance(items, list) or not 1 <= len(items) <= 12:
            err(f"{block}.items", "打分项必须是 1 到 12 条的数组")
            continue
        for i, item in enumerate(items):
            ok = isinstance(item, dict) and isinstance(item.get("ind"), str) and all(_num(item.get(k)) for k in ("lo", "hi", "weight"))
            if not ok:
                err(f"{block}.items[{i}]", "每一项要有 ind、lo（0 分的读数）、hi（100 分的读数）、weight（权重）")
            elif item["lo"] == item["hi"] or item["weight"] <= 0:
                err(f"{block}.items[{i}]", "lo 和 hi 不能相等，权重必须大于 0")
        if block == "emotion" and "tiers" in part:
            tiers = part["tiers"]
            if not (isinstance(tiers, list) and len(tiers) == 4 and all(_num(t) for t in tiers) and tiers == sorted(tiers)
                    and 0 < tiers[0] and tiers[3] < 100):
                err("emotion.tiers", "五档的四个分界必须是 0 到 100 之间从小到大的四个数")
    part = config.get("long_short")
    if part is not None:
        criteria = part.get("criteria") if isinstance(part, dict) else None
        if not isinstance(criteria, list) or not 1 <= len(criteria) <= 12:
            err("long_short.criteria", "多空判据必须是 1 到 12 条的数组")
        else:
            _check_rules(criteria, "long_short.criteria", err)
            n = len(criteria)
            long_min, short_max = part.get("long_min", n), part.get("short_max", 0)
            if not (isinstance(long_min, int) and isinstance(short_max, int) and 0 <= short_max < long_min <= n):
                err("long_short", "要满足 0 ≤ short_max < long_min ≤ 判据条数")
    rules = config.get("rules")
    if rules is not None:
        if not isinstance(rules, list) or len(rules) > 12:
            err("rules", "绝对规则必须是最多 12 条的数组")
        else:
            _check_rules(rules, "rules", err)
    risk = config.get("risk")
    if risk is not None and not (isinstance(risk, dict) and _num(risk.get("low_min")) and _num(risk.get("high_max"))
                                 and risk["high_max"] < risk["low_min"]):
        err("risk", "要给 low_min 和 high_max 两个分数，且 high_max 小于 low_min")
    if "enforce" in config and not isinstance(config["enforce"], bool):
        err("enforce", "必须是 true 或 false")
    return errors


def _check_rules(rules: list, where: str, err: Any) -> None:
    for i, rule in enumerate(rules):
        if not (isinstance(rule, dict) and isinstance(rule.get("ind"), str) and rule.get("op") in OPS):
            err(f"{where}[{i}]", "每一条要有 ind、op（>= <= > < is）和 value")
        elif rule["op"] == "is" and not isinstance(rule.get("value"), bool):
            err(f"{where}[{i}].value", "用 is 时 value 必须是 true 或 false")
        elif rule["op"] != "is" and not _num(rule.get("value")):
            err(f"{where}[{i}].value", "value 必须是数字")


def merged(config: Optional[dict]) -> dict:
    out = copy.deepcopy(DEFAULT)
    for key, value in (config or {}).items():
        out[key] = {**out[key], **copy.deepcopy(value)} if isinstance(out.get(key), dict) and isinstance(value, dict) else copy.deepcopy(value)
    return out


def _label(ind: str) -> str:
    return LABELS.get(ind, ind)


def _unit(ind: str) -> str:
    return UNITS.get(ind, "")


def scale(value: Any, lo: float, hi: float) -> Optional[float]:
    """读数线性折成 0–100 分：lo 是 0 分、hi 是 100 分（lo 大于 hi 表示越小越好），两头截断。"""
    if not _num(value):
        return None
    return max(0.0, min(100.0, (float(value) - lo) / (hi - lo) * 100))


def weighted(items: list[dict], readings: dict) -> tuple[Optional[float], list[dict]]:
    detail: list[dict] = []
    total = have = acc = 0.0
    for item in items:
        raw = readings.get(item["ind"])
        score = scale(raw, float(item["lo"]), float(item["hi"]))
        total += float(item["weight"])
        if score is not None:
            have += float(item["weight"])
            acc += score * float(item["weight"])
        detail.append({"ind": item["ind"], "label": _label(item["ind"]), "unit": _unit(item["ind"]), "raw": raw if _num(raw) else None,
                       "zero_at": item["lo"], "full_at": item["hi"], "weight": item["weight"],
                       "score": None if score is None else round(score, 1), "missing": score is None})
    if total <= 0 or have / total < MIN_WEIGHT_SHARE:
        return None, detail
    return round(acc / have, 1), detail


def _test(raw: Any, op: str, value: Any) -> Optional[bool]:
    if op == "is":
        return None if not isinstance(raw, bool) else raw is value
    if not _num(raw):
        return None
    return {">=": raw >= value, "<=": raw <= value, ">": raw > value, "<": raw < value}[op]


def _rule_text(rule: dict) -> str:
    if rule.get("text"):
        return str(rule["text"])
    if rule["op"] == "is":
        return f"{_label(rule['ind'])}：{'是' if rule['value'] else '否'}"
    unit = _unit(rule["ind"])
    value = f"{rule['value']:g}{unit if unit in ('%', '') else ' ' + unit}"
    return f"{_label(rule['ind'])} {({'>=': '≥', '<=': '≤'}).get(rule['op'], rule['op'])} {value}"


def mood_of(index: Optional[float], tiers: list[float]) -> Optional[str]:
    if index is None:
        return None
    return MOODS[sum(1 for t in tiers if index >= t)][0]


def evaluate(readings: dict, config: Optional[dict] = None, session: str = "close") -> dict:
    """readings：大盘层读数（面板当日的 market，或盯盘页在 10:30 / 14:30 定格的同名读数）。"""
    cfg = merged(config)
    emotion, emotion_items = weighted(cfg["emotion"]["items"], readings)
    mood = mood_of(emotion, cfg["emotion"]["tiers"])
    criteria = []
    met = unknown = 0
    for rule in cfg["long_short"]["criteria"]:
        raw = readings.get(rule["ind"])
        hit = _test(raw, rule["op"], rule["value"])
        met += hit is True
        unknown += hit is None
        criteria.append({"ind": rule["ind"], "text": _rule_text(rule), "unit": _unit(rule["ind"]), "raw": raw if _num(raw) or isinstance(raw, bool) else None,
                         "met": hit})
    n = len(criteria)
    verdict: Optional[str]
    if met >= cfg["long_short"]["long_min"]:
        verdict = "long"
    elif met + unknown <= cfg["long_short"]["short_max"]:
        verdict = "short"
    elif unknown and (met + unknown >= cfg["long_short"]["long_min"] or met <= cfg["long_short"]["short_max"]):
        verdict = None                                    # 缺的判据足以改变结论
    else:
        verdict = "neutral"
    with_emotion = {**readings, "emotion_index": emotion}
    score, score_items = weighted(cfg["score"]["items"], with_emotion)
    rules = []
    blocked = False
    for rule in cfg["rules"]:
        raw = readings.get(rule["ind"])
        hit = _test(raw, rule["op"], rule["value"])
        blocked = blocked or hit is True
        rules.append({"ind": rule["ind"], "text": _rule_text(rule), "unit": _unit(rule["ind"]), "raw": raw if _num(raw) or isinstance(raw, bool) else None,
                      "hit": hit})
    unresolved = any(r["hit"] is None for r in rules)
    if unresolved:
        score = None  # 必要约束未核验，不能让剩余分项看起来像完整评分
    risk: Optional[str]
    if blocked:
        risk = "high"
    elif score is None:
        risk = None
    else:
        risk = "low" if score >= cfg["risk"]["low_min"] else "high" if score <= cfg["risk"]["high_max"] else "mid"
    return {
        "session": session,
        "emotion": {"index": emotion, "tier": mood, "tier_label": dict(MOODS).get(mood or ""), "tiers": cfg["emotion"]["tiers"],
                    "tier_labels": [label for _id, label in MOODS], "items": emotion_items},
        "long_short": {"verdict": verdict, "label": VERDICTS.get(verdict or ""), "met": met, "unknown": unknown, "total": n,
                       "long_min": cfg["long_short"]["long_min"], "short_max": cfg["long_short"]["short_max"],
                       "criteria": criteria},
        "score": {"value": score, "items": score_items},
        "rules": rules, "blocked": blocked, "unknown": unresolved,
        "blocked_text": "绝对规则触发：" + "；".join(r["text"] for r in rules if r["hit"]) if blocked else
                        "绝对规则缺数据，未核验" if unresolved else None,
        "risk": risk, "risk_label": RISKS.get(risk or "", "未核验"),
        "statement": STATEMENT,
    }


def summary(readings: dict) -> dict:
    """面板里存的五个读数（默认配置）。"""
    out = evaluate(readings)
    return {"emotion_index": out["emotion"]["index"], "market_mood": out["emotion"]["tier"],
            "long_short_day": out["long_short"]["verdict"], "open_score": out["score"]["value"], "open_risk": out["risk"]}
