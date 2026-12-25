"""战法 AST 校验的错误信息、规则文字渲染、指标目录与预设、CLI 进程契约。不联网。"""
from __future__ import annotations

import json
import os
import subprocess
import sys

from backtest.tests.test_tactics_support import ROOT, tactic
from backtest.tactics import cli, gate
from backtest.tactics.ast import catalog, normalize, render, render_text, validate


def messages(t) -> list[str]:
    return [e["message"] for e in validate(t)]


def paths(t) -> list[str]:
    return [e["path"] for e in validate(t)]


def test_valid_tactic_passes_and_defaults_fill_in():
    assert validate(tactic()) == []
    minimal = {"name": "最小", "stock": {"items": [{"ind": "zt", "op": "is", "value": True}]}}
    assert validate(minimal) == []
    n = normalize(minimal)
    assert n["fill"] == {"at": "open", "skip_limit_open": True, "defer_days": 0} and n["hold_days"] == [1, 3, 5, 10]
    assert n["default_hold"] == 10 and n["stock"]["mode"] == "all" and n["stock"]["items"][0]["offset"] == 0
    assert "offset" not in minimal["stock"]["items"][0]                   # 不改传入的对象


def test_structure_errors_are_chinese_and_located():
    assert messages("x") == ["战法必须是一个 JSON 对象"]
    assert "战法名称不能为空" in messages(tactic(name=" "))
    assert "选股范围只能是 stock（独立个股）或 theme（看题材）" in messages(tactic(scope="all"))
    assert "不认识的字段「foo」" in messages({**tactic(), "foo": 1})
    assert any("至少要有一条择股或择题材条件" in m for m in messages(tactic(stock={"mode": "all", "items": []})))
    eleven = [{"ind": "zt", "op": "is", "value": True}] * 11
    assert "择股最多 10 条条件，现在有 11 条" in messages(tactic(stock={"mode": "all", "items": eleven}))
    theme = {"mode": "all", "items": [{"ind": "theme_zt_count", "op": ">=", "value": 3}]}
    assert any("选股范围是「独立个股」时不能填择题材条件" in m for m in messages(tactic(theme=theme)))
    assert validate(tactic(scope="theme", theme=theme)) == []


def test_condition_errors():
    def one(cond: dict, block: str = "stock") -> list[dict]:
        return validate(tactic(**{block: {"mode": "all", "items": [cond]}})) if block != "stock" else \
            validate(tactic(stock={"mode": "all", "items": [cond]}))

    assert "没有「量比」这个指标" in one({"ind": "量比", "op": ">=", "value": 1})[0]["message"]
    err = one({"ind": "zt", "op": ">=", "value": 1})[0]
    assert err["path"] == "stock.items[0].op" and "「收盘涨停」不支持比较符 '>='" in err["message"]
    assert one({"ind": "zt", "op": "is", "value": 1})[0]["message"] == "「收盘涨停」的值必须是 true 或 false"
    assert one({"ind": "pct", "op": ">=", "value": "5"})[0]["message"] == "「涨跌幅」的值必须是数字"
    assert "必须是 [下限, 上限] 两个数" in one({"ind": "pct", "op": "between", "value": [1]})[0]["message"]
    assert "下限 5 大于上限 1" in one({"ind": "pct", "op": "between", "value": [5, 1]})[0]["message"]
    assert "只能取：main、gem、star、bse" in one({"ind": "board", "op": "in", "value": ["主板"]})[0]["message"]
    assert "日偏移只能是" in one({"ind": "pct", "op": ">=", "value": 1, "offset": -3})[0]["message"]
    assert "「板块」不支持日偏移" in one({"ind": "board", "op": "is", "value": "main", "offset": -1})[0]["message"]
    assert "要填参数 N（2 到 60）" in one({"ind": "ret_n", "op": ">=", "value": 1})[0]["message"]
    assert "参数 N 必须是 2 到 60 的整数" in one({"ind": "ret_n", "op": ">=", "value": 1, "param": 99})[0]["message"]
    assert "「涨跌幅」没有参数 N" in one({"ind": "pct", "op": ">=", "value": 1, "param": 5})[0]["message"]
    assert "是大盘层，可以放在择时和自定义卖出条件里" in one({"ind": "zt_count", "op": ">=", "value": 30})[0]["message"]
    wrong = validate(tactic(timing={"mode": "all", "items": [{"ind": "pct", "op": ">=", "value": 1}]}))
    assert wrong[0]["path"] == "timing.items[0].ind" and "个股层" in wrong[0]["message"]
    assert "股票池" not in "".join(messages(tactic(pool_exclude=[{"ind": "st", "op": "is", "value": True}])))
    assert "是大盘层" in messages(tactic(pool_exclude=[{"ind": "zt_count", "op": ">=", "value": 1}]))[0]


