"""战法的 JSON 入口：stdin 读一份请求，stdout 只出一份 JSON（进程契约与 backtest/cli.py 相同）。

    echo '{"action":"indicators"}' | python -m backtest.tactics.cli

    {"ok": true,  "result": {...}}                 做完了
    {"ok": false, "refused": {reason, remedy}}     这个请求不成立（不是出错，是结论）
    {"ok": false, "error": "..."}                  真出错了

动作：indicators / presets / validate / run / panel_status / panel_update / panel_build，
以及模式的 mode_validate / mode_run / mode_book（账本与次日计划）。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

_HERE = Path(__file__).resolve().parent
# 直接跑本文件时 sys.path[0] 是本目录，里面的 ast.py 会顶掉标准库的 ast
sys.path[:] = [p for p in sys.path if p and Path(p).resolve() != _HERE]
sys.path.insert(0, str(_HERE.parent.parent))

from backtest.stdio_utf8 import force_utf8_stdio  # noqa: E402
from backtest.tactics import panel, portfolio  # noqa: E402
from backtest.tactics.ast import catalog, normalize, render, render_text, validate  # noqa: E402
from backtest.tactics.report import Refused, effective_starts, run_backtest  # noqa: E402

ACTIONS = ("indicators", "presets", "validate", "run", "panel_status", "panel_update", "panel_build",
           "mode_validate", "mode_run", "mode_book")


def _public_error(exc: Exception) -> str:
    message = str(exc)
    message = re.sub(r"https?://\S+", "[远程地址]", message)
    message = re.sub(r"(?:[A-Za-z]:[\\/]|/(?:Users|home|tmp|private|var|opt)/)[^\s，；。]+", "[本地路径]", message)
    return message[:1200]


def indicators() -> dict:
    status = panel.status()
    starts = effective_starts(status)
    items = []
    for spec in catalog().values():
        local = starts.get(spec["group"])            # sim = 模拟账户算的，有行情就有；live = 没有历史来源
        effective = max(local, spec["data_start"]) if local and spec["data_start"] else None
        items.append({**spec, "effective_start": effective, "available": effective is not None})
    missing = json.loads((_HERE / "not_in_phase1.json").read_text(encoding="utf-8"))
    return {"indicators": items, "panel": {"first": status["first"], "last": status["last"], "days": status["days"]},
            "not_in_phase1": missing["items"], "side": status.get("columns") or {},
            "note": "effective_start 是本机实际从哪天起有这个指标；回测区间早于它的那些交易日，用到它的条件按缺数据处理并列在报告的 rejected_conditions 里"}


def presets() -> dict:
    data = json.loads((_HERE / "presets.json").read_text(encoding="utf-8"))
    out = []
    for item in data["presets"]:
        errors = validate(item["tactic"])
        out.append({**item, "valid": not errors, "rules_text": render_text(item["tactic"]) if not errors else []})
    return {"note": data["note"], "presets": out}


def handle(req: Any) -> dict:
    if not isinstance(req, dict):
        return {"ok": False, "error": "请求必须是一个 JSON 对象"}
    action = req.get("action")
    if action not in ACTIONS:
        return {"ok": False, "error": f"没有这个动作：{action!r}（可用：{'、'.join(ACTIONS)}）"}
    try:
        if action == "indicators":
            return {"ok": True, "result": indicators()}
        if action == "presets":
            return {"ok": True, "result": presets()}
        if action == "validate":
            errors = validate(req.get("tactic"))
            if errors:
                return {"ok": True, "result": {"valid": False, "errors": errors, "rules": [], "rules_text": []}}
            tactic = req["tactic"]
            return {"ok": True, "result": {"valid": True, "errors": [], "rules": render(tactic),
                                           "rules_text": render_text(tactic), "tactic": normalize(tactic)}}
        if action == "run":
            return {"ok": True, "result": run_backtest(req)}
        if action == "mode_validate":
            errors = portfolio.validate_mode(req.get("mode"))
            if errors:
                return {"ok": True, "result": {"valid": False, "errors": errors, "rules": [], "rules_text": []}}
            mode = portfolio.normalize_mode(req["mode"])
            return {"ok": True, "result": {"valid": True, "errors": [], "rules": portfolio.render_mode(mode),
                                           "rules_text": portfolio.render_mode_text(mode), "mode": mode,
                                           "statement": portfolio.STATEMENT}}
        if action == "mode_run":
            return {"ok": True, "result": portfolio.run_mode(req)}
        if action == "mode_book":
            return {"ok": True, "result": portfolio.mode_book(req)}
        if action == "panel_status":
            return {"ok": True, "result": panel.status()}
        if action == "panel_update":
            return {"ok": True, "result": panel.update()}
        return {"ok": True, "result": panel.build(str(req.get("start") or ""), str(req.get("end") or ""))}
    except Refused as exc:
        return {"ok": False, "refused": {"reason": exc.reason, "remedy": exc.remedy}}
    except panel.PanelBusy as exc:
        return {"ok": False, "refused": {"reason": str(exc), "remedy": "面板一次只能有一个任务在写；等它结束后再点一次"}}
    except panel.PanelError as exc:
        return {"ok": False, "refused": {"reason": str(exc), "remedy": "检查日期，或先回补一段历史行情"}}
    except (ValueError, TypeError, OSError) as exc:
        return {"ok": False, "error": _public_error(exc)}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"战法回测内部执行失败（{type(exc).__name__}），本次没有生成有效结果。"}


def main() -> None:
    force_utf8_stdio()
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        print(json.dumps({"ok": False, "error": "stdin 不是合法 JSON"}, ensure_ascii=False))
        return
    print(json.dumps(handle(req), ensure_ascii=False))


if __name__ == "__main__":
    main()
