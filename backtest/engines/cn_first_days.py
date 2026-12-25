"""当天不设涨跌幅的几种「第一天」：进退市整理期的第一天、恢复上市第一天、重新上市第一天。

战法面板（`tactics/panel.py`）和通用回测（`china_a.py`）用的是这里同一条规则。新股上市头几天另按上市日数判（`china_a._band_for`）。

- 进退市整理期的第一天：沪深 2020-12-31 起、北交所 2021-11-15 开市起不设涨跌幅，第二天起照常。
  例外是仍按原规则走完的那批（新规施行前就暂停上市的等）：整理期 30 个交易日，第一天照样限价。2021 年进整理期的全是，
  2022 年起只剩德奥退（002260）。
- 恢复上市、重新上市的第一天：一直不设。暂停上市从 2020-12-31 起取消，最后一家恢复上市的是盈方微（000670，2022-08-22）。

规则出处和逐只的日期在 `knowledge/market/no-limit-first-days.json`。表里退市整理期那部分是拿盘后包的简称按 `starts_delisting`
认出来的，`scripts/build_no_limit_first_days.py` 重新生成。
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Optional

TABLE_PATH = Path(__file__).resolve().parents[2] / "knowledge" / "market" / "no-limit-first-days.json"
#: 退市整理期第一天不设涨跌幅从哪天起（沪深新规的施行日；北交所 2021-11-15 才开市，开市就是）
DELISTING_FREE_FROM = "2020-12-31"


@lru_cache(maxsize=1)
def _table() -> tuple[frozenset[tuple[str, str]], frozenset[str], str]:
    """（不设涨跌幅的（代码, 日期），退市整理期第一天照样限价的代码，退市整理期收到哪天）。
    文件随程序发布，读不出来就报错，不当成没有。"""
    data = json.loads(TABLE_PATH.read_text(encoding="utf-8"))
    free = {(code, day) for kind in ("delisting", "resumed", "relisted") for code, days in data[kind].items() for day in days}
    return frozenset(free), frozenset(data["limited"]), data["as_of"]


def table_as_of() -> str:
    """对照表里的退市整理期收到哪天。通用回测没有每天的简称，这天以后才进整理期的认不出来。"""
    return _table()[2]


def starts_delisting(name: str, prev_name: Optional[str]) -> bool:
    """按简称认进退市整理期的第一天：上一个有行情的日子不带「退」，这天带「退」（退市卓朗、紫天退）。
    上一个有行情的日子叫什么不知道（None），就说不准是第几天，不认。"""
    return prev_name is not None and "退" in name and "退" not in prev_name


def no_limit_first_day(code: str, day: str, name: str = "", prev_name: Optional[str] = None) -> bool:
    """这天是不是不设涨跌幅的「第一天」。code 是六位代码，day 是 YYYY-MM-DD。

    有当天和上一个有行情的日子的简称就按简称认；没有的（通用回测；面板起点那天就带「退」，或停牌跨过面板起点的）
    只认对照表里写着的日期，表里也没有就按普通涨跌幅算，不猜。
    """
    free, limited, _ = _table()
    if (code, day) in free:
        return True
    return day >= DELISTING_FREE_FROM and code not in limited and starts_delisting(name, prev_name)
