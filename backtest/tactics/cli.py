"""战法的 JSON 入口：stdin 读一份请求，stdout 只出一份 JSON（进程契约与 backtest/cli.py 相同）。

    echo '{"action":"indicators"}' | python -m backtest.tactics.cli

    {"ok": true,  "result": {...}}                 做完了
    {"ok": false, "refused": {reason, remedy}}     这个请求不成立（不是出错，是结论）
    {"ok": false, "error": "..."}                  真出错了

动作：indicators / presets / validate / run / today（今日入选）/ panel_status / panel_update / panel_build，
模式的 mode_validate / mode_run / mode_book（账本与次日计划），
open_gate（开仓管理读数：情绪指数、多空日、开仓打分、绝对规则），side_status（旁路数据回补到哪了）。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any, Callable

_HERE = Path(__file__).resolve().parent
# 直接跑本文件时 sys.path[0] 是本目录，里面的 ast.py 会顶掉标准库的 ast
sys.path[:] = [p for p in sys.path if p and Path(p).resolve() != _HERE]
sys.path.insert(0, str(_HERE.parent.parent))

from backtest.stdio_utf8 import force_utf8_stdio  # noqa: E402
from backtest.tactics import columnar, extras, gate, lab, panel, portfolio  # noqa: E402
from backtest.tactics.sources import backfill as side_backfill  # noqa: E402
from backtest.tactics.ast import catalog, condition_text, normalize, render, render_text, validate  # noqa: E402
from backtest.tactics.report import Refused, effective_starts, run_backtest  # noqa: E402
from backtest.tactics.today import today_picks  # noqa: E402

ACTIONS = ("indicators", "presets", "validate", "render", "run", "today", "panel_status", "panel_update", "panel_build",
           "mode_validate", "mode_run", "mode_book", "open_gate", "side_status", "preview", "ablate", "replay_until")
SESSIONS = {"early": "早盘（10:30 定格的读数）", "late": "尾盘（14:30 定格的读数）", "close": "收盘"}


def open_gate(req: dict) -> dict:
    """开仓管理读数。请求：{date?（默认面板最后一天）, readings?（直接给大盘层读数，盯盘页盘中用）, config?, session?}。
    config 的结构和模式里的 open_gate 相同；不给就用默认权重和阈值。"""
    config = req.get("config")
    if isinstance(config, dict) and isinstance(config.get("open_gate"), dict):
        config = config["open_gate"]                       # 也接受直接传整个模式
    errors = gate.validate_config(config, "config")
    if errors:
        raise Refused("开仓判定配置没有通过校验：" + "；".join(f"{e['path']} {e['message']}" for e in errors[:5]), "按提示改好再算")
    session = req.get("session", "close")
    if session not in SESSIONS:
        raise Refused("session 只能是 early（早盘）、late（尾盘）或 close（收盘）", "检查 session")
    readings = req.get("readings")
    day = None
    if readings is None:
        if session != "close":
            raise Refused("面板里只有收盘后的读数；早盘、尾盘的判定要把那一刻定格的大盘读数放在 readings 里传进来",
                          "传 readings，或把 session 改成 close")
        days = panel.ready_days()
        if not days:
            raise Refused("本机还没有算好的面板", "先回补行情")
        day = str(req.get("date") or days[-1])
        if day not in days:
            raise Refused(f"面板里没有 {day} 这一天（能用的是 {days[0]} 至 {days[-1]}）", "换一个交易日")
        readings = panel.read_day(day).get("market") or {}
    elif not isinstance(readings, dict):
        raise Refused("readings 必须是 {指标 id: 数值} 的对象", "检查 readings")
    out = gate.evaluate(readings, config, session)
    used = sorted({i["ind"] for block in ("emotion", "score") for i in gate.merged(config)[block]["items"]} |
                  {r["ind"] for r in gate.merged(config)["long_short"]["criteria"]} | {r["ind"] for r in gate.merged(config)["rules"]})
    return {**out, "date": day, "session_label": SESSIONS[session], "source": "panel" if day else "request",
            "readings": {k: readings.get(k) for k in used if k != "emotion_index"}, "config": gate.merged(config),
            "enforce_note": "enforce 只在模式回测和模拟账本里生效：高风险时下一个交易日不开新仓；这个动作只算读数",
            "note": "早盘、尾盘和收盘用的是同一套公式，区别只在读数取自哪一刻；多空日的判据、打分的分项和权重都在 config 里，可以改"}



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
        out.append({**item, "valid": not errors, "rules_text": render_text(item["tactic"]) if not errors else [],
                    "strict_rules_text": render_text(item["tactic"], strict=True) if not errors else []})
    templates = []
    for item in data.get("buy_group_templates", []):
        probe = {"name": "模板", "stock": {"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True}]},
                 "buy_groups": [item["group"]]}
        errors = validate(probe)
        templates.append({**item, "valid": not errors,
                          "text": "；".join(condition_text(c) for c in item["group"]["items"]) if not errors else ""})
    # 开仓判定的默认配置：模式编辑器打开「开仓判定」时拿它当起点，权重、阈值不在页面上另抄一份
    return {"note": data["note"], "presets": out, "buy_group_templates": templates,
            "open_gate_default": gate.merged(None)}


RENDER_MAX = 500


def render_many(tactics: Any) -> dict:
    """按现在的写法重新渲染一批已存战法的规则文字（规则文字的写法改了以后，服务端拿它刷新已存版本和旧报告）。
    每条各自校验；没通过的给 valid: false、哪里要改（problems）和空规则，不挡其余几条。"""
    if not isinstance(tactics, list) or len(tactics) > RENDER_MAX:
        raise Refused(f"tactics 要是一个列表，最多 {RENDER_MAX} 条", "分批再传")
    items = []
    for t in tactics:
        errors = validate(t)
        if errors:
            items.append({"valid": False, "problems": [e["message"] for e in errors], "rules": [], "rules_text": []})
        else:
            items.append({"valid": True, "rules": render(t), "rules_text": render_text(t),
                          "strict_rules_text": render_text(t, strict=True)})
    return {"items": items}


EXTRA_ACTIONS: dict[str, Callable[[dict], dict]] = {"run": run_backtest, "preview": lab.preview, "ablate": lab.ablate, "today": today_picks, "mode_run": portfolio.run_mode, "mode_book": portfolio.mode_book}


def _with_columnar(result: dict) -> dict:
    """面板写完顺手把列式文件补到最新，回测就不用等。补不成不算面板更新失败：下一次回测发现旧了会自己补，补不了会报出原因。"""
    try:
        result["columnar"] = columnar.sync()
    except Exception as exc:  # noqa: BLE001
        result["columnar"] = {"ok": False, "reason": f"{type(exc).__name__}: {exc}"}
    return result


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
                                           "rules_text": render_text(tactic), "strict_rules_text": render_text(tactic, strict=True),
                                           "tactic": normalize(tactic)}}
        if action == "render":
            return {"ok": True, "result": render_many(req.get("tactics"))}
        if action == "replay_until":
            return {"ok": True, "result": lab.replay(req)}
        if action in EXTRA_ACTIONS:
            # 自选、指数成分、市盈率 / 市净率不在面板里：按规则里用到的装好（extras.py），算完就卸
            with extras.use(extras.load(req)):
                return {"ok": True, "result": EXTRA_ACTIONS[action](req)}
        if action == "mode_validate":
            errors = portfolio.validate_mode(req.get("mode"))
            if errors:
                return {"ok": True, "result": {"valid": False, "errors": errors, "rules": [], "rules_text": []}}
            mode = portfolio.normalize_mode(req["mode"])
            return {"ok": True, "result": {"valid": True, "errors": [], "rules": portfolio.render_mode(mode),
                                           "rules_text": portfolio.render_mode_text(mode), "mode": mode,
                                           "statement": portfolio.STATEMENT}}
        if action == "open_gate":
            return {"ok": True, "result": open_gate(req)}
        if action == "side_status":
            return {"ok": True, "result": side_backfill.status()}
        if action == "panel_status":
            return {"ok": True, "result": panel.status()}
        if action == "panel_update":
            # 只算增量：派生口径版本变了时一天都不往后算（新旧口径不混），等 21:00 夜间补齐整条重算（backfill rederive）；
            # 状态里的 rederive_due 写着从哪天起
            return {"ok": True, "result": _with_columnar(panel.update(incremental=True))}
        return {"ok": True, "result": _with_columnar(panel.build(str(req.get("start") or ""), str(req.get("end") or "")))}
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
    # 批量成交和逐日估值可占数十 MB。流式写紧凑 JSON，不截断明细或降低数值精度。
    json.dump(handle(req), sys.stdout, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
