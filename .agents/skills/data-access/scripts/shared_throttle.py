"""跨进程共享的节流状态:最小请求间隔 + 入口冷却表。

为什么需要(后端审查 §4.1 / §4.3):
- 以前每次取数是一个新 Python 进程,模块级的限流器(`_RateLimiter`)和腾讯 K 线入口冷却表
  (`astock_ported._tencent_host_down_until`)随进程消失 —— 下一次请求又从被限流的入口开始,形同虚设。
- 现在页面 / 后台取数改走常驻进程池(`fetch_endpoint.py --serve`,2–4 个进程),研究编排仍是一次一进程。
  进程内状态只在一个进程里成立;要让"同一个源的间隔 / 冷却"在**池里各进程之间、以及和研究子进程之间**
  都成立,状态必须放在进程之外。

做法与东财串行锁(common._em_serial)同一套:每个键一个小文件,文件锁(POSIX flock / Windows 字节锁)
覆盖"读 → 判断 / 等待 → 写",内容是 JSON。目录默认与东财锁相同(系统临时目录;macOS 按用户隔离),
可用环境变量 VRA_THROTTLE_DIR 改(测试也用它)。

失败策略:状态文件读写失败(权限、被占、损坏)时**退回进程内状态**,不让取数因为节流簿记失败而失败 ——
退回后的行为就是以前的行为,不会比以前更差。

钟走快过:这些文件记的是墙上时刻(只有它能跨进程、跨重启对得上)。电脑的钟快了几小时、后来校准回来(双系统切换、
休眠醒来都会这样),文件里就留着「将来」的时刻,照着算要一直等到那一刻。所以等待最多一个间隔,冷却写得比 LONGEST 还远的不认。
"""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
from collections.abc import Iterator, MutableMapping
from contextlib import contextmanager
from typing import Any, Optional

from common import _lock_em_file, _unlock_em_file

_PREFIX = "vibe-research-agent-throttle-"
_KEY_RE = re.compile(r"[^A-Za-z0-9_.-]+")
_local_lock = threading.Lock()


def throttle_dir() -> str:
    return os.environ.get("VRA_THROTTLE_DIR") or tempfile.gettempdir()


def _path(key: str) -> str:
    return os.path.join(throttle_dir(), _PREFIX + _KEY_RE.sub("_", key)[:80] + ".json")


@contextmanager
def _locked(key: str) -> Iterator[Any]:
    """拿到 key 对应状态文件的排他锁;yield 打开的文件对象(a+ 模式,可读可写)。"""
    path = _path(key)
    flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags, 0o600)   # 不跟随符号链接:防共享临时目录里被预置链接截断别的文件
    with _local_lock, os.fdopen(fd, "a+") as f:
        _lock_em_file(f)
        try:
            yield f
        finally:
            _unlock_em_file(f)


def _read(f: Any) -> dict:
    f.seek(0)
    text = f.read().strip()
    try:
        data = json.loads(text) if text else {}
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _write(f: Any, data: dict) -> None:
    f.seek(0)
    f.truncate()
    f.write(json.dumps(data, ensure_ascii=False))
    f.flush()


def interval_wait(key: str, min_interval: float, fallback: Optional[list] = None) -> None:
    """保证同一 key 两次放行之间至少隔 min_interval 秒(跨进程)。等待发生在锁内,所以并发调用者依次放行。

    fallback:状态文件不可用时使用的进程内 [上次放行时刻](单元素列表)。"""
    try:
        with _locked(key) as f:
            data = _read(f)
            last = float(data.get("last") or 0.0)
            gap = min_interval - (time.time() - last)
            if gap > 0:
                time.sleep(min(gap, min_interval))   # 最多等一个间隔:见文件头「钟走快过」
            _write(f, {"last": time.time()})
            return
    except OSError:
        pass
    box = fallback if fallback is not None else [0.0]
    gap = min_interval - (time.time() - box[0])
    if gap > 0:
        time.sleep(min(gap, min_interval))
    box[0] = time.time()


