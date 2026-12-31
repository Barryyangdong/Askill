"""fetch_endpoint.py --serve(常驻模式)与跨进程节流状态。全部离线:假源包 + 临时注册表。"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, SCRIPTS)

import shared_throttle  # noqa: E402


def _fake_pkg(tmp_path):
    pkg = tmp_path / "vra_serve_pkg"
    pkg.mkdir()
    (pkg / "__init__.py").write_text("")
    (pkg / "src.py").write_text(
        "import os, sys\n"
        "from sources._http import record_raw\n"
        "def fetch(code, n=1, tag=None, mode='ok'):\n"
        "    print('noise on stdout')\n"
        "    print('noise on stderr', file=sys.stderr)\n"
        "    if mode == 'exit':\n"
        "        sys.exit(9)\n"
        "    if mode == 'boom':\n"
        "        raise RuntimeError('boom')\n"
        "    record_raw(b'{\"x\":1}', 'json', 'fake://x')\n"
        "    return {'code': code, 'n': n, 'tag': os.environ.get('VRA_FAKE_AUTH', 'unset') if tag == 'env' else tag, 'pid': os.getpid()}\n")
    (pkg / "map.py").write_text(
        "from sources.mappers import ev, out\n"
        "def m(result, ctx):\n"
        "    return out([ev(ctx, 'fake_n', result['n'], '个', '2026-01-01', currency='n/a', note=str(result['tag']) + '|' + str(result['pid']))])\n")
    reg = {"version": "t", "endpoints": [
        {"id": "fake_ep", "title": "t", "layer": "t", "market": ["CN"], "source": "fake", "compliance": "t", "module": "vra_serve_pkg.src",
         "function": "fetch", "symbol_kind": "cn6", "stages": {}, "enabled": True, "mapper": "m", "mapper_module": "vra_serve_pkg.map",
         "args": {"n": 7, "tag": None}},
        {"id": "fake_auth", "title": "t", "layer": "t", "market": ["CN"], "source": "fake", "compliance": "t", "module": "vra_serve_pkg.src",
         "function": "fetch", "symbol_kind": "cn6", "stages": {}, "enabled": True, "mapper": "m", "mapper_module": "vra_serve_pkg.map",
         "auth_env": "VRA_FAKE_AUTH", "args": {"tag": "env"}},
    ]}
    rp = tmp_path / "registry.json"
    rp.write_text(json.dumps(reg))
    out_dir = tmp_path / "run"
    (out_dir / "fetch").mkdir(parents=True)
    (out_dir / "raw").mkdir()
    env = dict(os.environ, PYTHONPATH=str(tmp_path) + os.pathsep + SCRIPTS)
    env.pop("VRA_FAKE_AUTH", None)
    return rp, out_dir, env


class Worker:
    def __init__(self, rp, env):
        self.p = subprocess.Popen([sys.executable, os.path.join(SCRIPTS, "fetch_endpoint.py"), "--serve", "--registry", str(rp)],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", env=env)
        self.ready = json.loads(self.p.stdout.readline())

    def call(self, req) -> dict:
        self.p.stdin.write((req if isinstance(req, str) else json.dumps(req)) + "\n")
        self.p.stdin.flush()
        return json.loads(self.p.stdout.readline())

    def close(self) -> int:
        self.p.stdin.close()
        code = self.p.wait(timeout=10)
        self.p.stdout.close()
        self.p.stderr.close()
        return code


def test_serve_handshake_and_many_requests_in_one_process(tmp_path):
    rp, out_dir, env = _fake_pkg(tmp_path)
    w = Worker(rp, env)
    try:
        assert w.ready["ready"] is True and w.ready["protocol"] == 1 and w.ready["pid"] == w.p.pid
        pids = set()
        for i in range(5):
            r = w.call({"id": i, "endpoint": "fake_ep", "symbol": "sz300308", "args": {"n": i}, "out_dir": str(out_dir)})
            assert r["id"] == i and r["exit_code"] == 0, r
            env_ = r["envelope"]
            assert env_["status"] == "ok" and env_["symbol"] == "300308" and env_["market"] == "SZ"
            assert env_["evidence"][0]["value"] == i
            # 源函数的 print 不混进协议行,而是随应答带回
            assert "noise on stdout" in r["stderr"] and "noise on stderr" in r["stderr"]
            assert os.path.exists(out_dir / env_["extra"]["raw_files"][0])
            pids.add(env_["evidence"][0]["note"].split("|")[1])
        assert pids == {str(w.p.pid)}   # 都在同一个常驻进程里处理
        assert json.loads((out_dir / "fetch" / "fake_ep.json").read_text())["evidence"][0]["value"] == 4
    finally:
        assert w.close() == 0   # stdin 关闭即正常退出


def test_serve_matches_argv_mode(tmp_path):
    rp, out_dir, env = _fake_pkg(tmp_path)
    argv = subprocess.run([sys.executable, os.path.join(SCRIPTS, "fetch_endpoint.py"), "--endpoint", "fake_ep", "--symbol", "300308",
                           "--registry", str(rp), "--out-dir", str(out_dir), "--args", '{"n": 3, "tag": "t"}'], capture_output=True, text=True, env=env)
    # argv 模式下源函数的 print 会混在 stdout 的信封前面(常驻模式恰好把它隔开了),这里读落盘的信封
    a = json.loads((out_dir / "fetch" / "fake_ep.json").read_text())
    w = Worker(rp, env)
    try:
        r = w.call({"id": "x", "endpoint": "fake_ep", "symbol": "300308", "args": {"n": 3, "tag": "t"}, "out_dir": str(out_dir)})
    finally:
        w.close()
    b = r["envelope"]
    assert r["exit_code"] == argv.returncode == 0
    strip = lambda d: {k: v for k, v in d.items() if k not in ("fetched_at", "evidence", "extra")}  # noqa: E731
    assert strip(a) == strip(b)
    assert [e["value"] for e in a["evidence"]] == [e["value"] for e in b["evidence"]]
    assert sorted(a["extra"]) == sorted(b["extra"])


def test_serve_survives_errors_exit_and_bad_lines(tmp_path):
    rp, out_dir, env = _fake_pkg(tmp_path)
    w = Worker(rp, env)
    try:
        bad = w.call("not json")
        assert bad["exit_code"] == 1 and bad["envelope"] is None and bad["error"]
        missing = w.call({"id": 1})
        assert missing["id"] == 1 and missing["exit_code"] == 1 and "endpoint" in missing["error"]
        # 源函数里的 sys.exit 不能让常驻进程退出
        ex = w.call({"id": 2, "endpoint": "fake_ep", "symbol": "300308", "args": {"mode": "exit"}, "out_dir": str(out_dir)})
        assert ex["id"] == 2 and ex["exit_code"] == 1 and "SystemExit" in ex["error"]
        # 源函数抛异常 = 失败信封(与 argv 模式一致,退出码 3)
        boom = w.call({"id": 3, "endpoint": "fake_ep", "symbol": "300308", "args": {"mode": "boom"}, "out_dir": str(out_dir)})
        assert boom["exit_code"] == 3 and boom["envelope"]["status"] == "failed"
        unknown = w.call({"id": 4, "endpoint": "no_such", "out_dir": str(out_dir)})
        assert unknown["exit_code"] == 3 and "注册表无端点" in unknown["envelope"]["errors"][0]["error"]
        ok = w.call({"id": 5, "endpoint": "fake_ep", "symbol": "300308", "out_dir": str(out_dir)})
        assert ok["exit_code"] == 0
    finally:
        assert w.close() == 0


def test_serve_request_env_is_scoped_to_one_request(tmp_path):
    rp, out_dir, env = _fake_pkg(tmp_path)
    w = Worker(rp, env)
    try:
        r = w.call({"id": 1, "endpoint": "fake_auth", "symbol": "300308", "out_dir": str(out_dir), "env": {"VRA_FAKE_AUTH": "secret-value"}})
        assert r["exit_code"] == 0 and r["envelope"]["evidence"][0]["note"].startswith("secret-value|")
        # 下一次没带 → 变量已恢复(未设置),端点守卫照常拦下
        r2 = w.call({"id": 2, "endpoint": "fake_auth", "symbol": "300308", "out_dir": str(out_dir)})
        assert r2["exit_code"] == 3 and "VRA_FAKE_AUTH" in r2["envelope"]["errors"][0]["error"]
    finally:
        w.close()
    # 常驻进程启动时就有的变量:请求里给 null = 本次看不到,下一次恢复
    w = Worker(rp, dict(env, VRA_FAKE_AUTH="from-spawn"))
    try:
        r = w.call({"id": 1, "endpoint": "fake_auth", "symbol": "300308", "out_dir": str(out_dir), "env": {"VRA_FAKE_AUTH": None}})
        assert r["exit_code"] == 3
        r2 = w.call({"id": 2, "endpoint": "fake_auth", "symbol": "300308", "out_dir": str(out_dir)})
        assert r2["exit_code"] == 0 and r2["envelope"]["evidence"][0]["note"].startswith("from-spawn|")
    finally:
        w.close()


def test_serve_picks_up_registry_changes(tmp_path):
    rp, out_dir, env = _fake_pkg(tmp_path)
    w = Worker(rp, env)
    try:
        assert w.call({"id": 1, "endpoint": "fake_ep", "symbol": "300308", "out_dir": str(out_dir)})["envelope"]["evidence"][0]["value"] == 7
        reg = json.loads(rp.read_text())
        reg["endpoints"][0]["args"]["n"] = 11
        rp.write_text(json.dumps(reg))
        os.utime(rp, (time.time() + 5, time.time() + 5))
        assert w.call({"id": 2, "endpoint": "fake_ep", "symbol": "300308", "out_dir": str(out_dir)})["envelope"]["evidence"][0]["value"] == 11
    finally:
        w.close()


# ---------------- 跨进程节流状态 ----------------
_CHILD = """
import sys, time
sys.path.insert(0, {scripts!r})
import shared_throttle
for _ in range(3):
    shared_throttle.interval_wait("probe", {gap})
    print(time.time(), flush=True)
