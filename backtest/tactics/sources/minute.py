"""分钟线：由通达信历史逐笔（mootdx `transactions`，按日期可回溯多年）合成 1 分钟线，含 09:25 集合竞价那一笔。

只取「分钟池」里的股票：当日、前一交易日或再前一交易日触及过涨停的沪深股票（北交所服务器不返回逐笔）。
按交易日落盘 `<side>/minute/<年>/<日期>.json.gz`：

    {"date", "codes": {代码: {"auc": [竞价价, 竞价量(手)], "t": [930, 931, ...], "o": [...], "h": [...], "l": [...],
                              "c": [...], "v": [手], "a": [价 × 手 的合计]}},
     "facts": {代码: {"first_seal": HHMM, "open_times": n, "last_seal": HHMM, "sealed_close": bool}},
     "bad": {代码: 原因}}

逐笔里看不到委托队列：「封板」按成交价是否在涨停价判，首封时间 = 第一笔成交价达到涨停价的那一分钟，
开板次数 = 成交价从涨停价回落到涨停价以下的次数，都是近似（一笔在涨停价成交不等于封住）。
一只股票逐笔的成交量合计与日线成交量差超过 3% 的，记进 bad、不落分钟线（当缺数据）。
"""
from __future__ import annotations

import queue
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

from backtest.tactics.sources import store, tdx

EPS = 1e-6
PAGE = 2000
MAX_PAGES = 12
VOL_TOLERANCE = 0.03


def hhmm(text: str) -> int:
    return int(text[:2]) * 100 + int(text[3:5])


def bars_from_ticks(ticks: list[tuple[int, float, float]]) -> Optional[dict]:
    """ticks：按时间先后的 (HHMM, 成交价, 成交量手)。→ 分钟线；一笔连续竞价都没有返回 None。"""
    auc_amount = auc_vol = 0.0
    auc_px = 0.0
    out: dict[str, list] = {"t": [], "o": [], "h": [], "l": [], "c": [], "v": [], "a": []}
    for t, px, vol in ticks:
        if px <= 0:
            continue
        if t < 930:
            auc_px, auc_vol, auc_amount = px, auc_vol + vol, auc_amount + px * vol
            continue
        if out["t"] and out["t"][-1] == t:
            out["h"][-1] = max(out["h"][-1], px)
            out["l"][-1] = min(out["l"][-1], px)
            out["c"][-1] = px
            out["v"][-1] += vol
            out["a"][-1] += px * vol
        else:
            for key, value in (("t", t), ("o", px), ("h", px), ("l", px), ("c", px), ("v", vol), ("a", px * vol)):
                out[key].append(value)
    if not out["t"]:
        return None
    out["v"] = [round(v, 2) for v in out["v"]]
    out["a"] = [round(a, 2) for a in out["a"]]
    return {"auc": [auc_px, round(auc_vol, 2)] if auc_vol > 0 else None, **out}


def seal_facts(ticks: list[tuple[int, float, float]], up: Optional[float]) -> dict:
    """由逐笔成交价判首封时间、开板次数、最后一次回封时间（近似，见模块说明）。"""
    if up is None:
        return {}
    first: Optional[int] = None
    last: Optional[int] = None
    opens = 0
    at_limit = False
    for t, px, _vol in ticks:
        hit = px >= up - EPS
        if hit and not at_limit:
            last = t
            if first is None:
                first = t
        elif at_limit and not hit:
            opens += 1
        at_limit = hit
    if first is None:
        return {}
    return {"first_seal": first, "open_times": opens, "last_seal": last, "sealed_close": at_limit}


def fetch_ticks(client: Any, code: str, day: str) -> list[tuple[int, float, float]]:
    pages = []
    ymd = day.replace("-", "")
    for n in range(MAX_PAGES):
        frame = client.transactions(symbol=code, start=n * PAGE, offset=PAGE, date=ymd)
        if frame is None or not len(frame):
            break
        pages.append(frame)
        if len(frame) < PAGE:
            break
    ticks: list[tuple[int, float, float]] = []
    for frame in reversed(pages):
        for t, px, vol in zip(frame["time"].tolist(), frame["price"].tolist(), frame["vol"].tolist()):
            ticks.append((hhmm(str(t)), float(px), float(vol)))
    return ticks


