"""演练开关:临时关掉某个来源,看候补能不能顶上。

编排器的 `node orchestrator/src/finance/source_drill.ts on <来源> <时长>` 写 `<数据根>/state/source-drill.json`
({来源: 到期时间 ISO},最长 2 小时,到点自动失效)。取数层每次请求前看一眼:请求的主机属于关掉的来源,
就当连不上(抛 SourceDrillBlocked,它同时是 requests 的 ConnectionError、urllib 的 URLError 和内置的 ConnectionError),由候补接手。

- 数据根来自环境变量 VRA_DATA_ROOT(编排器每次取数都给);没有这个变量就没有演练。
- 文件按修改时间缓存,每次请求只 stat 一下;读不出、格式不对、到期时间超过现在 + 2 小时的条目一律不算。
- `install()` 挂在 requests 的 HTTPAdapter.send 和 urllib 的 OpenerDirector.open 上:不经 _http.py、
  自己直接用 requests / urllib 的源函数(上游生成的模块等)也一样拦。
- 拦下的来源记在本进程的 `_blocked` 里,取数器每次取数前清空、取完收走(信封 extra.drill_blocked),
  编排器据此把这次失败记成「演练关掉」,不算来源故障。
"""
from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import urlsplit

DRILL_FILE = ("state", "source-drill.json")
MAX_SPAN_S = 2 * 3600
#: 来源 → 主机后缀(主机等于后缀或以「.后缀」结尾都算)
HOSTS: dict[str, tuple[str, ...]] = {
    "eastmoney": ("eastmoney.com",),
    "ths": ("10jqka.com.cn", "hexin.cn"),
    "tencent": ("qq.com", "gtimg.cn"),
    "sina": ("sina.com.cn", "sinajs.cn"),
}
LABELS = {"eastmoney": "东财", "ths": "同花顺", "tencent": "腾讯", "sina": "新浪"}
#: 拦下时的报错都以它开头;编排器和源函数据此认出「是演练关掉的,不是来源坏了」
MARK = "演练中"
_TZ_SH = timezone(timedelta(hours=8))

_lock = threading.Lock()
_cache: dict[str, Any] = {"key": None, "drills": {}}
_blocked: set[str] = set()


def drill_path() -> Optional[str]:
    root = os.environ.get("VRA_DATA_ROOT")
    return os.path.join(root, *DRILL_FILE) if root else None


def _load(path: str) -> dict[str, float]:
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except (OSError, ValueError):
        return {}
    out: dict[str, float] = {}
    if not isinstance(raw, dict):
        return out
    for src, until in raw.items():
        if src not in HOSTS or not isinstance(until, str):
            continue
        try:
            t = datetime.fromisoformat(until.replace("Z", "+00:00"))
        except ValueError:
            continue
        if t.tzinfo is None:
            continue
        out[src] = t.timestamp()
    return out


def active(now: Optional[float] = None) -> dict[str, float]:
    """此刻在演练里的来源 → 到期时刻(epoch 秒)。过期的、到期时间离现在超过 2 小时的不算。"""
    path = drill_path()
    if not path:
        return {}
    try:
        st = os.stat(path)
        key = (path, st.st_mtime_ns, st.st_size)
    except OSError:
        return {}
    with _lock:
        if _cache["key"] != key:
            _cache["key"], _cache["drills"] = key, _load(path)
        drills = dict(_cache["drills"])
    t = time.time() if now is None else now
    return {s: u for s, u in drills.items() if t < u <= t + MAX_SPAN_S + 60}


def source_of_host(host: str) -> Optional[str]:
    h = (host or "").lower().rstrip(".")
    for src, suffixes in HOSTS.items():
        if any(h == s or h.endswith("." + s) for s in suffixes):
            return src
    return None


def group_of(source_id: str) -> Optional[str]:
    """来源尝试里的编号(tencent / em_push2 / em_push2ex / ths / sina …)属于哪个演练来源。"""
    s = (source_id or "").lower()
    if s.startswith("em_") or s == "eastmoney":
        return "eastmoney"
    return s if s in HOSTS else None


def message(source: str, until: float) -> str:
    hm = datetime.fromtimestamp(until, _TZ_SH).strftime("%H:%M")
    return f"{MARK}：{LABELS.get(source, source)}已临时关掉（到 {hm}）"


def _error_bases() -> tuple:
    bases: list = []
    try:
        import requests
        bases.append(requests.exceptions.ConnectionError)
    except ImportError:  # 没装 requests 的环境只拦 urllib
        pass
    bases.append(urllib.error.URLError)
    bases.append(ConnectionError)
    return tuple(bases)


class SourceDrillBlocked(*_error_bases()):  # type: ignore[misc]
    """演练关掉的来源:当连不上处理(requests 的 ConnectionError、urllib 的 URLError、内置 ConnectionError 都认它)。"""

    def __init__(self, source: str, until: float):
        msg = message(source, until)
        OSError.__init__(self, msg)
        self.source, self.until = source, until
        self.reason = msg          # urllib.error.URLError 的字段
        self.response = None       # requests 异常的字段
        self.request = None

    def __str__(self) -> str:
        return self.reason

    def __reduce__(self):
        return (SourceDrillBlocked, (self.source, self.until))


def is_drill_error(exc: BaseException) -> bool:
    """这个异常(或它的起因)是不是演练关掉来源造成的。"""
    seen = 0
    e: Optional[BaseException] = exc
    while e is not None and seen < 8:
        if isinstance(e, SourceDrillBlocked) or MARK in str(e):
            return True
        e = e.__cause__ or e.__context__
        seen += 1
    return False


def check(url: str) -> None:
    """请求前调用:url 的主机属于演练中的来源就抛 SourceDrillBlocked,并记下拦过哪个来源。"""
    drills = active()
    if not drills:
        return
    try:
        host = urlsplit(str(url)).hostname or ""
    except ValueError:
        return
    src = source_of_host(host)
    if src and src in drills:
        with _lock:
            _blocked.add(src)
        raise SourceDrillBlocked(src, drills[src])


def take_blocked() -> list[str]:
    """收走从上次收走以来拦下过的来源(取数器每次取数前后各调一次)。"""
    with _lock:
        out = sorted(_blocked)
        _blocked.clear()
    return out


_installed = False


def install() -> None:
    """把检查挂到 requests 和 urllib 的发送口上(只挂一次)。"""
    global _installed
    if _installed:
        return
    _installed = True
    try:
        import requests.adapters

        send = requests.adapters.HTTPAdapter.send

        def guarded_send(self, request, *args, **kwargs):  # type: ignore[no-untyped-def]
            check(getattr(request, "url", "") or "")
            return send(self, request, *args, **kwargs)

        requests.adapters.HTTPAdapter.send = guarded_send  # type: ignore[method-assign]
    except ImportError:
        pass
    opener_open = urllib.request.OpenerDirector.open

    def guarded_open(self, fullurl, *args, **kwargs):  # type: ignore[no-untyped-def]
        check(fullurl.full_url if isinstance(fullurl, urllib.request.Request) else fullurl)
        return opener_open(self, fullurl, *args, **kwargs)

    urllib.request.OpenerDirector.open = guarded_open  # type: ignore[method-assign]
