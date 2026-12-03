"""历史股本（流通 A 股、总股本）与分红送转：通达信除权除息 / 股本变迁记录（mootdx `xdxr`，逐只股票一次请求）。

落盘 `<side>/capital.json.gz`：{"codes": {代码: {"cap": [[日期, 流通万股, 总万股], ...], "div": [[除权日, 每10股派现, 每10股送转, 每10股配股, 配股价], ...]}}}。
某日的股本 = 日期不晚于它的最后一条股本记录的「变动后」数；记录都晚于它时用最早一条的「变动前」数。
北交所股票服务器不返回记录，没有股本（换手率、市值为缺数据）。A+H 股的总股本含 H 股，总市值按 A 股价格乘总股本，是近似。
"""
from __future__ import annotations

import bisect
import time
from pathlib import Path
from typing import Any, Callable, Optional

from backtest.tactics.sources import store, tdx

FILE = "capital.json.gz"
CAP_CATEGORIES = (2, 3, 5, 7, 8, 9, 10)


def path(root: Optional[Path] = None) -> Path:
    return store.side_dir(root) / FILE


def _f(value: Any) -> Optional[float]:
    try:
        x = float(value)
    except (TypeError, ValueError):
        return None
    return x if x == x else None


def parse_xdxr(records: list[dict]) -> dict:
    cap: list[list[Any]] = []
    div: list[list[Any]] = []
    first_before: Optional[list[Any]] = None
    for rec in records:
        try:
            day = f"{int(rec['year']):04d}-{int(rec['month']):02d}-{int(rec['day']):02d}"
        except (KeyError, TypeError, ValueError):
            continue
        cat = int(rec.get("category") or 0)
        if cat == 1:
            cash, bonus, rights, price = (_f(rec.get(k)) or 0.0 for k in ("fenhong", "songzhuangu", "peigu", "peigujia"))
            if cash or bonus or rights:
                div.append([day, round(cash, 6), round(bonus, 6), round(rights, 6), round(price, 4)])
        if cat in CAP_CATEGORIES:
            after_f, after_t = _f(rec.get("panhouliutong")), _f(rec.get("houzongguben"))
            if after_f is None or after_t is None or after_t <= 0:
                continue
            if first_before is None:
                bf, bt = _f(rec.get("panqianliutong")), _f(rec.get("qianzongguben"))
                first_before = [day, bf, bt]
            cap.append([day, round(after_f, 4), round(after_t, 4)])
    cap.sort(key=lambda r: r[0])
    div.sort(key=lambda r: r[0])
    return {"cap": cap, "div": div, "before": first_before}


class Capital:
    def __init__(self, codes: dict):
        self.codes = codes
        self._keys: dict[str, list[str]] = {}

    @classmethod
    def load(cls, root: Optional[Path] = None) -> "Capital":
        data = store.read_cached(path(root))
        return cls((data or {}).get("codes") or {})

    def __bool__(self) -> bool:
        return bool(self.codes)

    def shares(self, code: str, day: str) -> tuple[Optional[float], Optional[float]]:
        """(流通万股, 总万股)；没有记录是 (None, None)。"""
        item = self.codes.get(code)
        if not item or not item.get("cap"):
            return None, None
        keys = self._keys.get(code)
        if keys is None:
            keys = self._keys[code] = [r[0] for r in item["cap"]]
        i = bisect.bisect_right(keys, day) - 1
        if i >= 0:
            return item["cap"][i][1] or None, item["cap"][i][2] or None
        before = item.get("before")
        if before and before[1] and before[2]:
            return before[1], before[2]
        return None, None

    def dividend(self, code: str, day: str) -> Optional[list]:
        """这一天除权的 [每10股派现, 每10股送转, 每10股配股, 配股价]；没有是 None。"""
        for rec in (self.codes.get(code) or {}).get("div") or []:
            if rec[0] == day:
                return rec[1:]
        return None


def backfill(codes: list[str], *, root: Optional[Path] = None, pause: float = 0.05, refresh: bool = False,
             log: Callable[[str], None] = lambda _m: None, client: Any = None) -> dict:
    """逐只取股本与除权记录。断点续传：每 200 只存一次，再跑只取还没有的（refresh=True 时全部重取）。"""
    with store.locked("capital", root):
        data = store.read_json(path(root)) or {"codes": {}}
        have = data["codes"]
        todo = [c for c in codes if refresh or c not in have]
        client = client or tdx.connect()
        done = failed = 0
        for n, code in enumerate(todo):
            try:
                frame = client.xdxr(symbol=code)
                records = [] if frame is None or not len(frame) else frame.to_dict("records")
                have[code] = parse_xdxr(records)
                done += 1
            except Exception as exc:  # noqa: BLE001 - 单只失败不拖垮整批，下次再取
                failed += 1
                log(f"{code} 取股本失败：{type(exc).__name__}: {exc}")
                try:
                    client = tdx.connect(skip=failed)
                except RuntimeError:
                    break
            if (n + 1) % 200 == 0:
                data["fetched_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
                store.write_json(path(root), data)
                store.progress("capital", root, done=n + 1, total=len(todo))
                log(f"股本 {n + 1}/{len(todo)}")
            time.sleep(pause)
        data["fetched_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        data["source"] = "通达信除权除息与股本变迁（mootdx xdxr）"
        store.write_json(path(root), data)
        return {"fetched": done, "failed": failed, "total": len(have),
                "with_capital": sum(1 for v in have.values() if v.get("cap"))}
