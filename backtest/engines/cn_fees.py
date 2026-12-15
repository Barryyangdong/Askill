"""两种 A 股引擎共用的按日费率。读取税费不需要加载完整的行情分析依赖。"""
from __future__ import annotations

import json
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Optional

FEE_SCHEDULE_PATH = Path(__file__).resolve().parents[2] / "datasources" / "cn_equity_fees.json"


@lru_cache(maxsize=1)
def _fee_schedule() -> dict:
    return json.loads(FEE_SCHEDULE_PATH.read_text(encoding="utf-8"))


def _rule_on(schedule: list, day: Optional[date]) -> dict:
    """生效日不晚于 day 的最后一条;早于第一条按第一条(表里写明未建模);没日期按最新一条。"""
    if day is None:
        return schedule[-1]
    hit = schedule[0]
    for rule in schedule:
        if date.fromisoformat(rule["since"]) <= day:
            hit = rule
    return hit


def fee_rates_on(day: Optional[date]) -> dict:
    """某个成交日的法定税费率(印花税买 / 卖、过户费),来自 datasources/cn_equity_fees.json。"""
    table = _fee_schedule()
    stamp = _rule_on(table["stamp_tax"]["schedule"], day)
    transfer = _rule_on(table["transfer_fee"]["schedule"], day)
    return {"stamp_tax_buy": float(stamp["buy"]), "stamp_tax_sell": float(stamp["sell"]),
            "transfer_fee": float(transfer["sell"])}
