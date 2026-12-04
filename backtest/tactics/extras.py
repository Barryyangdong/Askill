"""面板之外的三类读数：在我的自选里、指数成分、市盈率(TTM) / 市净率。

它们不在日线面板文件里（自选是本机台账、成分是官网文件、估值是腾讯行情快照），按请求装进一个 Extra，
引擎取值时问它。一次 CLI 调用只跑一个请求，所以用模块级的「当前 Extra」，不改引擎、模式的构造参数。

- 自选：由服务端随请求带来（`context.watchlist`，只含 6 位代码），这里不读台账。没带就是缺数据。
- 指数成分：只取规则里点到的那几个指数（sources/indexes.py）。
- 估值：规则里用到市盈率或市净率时，本机最近一份快照早于面板最后一天就取一轮新的（sources/valuation.py）。

自选和指数成分都只有「现在」这一份，回测里更早的日子也按它判，存在前视；估值只有取过快照的日子是原值，
其余日子回推。这几句写进报告说明（notes）。
"""
from __future__ import annotations

import re
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from typing import Any, Callable, Iterator, Optional

from backtest.tactics.sources import indexes as index_src
from backtest.tactics.sources import valuation as val_src

WATCH = "in_watchlist"
INDEX = "index_member"
VALUATION = ("pe_ttm", "pb")
IDS = (WATCH, INDEX, *VALUATION)
CODE_RE = re.compile(r"^\d{6}$")
MAX_WATCH = 5000


def used(obj: Any) -> tuple[set[str], set[str]]:
    """一条战法（或一个模式）里用到的指标 id，和「指数成分」条件里点到的指数。"""
    inds: set[str] = set()
    wanted: set[str] = set()

    def walk(node: Any, key: str = "") -> None:
        if isinstance(node, dict):
            ind = node.get("ind")
            if isinstance(ind, str):
                inds.add(ind)
                if ind == INDEX:
                    value = node.get("value")
                    for v in (value if isinstance(value, list) else [value]):
                        if isinstance(v, str) and v in index_src.BY_ID:
                            wanted.add(v)
            if key == "rank" and isinstance(node.get("by"), str):
                inds.add(node["by"])
            for k, v in node.items():
                walk(v, k)
        elif isinstance(node, list):
            for v in node:
                walk(v, key)
    walk(obj)
    return inds, wanted


def _clean(text: str) -> str:
    text = re.sub(r"https?://\S+", "[远程地址]", text)
    return re.sub(r"(?:[A-Za-z]:[\\/]|/(?:Users|home|tmp|private|var|opt)/)[^\s，；。]+", "[本地路径]", text)