def test_rank_fill_exit_hold_errors():
    assert "排序依据必须是个股层的数值指标" in messages(tactic(rank={"by": "zt", "top": 5}))
    assert "每天取前几只必须是 1 到 50 的整数" in messages(tactic(rank={"by": "amount", "top": 0}))
    assert "排序方向只能是" in messages(tactic(rank={"by": "amount", "dir": "up", "top": 5}))[0]
    assert "要填参数 N" in messages(tactic(rank={"by": "ret_n", "top": 5}))[0]
    assert validate(tactic(rank={"by": "ret_n", "param": 5, "top": 5})) == []
    assert "买入时点只能是" in messages(tactic(fill={"at": "noon"}))[0]
    assert "买不进顺延天数必须是 0 到 5 的整数" in messages(tactic(fill={"at": "open", "defer_days": 9}))
    assert "不认识的卖点类型 'vwap_break'" in messages(tactic(exits=[{"type": "vwap_break"}]))[0]
    assert "「止损」的百分比必须大于 0、不超过 50" in messages(tactic(exits=[{"type": "stop_loss", "pct": 0}]))
    dup = [{"type": "stop_loss", "pct": 5}, {"type": "stop_loss", "pct": 7}]
    assert "卖点「止损」重复了" in messages(tactic(exits=dup))
    assert "断板卖出只能是" in messages(tactic(exits=[{"type": "board_break", "when": "later"}]))[0]
    assert "每一档必须是 1 到 60 的整数（交易日）" in messages(tactic(hold_days=[1, 99], default_hold=1))
    assert "最长持有的档位不能重复" in messages(tactic(hold_days=[1, 1], default_hold=1))
    assert "默认持有天数必须是 hold_days 里的一档" in messages(tactic(hold_days=[1, 3], default_hold=5))
    assert paths(tactic(expire_at="noon")) == ["expire_at"]


def test_render_rule_text():
    t = tactic(
        scope="theme",
        pool_exclude=[{"ind": "st", "op": "is", "value": True}, {"ind": "list_days", "op": "<", "value": 60},
                      {"ind": "board", "op": "in", "value": ["bse", "star"]}],
        timing={"mode": "any", "items": [{"ind": "zt_count", "op": ">=", "value": 30},
                                         {"ind": "zb_rate", "op": "<=", "value": 35.5, "offset": -1}]},
        theme={"mode": "all", "items": [{"ind": "theme_zt_count", "op": ">=", "value": 5}]},
        stock={"mode": "all", "items": [{"ind": "lb", "op": "between", "value": [2, 2]},
                                        {"ind": "ret_n", "op": "between", "value": [5, 30], "param": 10},
                                        {"ind": "first_seal", "op": "<=", "value": 1000},
                                        {"ind": "reason_tag", "op": "not_in", "value": ["ST板块"]},
                                        {"ind": "yz", "op": "is", "value": False, "offset": -2}]},
        rank={"by": "ret_n", "param": 5, "dir": "asc", "top": 3, "skip_prev_selected": True},
        fill={"at": "open", "skip_limit_open": True, "defer_days": 2},
        exits=[{"type": "board_break", "when": "observe"}, {"type": "stop_loss", "pct": 7},
               {"type": "take_profit", "pct": 12.5}, {"type": "trailing", "pct": 6}, {"type": "limit_broken"}],
        hold_days=[1, 3, 5, 10], default_hold=5, expire_at="open", defer_on_limit_down=True)
    assert validate(t) == []
    assert render_text(t) == [
        "【选股范围】看题材（题材 = 板块成分快照里的概念和行业；没有快照的日子退回涨停原因里的题材词）",
        "【股票池】满足任一条即剔除：是否 ST：是；上市交易日数 < 60 日；板块 属于 北交所、科创板",
        "【择时】（任一满足）涨停家数 ≥ 30 家；上个交易日（T−1）炸板率 ≤ 35.5%",
        "【择题材】（全部满足）题材涨停家数 ≥ 5 家",
        "【择股】（全部满足）连板数 = 2 板；近 10 日涨幅 介于 5% 到 30%；首封时间 ≤ 10:00；涨停原因题材 不属于 ST板块；"
        "上上个交易日（T−2）一字涨停：否",
        "【每天取前几只】先去掉前一交易日曾达标的，再按「近 5 日涨幅」从小到大取前 3 只（同值按代码顺序）",
        "【回测成交】收盘后选股，下个交易日（T+1）开盘价买入；开盘即涨停视为买不进；买不进或停牌最多顺延 2 个交易日",
        "【卖点】断板卖出（收盘没涨停，观察到次日开盘卖）；止损 7%（相对买入价）；止盈 12.5%（相对买入价）；"
        "移动止损 6%（从买入后最高价回落）；炸板卖出（触及涨停没封住，当天收盘卖）（任一触发即卖；买入当天不能卖）",
        "【最长持有】1 / 3 / 5 / 10 个交易日分别回测，默认看 5 日；到期按开盘价卖出；跌停卖不出顺延到能卖出的那天",
    ]
    plain = render(tactic())
    assert [line["section"] for line in plain] == ["选股范围", "股票池", "择时", "择股", "每天取前几只", "回测成交", "卖点", "最长持有"]
    assert plain[1]["text"] == "全部 A 股股票（沪深北），不剔除" and plain[6]["text"] == "不设卖点，持有到期"