class SharedDeadlines(MutableMapping):
    """键 → 截止时刻(epoch 秒)的跨进程字典,用于"某入口失败后冷却到某时刻"。

    行为与普通 dict 一致(get / [] / 赋值 / 删除),只是读写落在共享状态文件里;
    已过期的条目在写入时顺手清掉,文件不会无限增长。文件不可用时退回进程内 dict。"""

    # 没有哪个冷却这么久(秒);写得更远的不认,见文件头「钟走快过」
    LONGEST = 3600.0

    def __init__(self, key: str, initial: Optional[dict] = None):
        self._key = key
        self._mem: dict = dict(initial or {})

    def _load(self) -> dict:
        try:
            with _locked(self._key) as f:
                far = time.time() + self.LONGEST
                return {k: float(v) for k, v in _read(f).items() if isinstance(v, (int, float)) and v <= far}
        except OSError:
            return dict(self._mem)

    def __getitem__(self, k: str) -> float:
        return self._load()[k]

    def __setitem__(self, k: str, v: float) -> None:
        self._mem[k] = float(v)
        try:
            with _locked(self._key) as f:
                now = time.time()
                data = {kk: vv for kk, vv in _read(f).items() if isinstance(vv, (int, float)) and vv > now}
                data[k] = float(v)
                _write(f, data)
        except OSError:
            pass

    def __delitem__(self, k: str) -> None:
        self._mem.pop(k, None)
        try:
            with _locked(self._key) as f:
                data = _read(f)
                data.pop(k, None)
                _write(f, data)
        except OSError:
            pass

    def __iter__(self) -> Iterator[str]:
        return iter(self._load())

    def __len__(self) -> int:
        return len(self._load())


class SharedStamp:
    """形如 `[上次时刻]` 的单元素列表(上游代码按 `x[0]` 读写),落在共享状态文件里。"""

    def __init__(self, key: str, initial: float = 0.0):
        self._key = key
        self._mem = float(initial)

    def __getitem__(self, i: int) -> float:
        if i != 0:
            raise IndexError(i)
        try:
            with _locked(self._key) as f:
                return min(float(_read(f).get("last") or 0.0), time.time())
        except (OSError, ValueError, TypeError):
            return self._mem

    def __setitem__(self, i: int, v: float) -> None:
        if i != 0:
            raise IndexError(i)
        self._mem = float(v)
        try:
            with _locked(self._key) as f:
                _write(f, {"last": float(v)})
        except OSError:
            pass


# 上游生成文件(sources/astock_ported.py,由 datasources/port_astock.py 生成,不手改)里的进程内节流状态:
# 模块名 → {属性名: 构造共享替身的函数}。取数器导入端点模块后调用 install(),把这些属性换成共享版本。
_SHARED_ATTRS: dict = {
    "sources.astock_ported": {
        "_tencent_host_down_until": lambda cur: SharedDeadlines("tencent-kline-host-cooldown", cur if isinstance(cur, dict) else None),
        "_sina_report_last": lambda cur: SharedStamp("sina-report-interval", float(cur[0]) if isinstance(cur, list) and cur else 0.0),
    },
}


def install(modules: Optional[dict] = None) -> list:
    """把已导入模块里的进程内节流状态换成跨进程共享版本。可重复调用(已换过的跳过)。返回本次换掉的属性名。"""
    import sys

    done = []
    for mod_name, attrs in (_SHARED_ATTRS if modules is None else modules).items():
        mod = sys.modules.get(mod_name)
        if mod is None:
            continue
        for attr, make in attrs.items():
            cur = getattr(mod, attr, None)
            if cur is None or isinstance(cur, (SharedDeadlines, SharedStamp)):
                continue
            setattr(mod, attr, make(cur))
            done.append(f"{mod_name}.{attr}")
    return done
