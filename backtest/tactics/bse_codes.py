"""北交所老代码 → 现在的代码。

2024-04-22 以前上市的 248 家原来用 43 / 83 / 87 开头的代码，2025-05-06 先换了 6 家、2025-10-09 换完其余，都改成 920 开头。
通达信盘后包里换代码以前的日子仍是老代码；东财、腾讯把更早的历史也改成了新代码。按各自的代码存，同一只股票就断成两截：
连板数、上市天数、近 250 日涨停次数从头数，换代码以前的龙虎榜一只都对不上，跨过那天的持仓再也等不到行情。

所以面板里一律存现在的代码（`panel.derive_day` 进门就换），用户带来的代码（自选、单股反查、回放）查面板以前也先过这里。
对照表是交易所公布的，只有 `knowledge/market/bse-code-map.json` 一份；服务端按代码查面板的地方读同一份
（`orchestrator/src/finance/bse_codes.ts`）。不按后三位推：有 26 家后三位撞号，改了第四位。
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

CODE_MAP_PATH = Path(__file__).resolve().parents[2] / "knowledge" / "market" / "bse-code-map.json"


@lru_cache(maxsize=1)
def _table() -> dict[str, str]:
    """文件随程序发布，读不出来就报错：当作没有对照，历史会悄悄断回两截。"""
    switched = json.loads(CODE_MAP_PATH.read_text(encoding="utf-8"))["switched"]
    return {old: new for pairs in switched.values() for old, new in pairs.items()}


def current_code(code: str) -> str:
    """现在的代码；不是北交所老代码的原样返回。"""
    return _table().get(code, code)
