"""蒸馏原料与交割行为统计的小测试（内置样本，写临时目录，不读 .local）。

pytest 可跑；没有 pytest 时：.venv/bin/python -I scripts/test_mentor_persona_source.py
"""
from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mentor_persona_source as src  # noqa: E402
import mentor_trades_behavior as beh  # noqa: E402

LONG = "今天的情绪周期在退潮末端，龙头断板之后资金去了低位补涨，我只做最强的那一个，其余都不碰，仓位控制在三成以内。"


def jl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))


def post(i, text, when="2015-03-02T10:00", images=(), status="full", title="实盘"):
    return {"id": str(i), "author_name": "某人", "published_at": when, "topic_title": title, "text": text, "quoted": None,
            "image_sha": list(images), "source_url": f"https://example.test/{i}", "body_status": status}


def trade(day, code, side, price, qty, verify="A", image="img1", time="10:01:02", source="deal-image", name="某股"):
    return {"date": day, "time": time, "code": code, "name_that_day": name, "side": side, "price": price, "qty": qty,
            "source": source, "verify": verify, "image_sha": image, "business": "stock"}


def test_clean_strips_quotes_and_placeholders():
    assert src.clean("[quote]原帖由甲在2013-06-16发表 你看好吗？[/quote]哈哈［图片］[淘股吧]") == "哈哈"
    assert src.clean("[quote]原帖由甲发表\n别人的话\n==========\n我的回复") == "我的回复"


def test_persona_source_filters(tmp_path):
    folder = tmp_path / "m1"
    jl(folder / "posts.jsonl", [
        post(1, "太短了"),
        post(2, "短［图片］", images=["imgA"]),
        post(3, "短", images=["imgC"]),
        post(4, LONG, when="2015-03-03T09:00"),
        post(5, LONG, when="2015-03-05T09:00"),  # 重复，只留最早
        post(6, LONG + "摘要版", status="index_summary_only", title="某帖"),
        post(7, "[quote]原帖由乙发表" + LONG + "[/quote]好"),  # 只有引用
    ])
    jl(folder / "trades.jsonl", [
        trade("2015-03-02", "000753", "buy", 6.952, 60000.0, image="imgA"),
        trade("2015-03-02", "000753", "buy", 6.952, 60000.0, image="imgA"),
        trade("2015-03-02", "600000", "sell", 10.0, 100.0, verify="C", image="imgC"),
        trade("2015-03-02", "600001", "sell", None, 100.0, verify="B", image="imgC", source="inferred-from-positions"),
    ])
    pack = src.build("m1", data=tmp_path)
    texts = [q["text"] for q in pack["quotes"]]
    assert pack["name"] == "某人"
    assert texts.count(LONG) == 1 and pack["quotes"][[q["text"] for q in pack["quotes"]].index(LONG)]["date"] == "2015-03-03 09:00"
    assert any(t == "短\n〔成交A〕2015-03-02 买 某股 000753 6.952×60000" for t in texts)
    assert not any("600000" in t or "600001" in t for t in texts)
    assert not any(t.startswith("太短") or t == "好" for t in texts)
    assert [q["source"] for q in pack["quotes"] if "摘要版" in q["text"]] == ["某帖 · 摘要"]


def calendar(start: str, n: int) -> list[str]:
    days, d = [], dt.date.fromisoformat(start)
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d.isoformat())
        d += dt.timedelta(days=1)
    return days


def write_bars(folder: Path, sym: str, bars: dict) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{sym}-2015.json").write_text(json.dumps({"status": "ok", "bars": bars}))


def test_limit_price_rules():
    assert beh.limit_price(10.05, 0.1) == 11.06
    assert beh.limit_ratio("300001", "2020-08-24", "某股") == 0.2
    assert beh.limit_ratio("300001", "2020-08-21", "某股") == 0.1
    assert beh.limit_ratio("600001", "2015-01-05", "*ST某") == 0.05


def test_trades_behavior(tmp_path):
    days = calendar("2015-01-05", 60)
    kline = tmp_path / "kline"
    write_bars(kline, "sh000001", {d: [1, 1, 1, 1] for d in days})
    # 600001 每天收 10 元，前一天涨停（11.00）只在第 10 天出现；买价 11.0 在涨停价
    bars = {d: [10, 11.0, 9.5, 10.0] for d in days}
    write_bars(kline, "sh600001", bars)
    rows = []
    for i in range(1, 50, 2):
        rows.append(trade(days[i], "600001", "buy", 11.0, 1000.0, time="09:31:00"))
        rows.append(trade(days[i + 1], "600001", "sell", 10.5, 1000.0, time="14:10:00"))
    rows.append(trade(days[3], "600001", "sell", 10.0, 500.0, verify="C"))  # C 级不进价格统计
    rows.append(trade(days[55], "600001", "buy", 11.0, 1000.0))  # 留出期之后
    rows.append(trade(days[0], "600001", "buy", None, 100.0, verify="C", source="inferred-from-positions"))
    data, raw = tmp_path / "data", tmp_path / "raw"
    jl(data / "m1" / "trades.jsonl", rows)
    jl(data / "m1" / "positions.jsonl", [{"date": d, "code": "600001", "qty": 1000.0} for d in days[:10]])
    (raw / "m1").mkdir(parents=True)
    (raw / "m1" / "basis.json").write_text(json.dumps({"name": "某人", "holdoutFrom": days[52]}))
    r = beh.build("m1", data=data, raw=raw, bars=beh.Bars(kline))
    topics = {b["topic"]: b for b in r["behavior"]}
    assert r["priced"] == 50 and r["inferred"] == 1
    assert "25/25（100%）" in topics["买入时段"]["observed"] and "开盘五分钟内" in topics["买入时段"]["observed"]
    assert "涨停价 25/25（100%）" in topics["买入价位"]["observed"]
    assert "25 个回合" in topics["持股天数"]["observed"] and "隔日 25/25（100%）" in topics["持股天数"]["observed"]
    assert "盈亏回合" not in topics  # 全是亏损回合，没有盈亏对照不写
    assert "换手频率" not in topics  # 持仓快照只有 10 天，不足 20 个交易日
    assert all("conflict" not in b for b in r["behavior"])


def run_all() -> None:
    import tempfile
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            if "tmp_path" in fn.__code__.co_varnames[: fn.__code__.co_argcount]:
                with tempfile.TemporaryDirectory() as d:
                    fn(Path(d))
            else:
                fn()
            print("ok", name)


if __name__ == "__main__":
    run_all()