def test_catalog_shape_and_required_indicators():
    cat = catalog()
    need = ["zt_count", "dt_count", "max_lb", "zb_rate", "up_ratio", "first_board_count", "multi_board_count", "zt_premium",
            "promote_rate", "amount_total", "amount_chg_pct", "zt", "zb", "yz", "dt", "touch_dt", "lb", "zt_count_n", "pct",
            "open_pct", "amp", "close_pos", "ret_n", "new_high_n", "ma_dist_n", "close_vs_prev_open", "amount", "board",
            "list_days", "st", "first_seal", "seal_fund", "broken_times", "turnover", "float_cap", "reason_tag",
            "theme_zt_count", "theme_max_lb", "theme_rank"]
    assert not [i for i in need if i not in cat]
    for spec in cat.values():
        assert set(spec) >= {"id", "label", "layer", "type", "unit", "ops", "offsets", "param", "data_start", "approx",
                             "source", "note", "group"}
        assert spec["layer"] in ("market", "theme", "stock", "intraday", "account", "holding")
        assert spec["type"] in ("number", "bool", "enum", "text")
        assert spec["group"] in ("daily", "prev", "lb", "pool", "sim", "cap", "lhb", "seat", "minute", "seal", "theme", "theme_any", "roll", "algo", "live",
                                 "val", "watch", "index") and spec["label"] and spec["note"]
        assert (spec["group"] == "sim") == (spec["layer"] in ("account", "holding"))
    assert cat["list_days"]["approx"] and cat["st"]["approx"] and cat["first_seal"]["group"] == "seal"


def test_presets_are_valid_and_keep_archived_rules_for_existing_modes():
    out = cli.handle({"action": "presets"})
    assert out["ok"]
    presets = out["result"]["presets"]
    assert [p["id"] for p in presets[:16]] == ["first_board", "second_board", "third_board_plus", "space_leader", "streak_first_down",
                                          "break_then_rebound", "broken_board_next_day", "weak_to_strong",
                                          "low_first_board", "ice_point_first_board", "first_board_pullback",
                                          "zt_pullback_low_buy", "floor_to_ceiling",
                                          "breadth_decline_narrow", "breadth_divergence_narrow", "ice_turnover_first"]
    for p in presets:
        assert p["valid"] and p["rules_text"] and p["strict_rules_text"] == render_text(p["tactic"], strict=True)
        assert "非推荐" in p["note"]
    listed = [p for p in presets if not p.get("archived")]
    assert len(listed) == 20
    assert [p["id"] for p in listed if not p.get("experimental")] == ["first_board", "second_board"]
    assert all(not p.get("archived") for p in presets if p.get("experimental"))
    assert [p["id"] for p in presets if p.get("experimental")] == [
        "breadth_decline_narrow", "breadth_divergence_narrow", "ice_turnover_first",
        "breadth_strong_close_broken", "split_high_open_broken", "breadth_turnover_second",
        "ice_overnight_first", "ice_wide_first", "breadth_narrow_low_first",
        "decline_narrow_resilient", "split_low_turnover", "wujiang_breakout",
        "wujiang_ipo", "wujiang_halfway_v2", "wujiang_reversal", "wujiang_dip", "wujiang_leader", "wujiang_roll",
    ]
    originals = {p["id"] for p in presets[:16]}
    assert all(p["baseline_id"] in originals and p.get("experimental") for p in presets[16:])
    assert len({p["id"] for p in presets}) == len(presets)
    assert [p["id"] for p in presets if p.get("explore") and "样本" in p["note"]] == ["floor_to_ceiling"]
    assert "次日开盘卖" in "".join(presets[0]["strict_rules_text"])
    templates = out["result"]["buy_group_templates"]
    assert templates[0]["id"] == "auction_weak_to_strong" and all(t["valid"] and t["text"] and "非推荐" in t["note"] for t in templates)
    # 开仓判定的默认配置随预设一起给：模式编辑器拿它当起点；它自己能通过校验，改了它不影响引擎里的默认值
    default = out["result"]["open_gate_default"]
    assert default == gate.DEFAULT and gate.validate_config(default) == []
    default["risk"]["low_min"] = 1
    assert gate.DEFAULT["risk"]["low_min"] == 65


