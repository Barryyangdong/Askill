"""题材成分股：腾讯板块（概念约 800 个 + 申万二级行业约 124 个）的当前成分，按快照日落盘 `<side>/themes/<日期>.json.gz`。

历史归属拿不到（东财、同花顺、腾讯的板块成分都只有当前口径；东财 push2 接口在本机被断开连接）：
某个交易日用「不晚于它的最近一份快照」；早于第一份快照的日子缺数据。
从有快照那天起逐日用当日口径。题材宇宙 = 成分股 5 至 300 只的概念板块 + 全部申万二级行业。
"""
from __future__ import annotations

import re
import time
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Optional

from backtest.tactics.sources import store

RANK_URL = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank"
MEMBERS_URL = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList"
HEADERS = {"User-Agent": "Mozilla/5.0", "Referer": "https://gu.qq.com/"}
KINDS = {"gn": "concept", "hy2": "industry"}
KIND_LABEL = {"concept": "概念", "industry": "行业"}
PAGE = 200
MIN_SIZE, MAX_SIZE = 5, 300
SYMBOL = re.compile(r"(?:sh|sz|bj)(\d{6})")
TZ_SH = timezone(timedelta(hours=8))


class SnapshotDateError(ValueError):
    """当前成分只能记入实际取数日。"""


def current_day() -> str:
    return datetime.now(TZ_SH).date().isoformat()


def _get(url: str, params: dict) -> dict:
    import requests
    resp = requests.get(url, params=params, headers=HEADERS, timeout=15)
    resp.raise_for_status()
    body = resp.json()
    if not isinstance(body, dict) or body.get("code") not in (0, "0") or not isinstance(body.get("data"), dict):
        raise RuntimeError(f"腾讯板块接口返回异常：{str(body)[:80]}")
    return body["data"]


def _pages(url: str, params: dict, get: Callable[[str, dict], dict], pause: float) -> list[dict]:
    rows: list[dict] = []
    for page in range(15):
        data = get(url, {**params, "offset": page * PAGE, "count": PAGE})
        got = [x for x in (data.get("rank_list") or []) if isinstance(x, dict)]
        rows += got
        total = int(float(data.get("total") or 0))
        if len(got) < PAGE or (total and len(rows) >= total):
            break
        time.sleep(pause)
    return rows


def snapshot(day: str, *, root: Optional[Path] = None, pause: float = 0.15, get: Callable[[str, dict], dict] = _get,
             log: Callable[[str], None] = lambda _m: None) -> dict:
    """当前成分只能记录在请求当天。断点续传只允许在同一天内进行。"""
    if day != current_day():
        raise SnapshotDateError("腾讯只返回当前板块成分，不能指定其他日期补历史题材")
    with store.locked("themes", root):
        target = store.side_dir(root) / "themes" / f"{day}.json.gz"
        partial = store.side_dir(root) / "themes" / f".partial-{day}.json.gz"
        data = store.read_json(partial) or {"date": day, "themes": {}, "boards": None}
        if data.get("boards") is None:
            boards = []
            for kind in KINDS:
                for row in _pages(RANK_URL, {"board_type": kind, "sort_type": "priceRatio", "direct": "down"}, get, pause):
                    if row.get("code") and row.get("name"):
                        boards.append([str(row["code"]), str(row["name"]).strip(), KINDS[kind]])
                time.sleep(pause)
            if len(boards) < 100:
                raise RuntimeError(f"腾讯板块榜只返回 {len(boards)} 个板块，不像完整的榜")
            data["boards"] = boards
        done = {v["code"] for v in data["themes"].values()}
        failed = 0
        for n, (code, name, kind) in enumerate(data["boards"]):
            if code in done:
                continue
            try:
                rows = _pages(MEMBERS_URL, {"_appver": "11.17.0", "board_code": code, "sort_type": "priceRatio", "direct": "down"}, get, pause)
            except Exception as exc:  # noqa: BLE001 - 单个板块失败先跳过，最后看总数
                failed += 1
                log(f"{name} 成分股没取到：{type(exc).__name__}: {exc}")
                if failed > 30:
                    store.write_json(partial, data)
                    raise RuntimeError("取不到成分股的板块太多，先停下；再跑一次会接着来") from exc
                continue
            members = sorted({m.group(1) for m in (SYMBOL.fullmatch(str(r.get("code") or "")) for r in rows) if m})
            key = name if name not in data["themes"] else f"{name}（{KIND_LABEL[kind]}）"
            data["themes"][key] = {"code": code, "kind": kind, "members": members}
            if (n + 1) % 50 == 0:
                store.write_json(partial, data)
                store.progress("themes", root, done=n + 1, total=len(data["boards"]))
                log(f"题材成分 {n + 1}/{len(data['boards'])}")
            time.sleep(pause)
        fetched_at = datetime.now(TZ_SH)
        if fetched_at.date().isoformat() != day:
            raise SnapshotDateError("取题材成分时已跨日，请重新抓取当天快照")
        out = {"date": day, "source": "腾讯板块成分（概念 + 申万二级行业），当前口径",
               "fetched_at": fetched_at.isoformat(timespec="seconds"), "themes": data["themes"]}
        store.write_json(target, out)
        try:
            partial.unlink()
        except OSError:
            pass
        return {"date": day, "themes": len(out["themes"]), "failed": failed}


def snapshot_days(root: Optional[Path] = None) -> list[str]:
    base = store.side_dir(root) / "themes"
    return sorted(p.name[:10] for p in base.glob("[0-9]*.json.gz")) if base.is_dir() else []


# 不是题材的统计类板块（按昨天的涨停、业绩预告、股东身份、分红破净这类属性圈的），不进题材表
NOT_A_THEME = re.compile(r"^昨日|^ST概念$|预增$|预减$|业绩反转$|重仓$|持股$|^举牌|^AB股$|^AH股$|高送转|高股息|破净|^茅指数$|次新股|回购增持")


@lru_cache(maxsize=4)
def _universe(path: str, mtime_ns: int) -> dict:
    file = Path(path)
    data = store.read_json(file) or {}
    # 旧版允许给当前成分传入过去日期。不能把这类晚于署名日才抓取的文件用于回测。
    day = file.name[:10]
    if data.get("date") != day or str(data.get("fetched_at") or "")[:10] > day:
        return {}
    themes: dict[str, dict] = {}
    by_code: dict[str, list[str]] = {}
    for name, item in (data.get("themes") or {}).items():
        members = item.get("members") or []
        if item.get("kind") == "concept" and (not MIN_SIZE <= len(members) <= MAX_SIZE or NOT_A_THEME.search(name)):
            continue
        if not members:
            continue
        themes[name] = {"kind": item.get("kind") or "concept", "members": members}
        for code in members:
            by_code.setdefault(code, []).append(name)
    return {"themes": themes, "by_code": by_code} if themes else {}


def membership(day: str, root: Optional[Path] = None) -> Optional[dict]:
    """用不晚于该交易日的最近有效快照。保留原始快照日，找不到则留缺。"""
    for ref in reversed(snapshot_days(root)):
        if ref > day:
            continue
        path = store.side_dir(root) / "themes" / f"{ref}.json.gz"
        try:
            universe = _universe(str(path), path.stat().st_mtime_ns)
        except OSError:
            continue
        if universe:
            return {"ref": ref, "approx": False, **universe}
    return None
