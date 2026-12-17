"""产业温度计(第 13 层)离线测试:FinMind 月营收的取数、三分判定、差分读法与 mapper 证据形状。不访问网络。"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
REPO = os.path.normpath(os.path.join(SCRIPTS, "..", "..", "..", ".."))
sys.path.insert(0, SCRIPTS)
from sources import industry, mappers_industry  # noqa: E402

NOW = datetime(2026, 8, 23, tzinfo=timezone.utc)


class R:
    def __init__(self, status, body, raw="raw/x.json"):
        self.status_code, self._body, self._vra_raw_ref = status, body, raw
        self.text = body if isinstance(body, str) else json.dumps(body)

    def json(self):
        return self._body if not isinstance(self._body, str) else json.loads(self._body)


def _months(ticker, base, months=20, growth=1.05):
    rows, v = [], base
    y, m = 2025, 1
    for _ in range(months):
        rows.append({"revenue_year": y, "revenue_month": m, "revenue": v, "stock_id": ticker})
        v *= growth
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return rows


def test_tw_monthly_revenue_rows_differential_and_partial(monkeypatch):
    def fake_get(url, params=None, headers=None, timeout=None, ext=None, **kw):
        t = params["data_id"]
        if t == "3081":
            return R(402, "Payment Required: quota exceeded")
        data = _months(t, 1e10 if t == "2383" else 5e9, growth=1.05 if t != "2368" else 0.98)
        return R(200, {"data": data}, raw=f"raw/finmind_{t}.json")

    monkeypatch.setattr(industry, "http_get", fake_get)
    r = industry.tw_monthly_revenue("2383,6274,2368,3081", now=NOW)
    assert [c["ticker"] for c in r["companies"]] == ["2383", "6274", "2368"] and r["errors"][0]["ticker"] == "3081" and "402" in r["errors"][0]["error"]
    c = r["companies"][0]
    assert c["latest_period"] == "2026-08" and c["mom_pct"] == 5.0 and c["yoy_pct"] == round((1.05 ** 12 - 1) * 100, 1) and c["raw_ref"] == "raw/finmind_2383.json"
    assert len(c["mom_seq_pct"]) == 4 and c["cum_yoy_pct"] is not None and c["stale"] is False
    assert r["differential"]["reading"].startswith("台光环比增而金像电平 / 负"), r["differential"]
    m = mappers_industry.tw_monthly_revenue_map(r, {"script": "tw_monthly_revenue", "symbol": "MARKET", "market": "CN", "source": "finmind", "endpoint": "x", "as_of": None, "raw_ref": None, "args": {}})
    assert m["status"] == "partial" and "402" in m["degraded"]
    f = [e for e in m["evidence"] if e["field"] == "tw_monthly_revenue" and e["symbol"] == "2383"][0]
    assert f["market"] == "TW" and f["currency"] == "TWD" and f["unit"] == "亿新台币" and f["period"] == "2026-08-01..2026-08-31" and f["raw_ref"] == "raw/finmind_2383.json"
    assert "读法:" in f["note"] and "差分" in f["note"]
    diff = [e for e in m["evidence"] if e["field"] == "tw_chain_differential"][0]
    assert diff["unit"] == "text" and "ccl_2383_mom_pct=5.0" in diff["note"]
    keys = [(e["field"], e["symbol"]) for e in m["evidence"]]
    assert len(keys) == len(set(keys))


def test_tw_differential_needs_the_same_month(monkeypatch):
    """第四轮审计 B6:台光已公布到八月、金像电还停在七月 —— 两个环比不是同一个月,不出差分读法,列进缺口。"""
    def fake_get(url, params=None, headers=None, timeout=None, ext=None, **kw):
        t = params["data_id"]
        return R(200, {"data": _months(t, 1e10, months=20 if t == "2383" else 19, growth=1.05 if t == "2383" else 0.98)}, raw=f"raw/finmind_{t}.json")

    monkeypatch.setattr(industry, "http_get", fake_get)
    r = industry.tw_monthly_revenue("2383,2368", now=NOW)
    assert [c["latest_period"] for c in r["companies"]] == ["2026-08", "2026-07"]
    assert r["differential"]["reading"] is None
    m = mappers_industry.tw_monthly_revenue_map(r, {"script": "tw_monthly_revenue", "symbol": "MARKET", "market": "CN", "source": "finmind", "endpoint": "x", "as_of": None, "raw_ref": None, "args": {}})
    assert not [e for e in m["evidence"] if e["field"] == "tw_chain_differential"]
    assert m["status"] == "partial" and any("最新月份不同" in x for x in m["missing"])


def test_tw_monthly_revenue_all_fail_and_stale(monkeypatch):
    monkeypatch.setattr(industry, "http_get", lambda *a, **k: R(500, "boom"))
    with pytest.raises(industry.IndustryError, match="全部失败"):
        industry.tw_monthly_revenue("2383", now=NOW)
    # 资料期过期(最新 2026-03,now 2026-08)→ stale → mapper partial
    monkeypatch.setattr(industry, "http_get", lambda url, params=None, **k: R(200, {"data": _months(params["data_id"], 1e9, months=15)}))
    r = industry.tw_monthly_revenue("2383", now=NOW)
    assert r["companies"][0]["latest_period"] == "2026-03" and r["companies"][0]["stale"] is True
    m = mappers_industry.tw_monthly_revenue_map(r, {"script": "x", "symbol": "MARKET", "market": "CN", "source": "finmind", "endpoint": "x", "as_of": None, "raw_ref": None, "args": {}})
    assert m["status"] == "partial" and "过期" in m["degraded"]
    # 数值无效 → 该家报错
    monkeypatch.setattr(industry, "http_get", lambda url, params=None, **k: R(200, {"data": [{"revenue_year": 2026, "revenue_month": 7, "revenue": -5}]}))
    with pytest.raises(industry.IndustryError):
        industry.tw_monthly_revenue("2383", now=NOW)


def test_registry_endpoints_and_tag_table():
    """标签表与注册表**双向**一致:每个 tag 的 thermometers 都是真端点、端点的 industry_tags 必须回指该 tag;
    每个端点的 module / mapper_module 都能导入且参数对得上(端点可以来自不同源模块,如大宗走 commodity)。"""
    import importlib
    import inspect
    reg = json.load(open(os.path.join(REPO, "datasources", "registry.json"), encoding="utf-8"))
    eps = {e["id"]: e for e in reg["endpoints"]}
    tags = json.load(open(os.path.join(REPO, "datasources", "industry_tags.json"), encoding="utf-8"))["tags"]
    seen = set()
    for tag, td in tags.items():
        assert td["thermometers"], f"{tag} 没有温度计"
        for i in td["thermometers"]:
            e = eps[i]
            seen.add(i)
            assert e["layer"] == "13 产业温度计" and e["stages"] == {"risk": "optional"} and e["symbol_kind"] == "none"
            assert tag in e["industry_tags"], f"{i} 的 industry_tags 必须回指 {tag}(单向声明会让门控与提示词对不上)"
            mod = importlib.import_module(f"sources.{e['module']}")
            mappers = importlib.import_module(f"sources.{e['mapper_module']}")
            assert hasattr(mod, e["function"]) and hasattr(mappers, e["mapper"])
            params = inspect.signature(getattr(mod, e["function"])).parameters
            assert all(k in params for k in e.get("args", {})), f"{i} 注册表参数必须被函数接受"
    # 反向:**第 13 层**带 industry_tags 的端点必须被某个 tag 的 thermometers 收录(否则取了数、提示词却不列它 → 没人写进报告);
    # 其它层(如第 15 层数据日历的 us_anchor_earnings)可以借用同一套产业门控但不算温度计,由各自的提示词条目介绍。
    tagged13 = {e["id"] for e in reg["endpoints"] if e.get("industry_tags") and e.get("layer") == "13 产业温度计"}
    assert tagged13 == seen, f"第 13 层端点与标签表不一致:仅端点声明 {tagged13 - seen} / 仅标签表列出 {seen - tagged13}"
    other = [e["id"] for e in reg["endpoints"] if e.get("industry_tags") and e.get("layer") != "13 产业温度计"]
    for i in other:
        assert all(t in tags for t in eps[i]["industry_tags"]), f"{i} 借用了不存在的产业标签"
    assert set(tags["ai_compute"]["thermometers"]) == {"tw_monthly_revenue", "cn_commodity_futures"}
    assert "采购价" in tags["ai_compute"]["guard"] and "GPU" not in tags["ai_compute"]["guard"]
    assert set(tags["storage_memory"]["thermometers"]) == {"dram_spot_thermo"}
    assert "不是 HBM 价格" in tags["storage_memory"]["guard"] and "社区" in tags["storage_memory"]["guard"]


# ---------- Codex industry-r1 补的用例 ----------
def _ctx(script="x"):
    return {"script": script, "symbol": "MARKET", "market": "CN", "source": "s", "endpoint": "x", "as_of": None, "raw_ref": "raw/last.json", "args": {}}


def test_finmind_duplicates_future_and_missing_basis(monkeypatch):
    # 同月两个不同值 → 该家报错;完全相同重复行 → 去重放行
    rows = _months("2383", 1e9, months=19) + [{"revenue_year": 2026, "revenue_month": 7, "revenue": 123.0}]
    monkeypatch.setattr(industry, "http_get", lambda url, params=None, **k: R(200, {"data": rows}))
    with pytest.raises(industry.IndustryError, match="全部失败"):
        industry.tw_monthly_revenue("2383", now=NOW)
    dup = _months("2383", 1e9, months=19); dup.append(dict(dup[-1]))
    monkeypatch.setattr(industry, "http_get", lambda url, params=None, **k: R(200, {"data": dup}))
    assert industry.tw_monthly_revenue("2383", now=NOW)["companies"][0]["latest_period"] == "2026-07"
    # 未来月份(now 台北 2026-08)→ 报错
    fut = _months("2383", 1e9, months=19) + [{"revenue_year": 2026, "revenue_month": 9, "revenue": 5e9}]
    monkeypatch.setattr(industry, "http_get", lambda url, params=None, **k: R(200, {"data": fut}))
    with pytest.raises(industry.IndustryError, match="全部失败"):
        industry.tw_monthly_revenue("2383", now=NOW)
    # 只有 2026-01 与 2026-03:缺前月 / 去年同月 / 累计基数 → 不抛但 missing,mapper partial
    sparse = [{"revenue_year": 2026, "revenue_month": 1, "revenue": 1e9}, {"revenue_year": 2026, "revenue_month": 3, "revenue": 2e9}]
    monkeypatch.setattr(industry, "http_get", lambda url, params=None, **k: R(200, {"data": sparse}))
    r = industry.tw_monthly_revenue("2383", now=NOW)
    c = r["companies"][0]
    assert c["mom_pct"] is None and c["yoy_pct"] is None and c["cum_yoy_pct"] is None and len(c["missing"]) == 3 and c["stale"] is True
    m = mappers_industry.tw_monthly_revenue_map(r, _ctx())
    assert m["status"] == "partial" and m["missing"] and all("读法:" in e["note"] for e in m["evidence"] if e["unit"] != "text")
    # 台北时区:UTC 2026-08-31 17:00 = 台北 9-1 01:00 → "当前月"是 9 月,8 月数据不算未来
    aug = _months("2383", 1e9, months=20)
    monkeypatch.setattr(industry, "http_get", lambda url, params=None, **k: R(200, {"data": aug}))
    r2 = industry.tw_monthly_revenue("2383", now=datetime(2026, 8, 31, 17, 0, tzinfo=timezone.utc))
    assert r2["companies"][0]["latest_period"] == "2026-08" and r2["checked_at"] == "2026-09-01"


def test_differential_binds_both_raws_and_all_numeric_notes_have_guard(monkeypatch):
    monkeypatch.setattr(industry, "http_get", lambda url, params=None, **k: R(200, {"data": _months(params["data_id"], 1e9)}, raw=f"raw/fm_{params['data_id']}.json"))
    r = industry.tw_monthly_revenue("2383,6274,2368,3081", now=NOW)
    m = mappers_industry.tw_monthly_revenue_map(r, _ctx())
    d = [e for e in m["evidence"] if e["field"] == "tw_chain_differential"][0]
    assert d["raw_ref"] == "raw/fm_2383.json" and "raw_ref_2368=raw/fm_2368.json" in d["note"] and d["period"].startswith("2026-08-01")
    for e in m["evidence"]:
        if e["unit"] != "text":
            assert "读法:" in e["note"], e["field"]
