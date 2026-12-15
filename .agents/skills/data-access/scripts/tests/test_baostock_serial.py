"""baostock 会话跨进程串行：同一个匿名账号再登录会把正在用的会话挤掉（「用户未登录」），
辩论资料包里技术指标和公司资料同时取时撞上过。bs_serial 从登录到登出拿着一把文件锁，后来的等前一个登出。全部离线。"""
from __future__ import annotations

import sys
import threading
import time
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
import common  # noqa: E402
from sources import baostock_src  # noqa: E402


def test_bs_serial_second_session_waits(tmp_path, monkeypatch):
    monkeypatch.setattr(common, "BS_LOCK_PATH", str(tmp_path / "bs.lock"))
    spans: list[tuple[str, float, float]] = []

    def session(name: str) -> None:
        with common.bs_serial():
            t0 = time.monotonic()
            time.sleep(0.2)
            spans.append((name, t0, time.monotonic()))

    a = threading.Thread(target=session, args=("a",))
    b = threading.Thread(target=session, args=("b",))
    a.start(); time.sleep(0.05); b.start()
    a.join(); b.join()
    (first, _s1, e1), (_second, s2, _e2) = sorted(spans, key=lambda x: x[1])
    assert first == "a"
    assert s2 >= e1, "第二个会话要等第一个登出后才开始"


def test_bs_session_holds_lock_from_login_to_logout(tmp_path, monkeypatch):
    monkeypatch.setattr(common, "BS_LOCK_PATH", str(tmp_path / "bs.lock"))
    seen: list[str] = []

    class FakeBs:
        def login(self):
            seen.append("login")
            # 登录期间别人拿不到锁
            got = threading.Event()

            def other():
                with common.bs_serial():
                    got.set()

            t = threading.Thread(target=other, daemon=True)
            t.start()
            assert not got.wait(0.15)
            seen.append("blocked")
            self._t, self._got = t, got
            return type("R", (), {"error_code": "0", "error_msg": ""})()

        def logout(self):
            seen.append("logout")

    fake = FakeBs()
    monkeypatch.setitem(sys.modules, "baostock", fake)
    with baostock_src.bs_session():
        pass
    assert fake._got.wait(1.0), "登出后别人能拿到锁"
    assert seen == ["login", "blocked", "logout"]


def test_bs_harden_closed_connection_returns_instead_of_spinning(monkeypatch):
    """服务器把连接断了(另一个会话登录把它挤掉):SDK 原来的收包循环收到空字节会原地空转、CPU 跑满不返回。"""
    import pytest
    su = pytest.importorskip("baostock.util.socketutil")
    import baostock.common.context as context

    class Closed:
        def settimeout(self, _t): pass
        def send(self, _b): return 0
        def recv(self, _n): return b""

    monkeypatch.setattr(su, "_vra_hardened", False, raising=False)
    monkeypatch.setattr(su, "send_msg", su.send_msg)
    monkeypatch.setattr(context, "default_socket", Closed(), raising=False)
    common.bs_harden()
    t0 = time.monotonic()
    assert su.send_msg("x") is None
    assert time.monotonic() - t0 < 1.0