"""


def test_interval_wait_holds_across_processes(tmp_path):
    gap = 0.15
    code = _CHILD.format(scripts=SCRIPTS, gap=gap)
    procs = [subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True) for _ in range(2)]
    stamps = sorted(float(x) for p in procs for x in p.communicate(timeout=30)[0].split())
    assert len(stamps) == 6
    gaps = [b - a for a, b in zip(stamps, stamps[1:])]
    assert min(gaps) >= gap * 0.9, gaps   # 两个进程的 6 次放行之间都隔开了


def test_shared_deadlines_visible_to_other_process(tmp_path):
    d = shared_throttle.SharedDeadlines("cooldown-probe")
    d["https://a.example.invalid"] = time.time() + 60
    d["https://old.example.invalid"] = time.time() - 1
    d["https://b.example.invalid"] = time.time() + 60   # 写入时顺手清掉过期条目
    code = ("import sys; sys.path.insert(0, %r); import shared_throttle, time;"
            "d = shared_throttle.SharedDeadlines('cooldown-probe');"
            "print(d.get('https://a.example.invalid', 0) > time.time(), 'https://old.example.invalid' in d)") % SCRIPTS
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30).stdout.split()
    assert out == ["True", "False"]
    del d["https://a.example.invalid"]
    assert d.get("https://a.example.invalid", 0) == 0 and len(d) == 1


def test_a_clock_that_ran_fast_does_not_stall_everyone(tmp_path, monkeypatch):
    """电脑的钟走快过、后来校准回来了:文件里留着「将来」的时刻。最多再等一个间隔,冷却写得离谱地远的不认(2026-12-31:全机的东财取数停住)。"""
    import common

    future = time.time() + 23 * 3600
    monkeypatch.setattr(common, "EM_LOCK_PATH", str(tmp_path / "eastmoney.lock"))
    (tmp_path / "eastmoney.lock").write_text(str(future))
    for key in ("slow", "stamp"):
        Path(shared_throttle._path(key)).write_text(json.dumps({"last": future}))
    Path(shared_throttle._path("cooldown")).write_text(json.dumps({"h": future, "ok": time.time() + 60}))
    slept: list = []
    monkeypatch.setattr(time, "sleep", slept.append)
    assert common._em_serial(lambda: "ok") == "ok"
    assert float((tmp_path / "eastmoney.lock").read_text()) <= time.time(), "取过一次以后就写回现在"
    shared_throttle.interval_wait("slow", 2.0)
    assert shared_throttle.SharedStamp("stamp")[0] <= time.time()
    assert list(shared_throttle.SharedDeadlines("cooldown")) == ["ok"]
    monkeypatch.setenv("VRA_THROTTLE_DIR", str(tmp_path / "missing" / "dir"))   # 文件用不了、退回进程内的那份也一样
    shared_throttle.interval_wait("slow", 2.0, [future])
    assert 1.0 <= slept[0] <= common.EM_MIN_INTERVAL + 0.5 and slept[1:] == [2.0, 2.0], slept


def test_all_locks_live_in_the_shared_dir(tmp_path):
    """指了 VRA_THROTTLE_DIR,东财、baostock 两把锁也跟着去(目录没有就建);不指就都在系统临时目录。"""
    shared = tmp_path / "shared" / "locks"
    code = ("import sys; sys.path.insert(0, %r); import common, os;"
            "print(os.path.dirname(common.EM_LOCK_PATH), os.path.dirname(common.BS_LOCK_PATH), os.path.isdir(common.LOCK_DIR))") % SCRIPTS
    env = {**os.environ, "VRA_THROTTLE_DIR": str(shared)}
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30, env=env).stdout.split()
    assert out == [str(shared), str(shared), "True"]
    bare = {k: v for k, v in env.items() if k != "VRA_THROTTLE_DIR"}
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30, env=bare).stdout.split()
    assert out[0] == out[1] != str(shared)


def test_shared_state_falls_back_to_memory_when_dir_unusable(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_THROTTLE_DIR", str(tmp_path / "missing" / "dir"))
    d = shared_throttle.SharedDeadlines("x")
    d["h"] = 123.0
    assert d.get("h") == 123.0
    box = [0.0]
    shared_throttle.interval_wait("x", 0.0, box)
    assert box[0] > 0


@pytest.mark.skipif(sys.platform == "win32", reason="符号链接需要权限")
def test_shared_state_does_not_follow_symlink(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_THROTTLE_DIR", str(tmp_path))
    victim = tmp_path / "victim.txt"
    victim.write_text("keep me")
    os.symlink(victim, shared_throttle._path("evil"))
    shared_throttle.interval_wait("evil", 0.0)   # 打不开 → 退回进程内,不截断链接指向的文件
    assert victim.read_text() == "keep me"


def test_install_swaps_upstream_process_state(monkeypatch):
    import types
    mod = types.ModuleType("vra_fake_upstream")
    mod._down = {"h": 1.0}
    mod._last = [2.0]
    monkeypatch.setitem(sys.modules, "vra_fake_upstream", mod)
    spec = {"vra_fake_upstream": {
        "_down": lambda cur: shared_throttle.SharedDeadlines("fake-down", cur),
        "_last": lambda cur: shared_throttle.SharedStamp("fake-last", cur[0]),
    }}
    assert sorted(shared_throttle.install(spec)) == ["vra_fake_upstream._down", "vra_fake_upstream._last"]
    assert shared_throttle.install(spec) == []   # 幂等
    mod._last[0] = 42.0
    assert shared_throttle.SharedStamp("fake-last")[0] == 42.0
    mod._down["h2"] = time.time() + 30
    assert "h2" in shared_throttle.SharedDeadlines("fake-down")


def test_real_upstream_state_names_still_exist():
    """上游生成文件改名时这里会先失败,提醒同步 shared_throttle._SHARED_ATTRS。"""
    from sources import astock_ported
    for attr in shared_throttle._SHARED_ATTRS["sources.astock_ported"]:
        assert hasattr(astock_ported, attr), attr


def test_serve_runs_a_tool_module_without_registry(tmp_path):
    """工具请求:调模块的 handle(input),结果放在 envelope;和取数请求共用一个进程,出错不让进程退出"""
    rp, out_dir, env = _fake_pkg(tmp_path)
    (tmp_path / "vra_serve_pkg" / "tool.py").write_text(
        "import os\n"
        "def handle(req):\n"
        "    print('noise')\n"
        "    if req.get('boom'):\n"
        "        raise RuntimeError('boom')\n"
        "    if req.get('odd'):\n"
        "        return [1]\n"
        "    return {'ok': True, 'got': req, 'auth': os.environ.get('VRA_FAKE_AUTH', 'unset'), 'pid': os.getpid()}\n")
    w = Worker(rp, env)
    try:
        r = w.call({"id": 1, "tool": "vra_serve_pkg.tool", "input": {"query": "茅台"}, "env": {"VRA_FAKE_AUTH": "k"}})
        assert r["id"] == 1 and r["exit_code"] == 0
        assert r["envelope"] == {"ok": True, "got": {"query": "茅台"}, "auth": "k", "pid": w.p.pid}
        assert "noise" in r["stderr"], "工具里的 print 不混进协议行"
        assert w.call({"id": 2, "tool": "vra_serve_pkg.tool"})["envelope"]["auth"] == "unset", "环境变量只在那一次有效"
        for bad, why in [({"tool": "vra_serve_pkg.tool", "input": {"boom": 1}}, "boom"), ({"tool": "vra_serve_pkg.tool", "input": {"odd": 1}}, "不是对象"),
                         ({"tool": "vra_serve_pkg.src"}, "没有 handle"), ({"tool": "../evil"}, "模块名"), ({"tool": "os"}, "模块名"), ({"tool": None}, "模块名")]:
            r = w.call({"id": 3, **bad})
            assert r["exit_code"] == 1 and r["envelope"] is None and why in r["error"], r
        assert w.call({"id": 4, "endpoint": "fake_ep", "symbol": "sz300308", "out_dir": str(out_dir)})["exit_code"] == 0
    finally:
        assert w.close() == 0


def test_resident_legacy_script_matches_its_own_command_line(monkeypatch, tmp_path, capsys):
    """标了 resident 的老脚本:常驻进程里取的信封、退出码、落盘和直接跑脚本一样。"""
    import fetch_endpoint
    import fetch_kline
    row = ["2026-09-04", "10", "10", "10", "10", "5"]
    seen = []

    def fake(digits, market, out_dir, bars, timeout, res):
        seen.append((digits, market, bars, timeout))
        return [row], {"raw_ref": "raw/kline.json"}, "tencent", "fixture"
    monkeypatch.setattr(fetch_kline, "src_tencent", fake)
    a_dir, b_dir = tmp_path / "a", tmp_path / "b"
    for d in (a_dir, b_dir):
        (d / "fetch").mkdir(parents=True)
    monkeypatch.setattr(sys, "argv", ["fetch_kline.py", "--symbol", "sz300308", "--out-dir", str(a_dir)])
    with pytest.raises(SystemExit) as stop:
        fetch_kline.main()
    capsys.readouterr()
    reg = fetch_endpoint._RegistryCache(fetch_endpoint.REGISTRY_PATH)
    r = fetch_endpoint.handle_request(json.dumps({"id": 1, "endpoint": "fetch_kline", "symbol": "sz300308", "args": {}, "out_dir": str(b_dir)}), reg)
    a, b = (json.loads((d / "fetch" / "fetch_kline.json").read_text(encoding="utf-8")) for d in (a_dir, b_dir))

    def strip(v):
        if isinstance(v, dict):
            return {k: strip(x) for k, x in v.items() if k != "fetched_at"}
        return [strip(x) for x in v] if isinstance(v, list) else v
    assert strip(a) == strip(b) == strip(r["envelope"])
    assert r["exit_code"] == stop.value.code == 0
    assert seen == [("300308", "SZ", 250, 15)] * 2


def test_resident_financials_matches_its_own_command_line(monkeypatch, tmp_path, capsys):
    """季度财务交给常驻进程取:主源缺项、备源补齐的那条路,和直接跑脚本出的信封、退出码、落盘一样。"""
    import fetch_endpoint
    import fetch_financials as F
    days = ["2026-09-30", "2026-06-30", "2026-03-31", "2025-12-31", "2025-09-30", "2025-06-30", "2025-03-31", "2024-12-31"]
    seen = []

    def add(res, field, period, source):
        res["evidence"].append(F.evidence(script=F.SCRIPT, symbol="300308", market="SZ", field=field, value=1.0, unit="元", period=period,
                                          source=source, endpoint="fixture", raw_ref="raw/f.json", note="x"))

    def abstract(digits, market, out_dir, periods, timeout, res):
        seen.append(("abstract", digits, market, periods))
        for f in F.REQUIRED_FIELDS:
            for d in days:
                if (f, d) != ("revenue_cum", days[0]):
                    add(res, f, d, "sina_abstract")
        res["used_sources"].append("sina_abstract")
        return days

    def lrb(digits, market, out_dir, periods, timeout, res):
        seen.append(("lrb", digits, market, periods))
        for d in days:
            add(res, "revenue_cum", d, "sina_report")
        return days
    monkeypatch.setattr(F, "src_akshare_abstract", abstract)
    monkeypatch.setattr(F, "src_sina_lrb", lrb)
    a_dir, b_dir = tmp_path / "a", tmp_path / "b"
    for d in (a_dir, b_dir):
        (d / "fetch").mkdir(parents=True)
    monkeypatch.setattr(sys, "argv", ["fetch_financials.py", "--symbol", "sz300308", "--out-dir", str(a_dir)])
    with pytest.raises(SystemExit) as stop:
        F.main()
    capsys.readouterr()
    reg = fetch_endpoint._RegistryCache(fetch_endpoint.REGISTRY_PATH)
    r = fetch_endpoint.handle_request(json.dumps({"id": 1, "endpoint": "fetch_financials", "symbol": "sz300308", "args": {}, "out_dir": str(b_dir)}), reg)
    a, b = (json.loads((d / "fetch" / "fetch_financials.json").read_text(encoding="utf-8")) for d in (a_dir, b_dir))

    def strip(v):
        if isinstance(v, dict):
            return {k: strip(x) for k, x in v.items() if k != "fetched_at"}
        return [strip(x) for x in v] if isinstance(v, list) else v
    assert strip(a) == strip(b) == strip(r["envelope"])
    assert r["exit_code"] == stop.value.code == 2 and a["extra"]["backfilled"] == 1 and not a["missing"]
    assert seen == [("abstract", "300308", "SZ", 12), ("lrb", "300308", "SZ", 12)] * 2


def test_serve_calc_tool():
    import fetch_endpoint
    ok = fetch_endpoint.run_tool("calc.tool", {"fn": "growth_rate", "args": {"current": 120, "base": 100}})
    assert ok["ok"] is True and ok["fn"] == "growth_rate"
    assert fetch_endpoint.run_tool("calc.tool", {"fn": "nope"})["ok"] is False
