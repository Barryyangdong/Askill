"""历史股本（流通 A 股、总股本）与分红送转：通达信除权除息 / 股本变迁记录（mootdx `xdxr`，逐只股票一次请求）。

落盘 `<side>/capital.json.gz`：{"codes": {代码: {"cap": [[日期, 流通万股, 总万股], ...], "div": [[除权日, 每10股派现, 每10股送转, 每10股配股, 配股价], ...],
"at": 这只股票的取数日}}, "full_at": 上一轮全量取完的日子}。全量约半小时；每天收盘后只重取新股和最近除权除息的股票，每 7 天一轮全量兜底。
某日的股本 = 日期不晚于它的最后一条股本记录的「变动后」数；记录都晚于它时用最早一条的「变动前」数。
北交所股票服务器不返回记录，没有股本（换手率、市值为缺数据）。A+H 股的总股本含 H 股，总市值按 A 股价格乘总股本，是近似。
"""
from __future__ import annotations

import bisect
import time
from datetime import date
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


FULL_EVERY_DAYS = 7     # 全量兜底：每只股票至少每这么多天重取一次（解禁、增发这类不除权的股本变动靠它跟上）


def _day_of(stamp: Any) -> str:
    return str(stamp)[:10] if stamp else ""


def _days_between(a: str, b: str) -> Optional[int]:
    try:
        return (date.fromisoformat(b) - date.fromisoformat(a)).days
    except ValueError:
        return None


def daily_plan(codes: list[str], data: dict, ex_days: dict[str, str], today: str, *, allow_full: bool = True) -> dict:
    """每天收盘后这一趟该重取哪些股票（不联网，只看本机已有的记录）。

    - `new`：股本表里还没有的代码（新股）。
    - `ex`：`ex_days`（代码 → 最近一次除权除息的面板日）里、上次取数早于那一天的；除权日当天或之后取过的不重取。
    - `full`：距上一次全量满 `FULL_EVERY_DAYS` 天时，这一轮里还没重取过的全部代码。一轮可以跨几天跑完：
      中断后再跑，只取这一轮开始以来还没取过的。`allow_full=False` 时这一趟不做全量（留给下一趟）。
    返回 {"todo": [...], "new": n, "ex": n, "full": n, "full_due": bool, "full_started": 这一轮从哪天算起或 None}。
    """
    have: dict = data.get("codes") or {}
    base = _day_of(data.get("full_at")) or _day_of(data.get("fetched_at"))   # 老文件没有 full_at：用整份文件的取数日
    at = {c: _day_of((have.get(c) or {}).get("at")) or base for c in have}
    age = _days_between(base, today) if base else None
    full_due = allow_full and (not base or age is None or age >= FULL_EVERY_DAYS)
    started = _day_of(data.get("full_started")) if full_due else ""
    if full_due and (not started or started <= base):
        started = today
    new = [c for c in codes if c not in have]
    ex = [c for c in codes if c in have and c in ex_days and at[c] < ex_days[c]]
    picked = set(new) | set(ex)
    full = [c for c in codes if c not in picked and at[c] < started] if full_due else []
    return {"todo": new + ex + full, "new": len(new), "ex": len(ex), "full": len(full), "full_due": full_due,
            "full_started": started if full_due else None}


def backfill(codes: list[str], *, root: Optional[Path] = None, pause: float = 0.05, refresh: bool = False,
             log: Callable[[str], None] = lambda _m: None, client: Any = None,
             ex_days: Optional[dict[str, str]] = None, today: Optional[str] = None, allow_full: bool = True) -> dict:
    """逐只取股本与除权记录。断点续传：每 200 只存一次，再跑只取还没有的（refresh=True 时全部重取）。

    给了 `ex_days` 就是每天收盘后的那一趟：只重取新股、最近除权除息的股票，外加每 `FULL_EVERY_DAYS` 天一轮的全量兜底
    （见 `daily_plan`）。每只股票记下取数日 `at`；一轮全量取完才记 `full_at`。
    """
    today = today or date.today().isoformat()
    with store.locked("capital", root):
        data = store.read_json(path(root)) or {"codes": {}}
        have = data["codes"]
        plan: Optional[dict] = None
        if ex_days is not None and not refresh:
            plan = daily_plan(codes, data, ex_days, today, allow_full=allow_full)
            todo = plan["todo"]
            if plan["full_due"]:
                data["full_started"] = plan["full_started"]
        else:
            todo = [c for c in codes if refresh or c not in have]
        if not todo and plan is not None and not plan["full_due"]:
            return {"fetched": 0, "failed": 0, "total": len(have), "with_capital": sum(1 for v in have.values() if v.get("cap")),
                    "new": 0, "ex": 0, "full": 0, "full_at": _day_of(data.get("full_at")) or _day_of(data.get("fetched_at")) or None,
                    "changed_ex": {}}
        client = (client or tdx.connect()) if todo else client
        done = failed = 0
        broke = False
        changed_ex: dict[str, str] = {}
        for n, code in enumerate(todo):
            try:
                frame = client.xdxr(symbol=code)
                records = [] if frame is None or not len(frame) else frame.to_dict("records")
                before = {r[0] for r in (have.get(code) or {}).get("div") or []}
                have[code] = {**parse_xdxr(records), "at": today}
                done += 1
                ex_day = (ex_days or {}).get(code)
                if ex_day and ex_day not in before and any(r[0] == ex_day for r in have[code]["div"]):
                    changed_ex[code] = ex_day      # 这一天的分红送转明细是这次才取到的：面板那一天要重算
            except Exception as exc:  # noqa: BLE001 - 单只失败不拖垮整批，下次再取
                failed += 1
                log(f"{code} 取股本失败：{type(exc).__name__}: {exc}")
                try:
                    client = tdx.connect(skip=failed)
                except RuntimeError:
                    broke = True
                    break
            if (n + 1) % 200 == 0:
                data["fetched_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
                store.write_json(path(root), data)
                store.progress("capital", root, done=n + 1, total=len(todo))
                log(f"股本 {n + 1}/{len(todo)}")
            time.sleep(pause)
        data["fetched_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        data["source"] = "通达信除权除息与股本变迁（mootdx xdxr）"
        whole = not broke and failed == 0
        if whole and (refresh or (plan is not None and plan["full_due"])):
            data["full_at"] = today             # 一轮全量取完
            data.pop("full_started", None)
        elif "full_at" not in data and plan is None and whole and all(c in have for c in codes):
            data["full_at"] = today             # 第一次回补取齐了
        store.write_json(path(root), data)
        out: dict[str, Any] = {"fetched": done, "failed": failed, "total": len(have),
               "with_capital": sum(1 for v in have.values() if v.get("cap"))}
        if plan is not None:
            out.update({"new": plan["new"], "ex": plan["ex"], "full": plan["full"],
                        "full_at": _day_of(data.get("full_at")) or None, "changed_ex": changed_ex})
        return out
