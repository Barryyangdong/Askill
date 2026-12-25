"""确定性计算库的 **JSON 入口**：stdin 进一个 `{fn, args}`，stdout 出结果。

🔴 为什么需要它：界面此前**自己又抄了一套**估值算法（PE / CAGR / PEG / 消化年数），
   于是产品里有了「两套事实与计算链路」—— `calc/` 里改对了口径，桌面端不会跟着变。
   实测后果：`calc/` 的正式口径是**四情景**消化年数（30 / 25 / 22 / 18 倍锚），
   而界面写死 30 倍出**一个数**，把最乐观的那一档呈现成了既定事实。
   ⇒ 界面改成调这里，公式只有一份。

⚠️ 这里**不写任何新公式**，只做转发。新增计算一律加进 `calc/` 的公式模块（formulas.py / earnings.py）——
   否则"只有一份"这句话立刻又不成立了。

用法（Core 的 runTool 就是这么调的）：
    echo '{"fn":"pe_digestion_scenarios","args":{"pe":30.76,"cagr":59.71}}' | python -m calc.tool
"""

from __future__ import annotations

import json
import inspect
import sys
from typing import Callable, Dict

from calc import earnings, formulas
from calc.display import attach_display
from calc.stdio_utf8 import force_utf8_stdio

# 允许从外部调的函数**白名单**(名字 → 函数)。函数名逐个与公式模块核对过
# （第一版凭印象写了个 `cagr`，实际不存在，真名是 `forward_cagr` / `growth_rate`）。
# 🔴 不做 `getattr(formulas, fn)` 那种开放转发：那等于把本模块的任意属性暴露给调用方，
#    而 formulas 里还有 `_err` / `_num` 这类私有件。要加就往这张表里加，一次一个。
ALLOWED: Dict[str, Callable[..., dict]] = {
    "pe_digestion_scenarios": formulas.pe_digestion_scenarios,
    "pe_digestion_years": formulas.pe_digestion_years,
    "peg": formulas.peg,
    "forward_pe": formulas.forward_pe,
    "forward_cagr": formulas.forward_cagr,
    "growth_rate": formulas.growth_rate,
    "pe_deducted_annualized": formulas.pe_deducted_annualized,
    "pe_ttm_from_parts": formulas.pe_ttm_from_parts,
    "percentile_rank": formulas.percentile_rank,
    "consensus_dispersion": formulas.consensus_dispersion,
    "forward_vs_ttm_judgement": formulas.forward_vs_ttm_judgement,
    "earnings_reaction": earnings.earnings_reaction,
    "earnings_surprise": earnings.earnings_surprise,
}


def _fail(msg: str, **extra: object) -> dict:
    # A valid JSON failure is a tool business result, not a process crash.
    return {"ok": False, "error": msg, **extra}


def handle(req: object) -> dict:
    """一次请求 → 输出对象。命令行入口打成一行 JSON，常驻取数进程直接调。"""
    out = _answer(req)
    json.dumps(out, ensure_ascii=False, allow_nan=False)  # NaN / 无穷不是合法 JSON：在这里报错，不混进常驻进程的应答
    return out


def _answer(req: object) -> dict:
    if not isinstance(req, dict):
        return _fail("入参必须是对象")

    if req.get("catalog"):
        functions = {}
        for name in sorted(ALLOWED):
            func = ALLOWED[name]
            functions[name] = {
                "description": inspect.getdoc(func) or "",
                "parameters": [
                    {"name": p.name, "required": p.default is inspect.Parameter.empty,
                     **({"default": p.default} if p.default is not inspect.Parameter.empty else {})}
                    for p in inspect.signature(func).parameters.values()
                ],
            }
        return {"ok": True, "catalog": sorted(ALLOWED), "functions": functions,
                "request_shape": {"fn": "<catalog name>", "args": {"<parameter name>": "<value>"}}}

    fn = str(req.get("fn") or "")
    if fn not in ALLOWED:
        # 🔴 认不出就报错，**不回落到任何默认函数** —— 悄悄算了别的，
        #    调用方拿到的会是一个看起来正常、其实答非所问的数字。
        return _fail(f"没有这个计算函数:{fn or '(空)'}", available=sorted(ALLOWED))

    args = req.get("args")
    if not isinstance(args, dict):
        return _fail("args 必须是对象")

    try:
        result = ALLOWED[fn](**args)
    except TypeError as exc:  # 参数名 / 个数不对
        return _fail(f"{fn} 的参数不对:{exc}")

    # 附上确定性的 display（界面照抄它，不自己格式化 —— 否则四舍五入口径又会分叉）
    result = attach_display(result)
    return {"ok": True, "fn": fn, "result": result}


def main() -> None:
    # 中文 Windows 的管道默认 GBK，而结果里全是中文（见 stdio_utf8.py）
    force_utf8_stdio()
    raw = sys.stdin.read()
    try:
        out = handle(json.loads(raw) if raw.strip() else {})
    except json.JSONDecodeError as exc:
        out = _fail(f"入参不是合法 JSON:{exc}")
    print(json.dumps(out, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