def test_cli_handle_contract(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    assert cli.handle([1])["ok"] is False
    assert "没有这个动作" in cli.handle({"action": "boom"})["error"]
    ok = cli.handle({"action": "validate", "tactic": tactic()})
    assert ok["ok"] and ok["result"]["valid"] and ok["result"]["rules_text"][0].startswith("【选股范围】")
    assert ok["result"]["tactic"]["default_hold"] == 1
    bad = cli.handle({"action": "validate", "tactic": tactic(name="")})
    assert bad["ok"] and not bad["result"]["valid"] and bad["result"]["errors"][0]["path"] == "name"
    ind = cli.handle({"action": "indicators"})["result"]
    assert len(ind["indicators"]) == len(catalog()) and not any(i["available"] for i in ind["indicators"])
    assert ind["not_in_phase1"] and all(item["reason"] for item in ind["not_in_phase1"])
    status = cli.handle({"action": "panel_status"})
    assert status["ok"] and status["result"]["empty"]
    refused = cli.handle({"action": "run", "tactic": tactic(), "range": {"months": 3}})
    assert refused["ok"] is False and refused["refused"]["reason"] == "本机还没有战法面板数据"
    assert "python" not in refused["refused"]["remedy"] and "回补" in refused["refused"]["remedy"]     # 给人看的话，不是命令行
    # 账户层 / 持仓层指标不能写进战法
    wrong = cli.handle({"action": "validate", "tactic": tactic(timing={"mode": "all", "items": [
        {"ind": "acct_drawdown_pct", "op": ">=", "value": 5}]})})["result"]
    assert not wrong["valid"] and "账户层" in wrong["errors"][0]["message"]
    assert "空的" in cli.handle({"action": "panel_update"})["refused"]["reason"]
    assert "未来日期" in cli.handle({"action": "panel_build", "start": "2099-01-01", "end": "2099-01-02"})["refused"]["reason"]


def test_cli_process_reads_stdin_writes_one_json(tmp_path):
    env = {**os.environ, "VRA_DATA_ROOT": str(tmp_path)}
    # 直接按文件路径跑也要能用：同目录的 ast.py 不能顶掉标准库的 ast
    for argv in ([sys.executable, "-m", "backtest.tactics.cli"],
                 [sys.executable, os.path.join(ROOT, "backtest", "tactics", "cli.py")]):
        proc = subprocess.run(argv, input=json.dumps({"action": "validate", "tactic": tactic()}), capture_output=True,
                              text=True, cwd=ROOT, env=env, encoding="utf-8", timeout=120)
        out = json.loads(proc.stdout)
        assert proc.returncode == 0 and out["ok"] and out["result"]["valid"]
    proc = subprocess.run([sys.executable, "-m", "backtest.tactics.cli"], input="{oops", capture_output=True, text=True,
                          cwd=ROOT, env=env, encoding="utf-8", timeout=120)
    assert json.loads(proc.stdout) == {"ok": False, "error": "stdin 不是合法 JSON"}


def test_time_indicators_render_as_clock_time():
    # 时刻类指标存的是契约的 HHMM 整数，规则文字写成 09:25 这种时刻
    from backtest.tactics.ast import condition_text
    assert condition_text({"ind": "i_time", "op": "<=", "value": 925}) == "当前时间 ≤ 09:25"
    assert condition_text({"ind": "first_seal", "op": "between", "value": [930, 1000]}) == "首封时间 介于 09:30 到 10:00"
    assert condition_text({"ind": "first_seal", "op": "<", "value": 1030, "offset": -1}) == "上个交易日（T−1）首封时间 < 10:30"
    templates = cli.handle({"action": "presets"})["result"]["buy_group_templates"]
    assert "当前时间 ≤ 09:25" in templates[0]["text"]


def test_render_many_rerenders_saved_tactics():
    ok = tactic(stock={"mode": "all", "items": [{"ind": "first_seal", "op": "<=", "value": 1000}]})
    out = cli.handle({"action": "render", "tactics": [ok, {"scope": "bad"}]})["result"]["items"]
    assert out[0]["valid"] and any("首封时间 ≤ 10:00" in line for line in out[0]["rules_text"])
    assert out[1] == {"valid": False, "problems": messages({"scope": "bad"}), "rules": [], "rules_text": []}     # 哪里要改一起给，页面上写出来
    assert "列表" in cli.handle({"action": "render", "tactics": "x"})["refused"]["reason"]