class Extra:
    def __init__(self, *, watch: Optional[frozenset[str]] = None, watch_given: bool = False,
                 indexes: Optional[dict[str, dict]] = None, valuation: Optional[val_src.Valuation] = None,
                 val_info: Optional[dict] = None, used_ids: Optional[set[str]] = None):
        self.watch = watch
        self.watch_given = watch_given
        self.indexes = indexes or {}
        self.valuation = valuation
        self.val_info = val_info
        self.used = used_ids or set()

    # ── 取值 ──

    def index_of(self, code: str, value: Any) -> Optional[list[str]]:
        """这只股票属于条件里点到的哪几个指数；其中有一个指数的成分没取到就是缺数据。"""
        wanted = value if isinstance(value, list) else [value]
        out: list[str] = []
        for index_id in wanted:
            info = self.indexes.get(str(index_id))
            if info is None or info.get("codes") is None:
                return None
            if code in info["codes"]:
                out.append(str(index_id))
        return out

    def value(self, ind: str, code: str, day: str, row: dict, cond_value: Any = None) -> Any:
        if ind == WATCH:
            return None if self.watch is None else code in self.watch
        if ind == INDEX:
            return self.index_of(code, cond_value)
        if ind in VALUATION:
            return None if self.valuation is None else self.valuation.value(ind, code, day, row)
        return None

    def missing_reason(self, ind: str, code: str, day: str, cond_value: Any = None) -> Optional[str]:
        if ind == WATCH:
            return "没有拿到自选名单" if self.watch is None else None
        if ind == INDEX:
            wanted = cond_value if isinstance(cond_value, list) else [cond_value]
            bad = [self.indexes.get(str(i)) or {"label": str(i)} for i in wanted]
            bad = [b for b in bad if b.get("codes") is None]
            return "、".join(f"{b['label']}成分没取到" for b in bad) or None
        if ind in VALUATION:
            if self.valuation is None:
                return "本机还没有取到过市盈率、市净率（腾讯行情没取成）"
            return self.valuation.missing_reason(ind, code, day)
        return None

    # ── 说明 ──

    def notes(self, *, history: bool, day: Optional[str] = None) -> list[str]:
        """history = 回测（更早的日子也按现在的名单判，要写前视）；day = 今日入选看的那一天。"""
        out: list[str] = []
        if WATCH in self.used:
            if self.watch is None:
                out.append("没有拿到自选名单，「在我的自选里」这一条按缺数据处理")
            elif history:
                out.append(f"「在我的自选里」按现在的自选名单（{len(self.watch)} 只）判，回测里更早的日子也用这份名单，存在前视")
        if INDEX in self.used:
            for info in self.indexes.values():
                if info.get("codes") is None:
                    out.append(f"{info['label']}成分没取到（{_clean(str(info.get('error') or '原因不明'))}），「指数成分」这一条按缺数据处理")
                elif info.get("stale"):
                    out.append(f"{info['label']}成分今天没取成，用的是 {str(info.get('fetched_at') or '')[:10]} 存下的那份")
            got = [i for i in self.indexes.values() if i.get("codes") is not None]
            if got:
                listed = "、".join(f"{i['label']}（{i.get('as_of') or '日期不明'}，{len(i['codes'])} 只）" for i in got)
                tail = "；回测里更早的日子也用这份名单，历史上调进调出的看不到，存在前视" if history else ""
                out.append(f"指数成分按中证 / 国证官网最近公布的名单判：{listed}{tail}")
        if self.used & set(VALUATION):
            info = self.val_info or {}
            val = self.valuation
            if not val:
                out.append(f"市盈率、市净率没取到（{_clean(str(info.get('error') or '原因不明'))}），用到它们的条件按缺数据处理")
            else:
                if info.get("error"):
                    out.append(f"这次没取成新的腾讯行情（{_clean(str(info['error']))}），市盈率、市净率用的是 {val.ref_day} 那份")
                if history:
                    out.append(f"市盈率、市净率只有取过腾讯行情快照的 {len(val.days)} 天（最近 {val.ref_day}）是原值，其余日子按每股收益、"
                               "每股净资产不变，用股价和总股本从最近一份快照回推：财报更新带来的变化看不到，用到比当天晚的快照时存在前视")
                elif day is not None and val.basis(day) != day:
                    out.append(f"市盈率、市净率用 {val.basis(day)} 的腾讯行情，按 {day} 的收盘价和总股本回推")
                elif day is not None:
                    out.append(f"市盈率、市净率是 {day} 腾讯行情的原值")
        return out


_ACTIVE = Extra()


def active() -> Extra:
    return _ACTIVE


@contextmanager
def use(extra: Extra) -> Iterator[Extra]:
    global _ACTIVE
    before, _ACTIVE = _ACTIVE, extra
    try:
        yield extra
    finally:
        _ACTIVE = before


def _panel_codes(root: Optional[Path]) -> tuple[Optional[str], list[tuple[str, str]]]:
    from backtest.tactics import panel
    days = panel.ready_days(root)
    if not days:
        return None, []
    data = panel.read_day(days[-1], root)
    cols = data["cols"]
    ci, mi = cols.index("code"), cols.index("mkt")
    return days[-1], [(r[ci], r[mi]) for r in data["rows"]]


def load(req: dict, *, root: Optional[Path] = None, today: Optional[date] = None,
         index_members: Callable[..., dict] = index_src.members,
         ensure_valuation: Callable[..., dict] = val_src.ensure) -> Extra:
    """按请求里的战法 / 模式装 Extra：没用到的不取。"""
    inds, wanted = used({"tactic": req.get("tactic"), "mode": req.get("mode")})
    if not inds & set(IDS):
        return Extra(used_ids=inds)
    raw = req.get("context")
    context: dict = raw if isinstance(raw, dict) else {}
    watch: Optional[frozenset[str]] = None
    given = isinstance(context.get("watchlist"), list)
    if WATCH in inds and given:
        watch = frozenset(str(c) for c in context["watchlist"][:MAX_WATCH] if isinstance(c, str) and CODE_RE.match(c))
    indexes = {i: index_members(i, root=root, today=today) for i in sorted(wanted)} if INDEX in inds else {}
    valuation: Optional[val_src.Valuation] = None
    info: Optional[dict] = None
    if inds & set(VALUATION):
        try:
            need, codes = _panel_codes(root)
        except (OSError, ValueError, KeyError):
            need, codes = None, []
        info = ensure_valuation(codes, need, root=root) if need and codes else {"fetched": False, "date": None, "error": "本机还没有面板"}
        valuation = val_src.Valuation(root)
        if not valuation:
            valuation = None
    return Extra(watch=watch, watch_given=given, indexes=indexes, valuation=valuation, val_info=info, used_ids=inds)
