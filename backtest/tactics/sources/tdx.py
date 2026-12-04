"""通达信行情服务器（mootdx，TCP 7709）的连接。2026-09 起公开服务器的 K 线返回空，但历史逐笔、除权除息与股本变迁、
财务快照仍然正常（2026-12-03 实测 10 台服务器都是这样）。"""
from __future__ import annotations

import socket
from typing import Any

SERVERS = [("119.97.185.59", 7709), ("124.70.133.119", 7709), ("116.205.183.150", 7709), ("123.60.73.44", 7709),
           ("116.205.163.254", 7709), ("121.36.225.169", 7709), ("123.60.70.228", 7709), ("124.71.9.153", 7709),
           ("110.41.147.114", 7709), ("124.71.187.122", 7709), ("180.153.18.170", 7709), ("60.191.117.167", 7709)]


def _alive(ip: str, port: int) -> bool:
    try:
        with socket.create_connection((ip, port), timeout=2.0):
            return True
    except OSError:
        return False


def connect(skip: int = 0) -> Any:
    """连一台能取到历史逐笔的服务器。skip：从候选的第几台试起（多线程时各用各的）。"""
    import logging

    from mootdx.quotes import Quotes
    logging.getLogger("mootdx").setLevel(logging.ERROR)
    last: Exception = RuntimeError("没有可用的通达信服务器")
    for n in range(len(SERVERS)):
        ip, port = SERVERS[(skip + n) % len(SERVERS)]
        if not _alive(ip, port):
            continue
        try:
            client = Quotes.factory(market="std", server=(ip, port))
            probe = client.xdxr(symbol="600519")
            if probe is not None and len(probe):
                return client
        except Exception as exc:  # noqa: BLE001 - 换下一台
            last = exc
    raise RuntimeError(f"通达信服务器都连不上或取不到数：{type(last).__name__}: {last}")