def build_code(ticks: list[tuple[int, float, float]], up: Optional[float], day_vol: Optional[float]) -> tuple[Optional[dict], dict, str]:
    """→ (分钟线或 None, 封板事实, 不能用的原因)。day_vol 是日线成交量（股）。"""
    if not ticks:
        return None, {}, "服务器没有返回逐笔"
    bars = bars_from_ticks(ticks)
    if bars is None:
        return None, {}, "逐笔里没有连续竞价的成交"
    total = (sum(bars["v"]) + (bars["auc"][1] if bars["auc"] else 0.0)) * 100
    if day_vol and abs(total - day_vol) / day_vol > VOL_TOLERANCE:
        return None, {}, f"逐笔成交量合计与日线差 {abs(total - day_vol) / day_vol * 100:.1f}%"
    return bars, seal_facts(ticks, up), ""


def backfill_day(day: str, pool: dict[str, dict], *, root: Optional[Path] = None, workers: int = 4,
                 fetch: Callable[[Any, str, str], list] = fetch_ticks, connect: Callable[[int], Any] = tdx.connect,
                 pause: float = 0.02) -> dict:
    """取一个交易日分钟池的分钟线。pool：代码 → {"up": 涨停价或 None, "vol": 日线成交量（股）}。
    出错（连不上、超时）的股票超过两成就不落盘并抛错；其余的落盘，取不到或对不上量的记进 bad。"""
    tasks: queue.Queue = queue.Queue()
    for code in sorted(pool):
        tasks.put(code)
    codes: dict[str, dict] = {}
    facts: dict[str, dict] = {}
    bad: dict[str, str] = {}
    errors: list[str] = []
    lock = threading.Lock()

    def work(slot: int) -> None:
        client: Any = None
        while True:
            try:
                code = tasks.get_nowait()
            except queue.Empty:
                return
            for attempt in range(3):
                try:
                    if client is None:
                        client = connect(slot * 3 + attempt)
                    ticks = fetch(client, code, day)
                    bars, fact, why = build_code(ticks, pool[code].get("up"), pool[code].get("vol"))
                    with lock:
                        if bars is None:
                            bad[code] = why
                        else:
                            codes[code] = bars
                            if fact:
                                facts[code] = fact
                    break
                except Exception as exc:  # noqa: BLE001 - 换一台服务器重试
                    client = None
                    if attempt == 2:
                        with lock:
                            errors.append(f"{code}: {type(exc).__name__}: {exc}"[:120])
                    time.sleep(0.5 * (attempt + 1))
            time.sleep(pause)

    threads = [threading.Thread(target=work, args=(i,), daemon=True) for i in range(max(1, workers))]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    if pool and len(errors) > max(3, len(pool) * 0.2):
        raise RuntimeError(f"{day} 分钟线有 {len(errors)}/{len(pool)} 只取数出错：{errors[0]}")
    for item in errors:
        bad[item.split(":")[0]] = "取数出错：" + item.split(":", 1)[1].strip()
    data = {"date": day, "source": "通达信历史逐笔合成 1 分钟线", "pool": len(pool), "codes": codes, "facts": facts, "bad": bad}
    store.write_json(store.day_file("minute", day, root), data)
    return {"date": day, "pool": len(pool), "ok": len(codes), "bad": len(bad)}


def load(day: str, root: Optional[Path] = None) -> Optional[dict]:
    return store.read_day("minute", day, root)


def facts_of(day: str, root: Optional[Path] = None) -> Optional[dict]:
    """面板派生用：{"facts": {...}, "auc": {代码: [竞价价, 竞价量手]}, "codes": [有分钟线的代码]}；这天没回补过是 None。"""
    data = load(day, root)
    if data is None:
        return None
    return {"facts": data.get("facts") or {}, "codes": sorted(data.get("codes") or {}),
            "auc": {code: bars["auc"] for code, bars in (data.get("codes") or {}).items() if bars.get("auc")}}
