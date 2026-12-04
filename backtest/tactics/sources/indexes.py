"""指数成分（股票池「指数成分」用）：中证 / 国证官网最近公布的成分文件。

取数用仓库现有的 `sources.astock_ported.index_constituents`（服务层 `index_constituents` 端点背后的同一个函数），
指数清单和 `orchestrator/src/finance/candidates.ts` 的 INDEX_UNIVERSES 一致。
落盘 `<side>/index/<id>.json`：{"id", "code", "as_of"（成分文件上写的日期）, "fetched_at", "codes": [...]}。
同一天只取一次；取不到时用上一次存下的那份并写明，一份都没有就是缺数据。

成分只有「现在」这一份：回测里更早的日子也按它判，历史上调进调出的看不到，存在前视（规则文字和报告里写明）。
"""
from __future__ import annotations

import time
from datetime import date
from pathlib import Path
from typing import Any, Callable, Optional

from backtest.tactics.sources import store

INDEXES: list[dict[str, str]] = [
    {"id": "hs300", "code": "000300", "provider": "csi", "label": "沪深300"},
    {"id": "a500", "code": "000510", "provider": "csi", "label": "中证A500"},
    {"id": "zz500", "code": "000905", "provider": "csi", "label": "中证500"},
    {"id": "zz1000", "code": "000852", "provider": "csi", "label": "中证1000"},
    {"id": "zz2000", "code": "932000", "provider": "csi", "label": "中证2000"},
    {"id": "sz50", "code": "000016", "provider": "csi", "label": "上证50"},
    {"id": "kc50", "code": "000688", "provider": "csi", "label": "科创50"},
    {"id": "cyb", "code": "399006", "provider": "cni", "label": "创业板指"},
]
BY_ID = {i["id"]: i for i in INDEXES}
MIN_MEMBERS = 10           # 成分文件少于这么多只，当成残缺


def path(index_id: str, root: Optional[Path] = None) -> Path:
    return store.side_dir(root) / "index" / f"{index_id}.json"


def _fetch(code: str, provider: str) -> tuple[list[str], Optional[str]]:
    store.use_scripts()
    from sources.astock_ported import index_constituents
    frame = index_constituents(code, provider)
    codes = sorted({str(c).zfill(6) for c in frame["code"].tolist()})
    days = sorted({str(d)[:10] for d in frame["date"].tolist() if d is not None})
    return codes, days[-1] if days else None


def members(index_id: str, *, root: Optional[Path] = None, today: Optional[date] = None,
            fetch: Callable[[str, str], tuple[list[str], Optional[str]]] = _fetch) -> dict[str, Any]:
    """→ {"id", "label", "codes": frozenset 或 None, "as_of", "fetched_at", "stale": bool, "error": str 或 None}。"""
    spec = BY_ID[index_id]
    today = today or date.today()
    file = path(index_id, root)
    cached = store.read_json(file)
    cached = cached if isinstance(cached, dict) and isinstance(cached.get("codes"), list) else None
    out: dict[str, Any] = {"id": index_id, "label": spec["label"], "codes": None, "as_of": None, "fetched_at": None,
                           "stale": False, "error": None}
    if cached and str(cached.get("fetched_at", ""))[:10] == today.isoformat():
        return {**out, "codes": frozenset(cached["codes"]), "as_of": cached.get("as_of"), "fetched_at": cached.get("fetched_at")}
    try:
        codes, as_of = fetch(spec["code"], spec["provider"])
        if len(codes) < MIN_MEMBERS:
            raise RuntimeError(f"成分文件里只认出 {len(codes)} 只")
        stamp = time.strftime("%Y-%m-%dT%H:%M:%S")
        try:
            store.write_json(file, {"id": index_id, "code": spec["code"], "as_of": as_of, "fetched_at": stamp, "codes": codes})
        except OSError:
            pass
        return {**out, "codes": frozenset(codes), "as_of": as_of, "fetched_at": stamp}
    except Exception as exc:  # noqa: BLE001 - 官网文件慢、偶尔超时：退回上一次存下的
        reason = f"{type(exc).__name__}: {exc}"[:160]
        if cached:
            return {**out, "codes": frozenset(cached["codes"]), "as_of": cached.get("as_of"),
                    "fetched_at": cached.get("fetched_at"), "stale": True, "error": reason}
        return {**out, "error": reason}
