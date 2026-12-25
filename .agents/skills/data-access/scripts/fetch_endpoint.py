#!/usr/bin/env python3
"""通用取数器:按 datasources/registry.json 里的端点定义取数,统一产出契约信封(fetch/<endpoint_id>.json)+ raw 落盘。

用法:python fetch_endpoint.py --endpoint <id> --symbol <code> [--args '{"k":v}'] [--out-dir RUN] [--timeout 15]
      python fetch_endpoint.py --serve   (常驻模式:stdin / stdout 逐行 JSON,协议见文件下半部)
流程:读注册表 → 解析代码(按端点 market / symbol_kind)→ 导入 sources.<module> 的函数 → with capture() 调用(raw 自动落盘)
      → mappers.<mapper>(result, ctx) 产出 evidence / extra / missing → 状态与退出码(0 ok / 2 partial / 3 failed)。
端点级守卫:enabled=false 或需鉴权而环境变量缺失 → failed + 明确原因(不静默);上游函数抛 DataNotAvailable → failed(该日无数据);
          抛 NotYetPublished(它的子类:当天数据源站还没到发布时刻)→ 同样 failed,另标 extra.not_yet_published。
失败的原因分类(给编排器按原因记来源健康):extra.fail_kind = bad_params(端点名 / 代码 / 参数不对、端点停用或缺鉴权配置)
          或 not_available(该日 / 该标的没有数据、还没发布);别的失败不标,按来源坏了算。
演练:这次取数里被演练开关(source_drill.py)拦下的来源进 extra.drill_blocked,来源尝试里这些来源的「坏了」改记 disabled。
"""
from __future__ import annotations

import argparse
import contextlib
import importlib
import io
import json
import os
import re
import sys
import traceback
from typing import Any, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import common  # noqa: E402
from common import atomic_write_json, current_code, dump_json, finish, lib_versions, norm_ticker, now_iso, record_error, redact_text, result_skeleton  # noqa: E402
from sources._http import DataNotAvailable, NotYetPublished, assert_us_ticker, capture, norm_hk  # noqa: E402
from core.stdio_utf8 import force_utf8_stdio  # noqa: E402
import shared_throttle  # noqa: E402
import source_drill  # noqa: E402

REPO_ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
REGISTRY_PATH = os.path.join(REPO_ROOT, "datasources", "registry.json")
EXIT_CODES = {"ok": 0, "partial": 2}


def load_registry(path: str = REGISTRY_PATH) -> dict:
    with open(path, encoding="utf-8") as f:
        reg = json.load(f)
    reg["_by_id"] = {e["id"]: e for e in reg["endpoints"]}
    return reg


def resolve_symbol(ep: dict, symbol: str) -> tuple[str, str]:
    """按端点的 symbol_kind 归一化:cn6 → (6 位, SH|SZ|BJ);us → (TICKER, US);hk → (5 位, HK);none → ("MARKET", 市场);raw → (原样, 市场)。"""
    kind = ep.get("symbol_kind", "cn6")
    if kind == "cn6":
        return norm_ticker(symbol, stock_only=ep.get("stock_only", True))
    if kind == "us":
        return assert_us_ticker(symbol), "US"
    if kind == "hk":
        return norm_hk(symbol), "HK"
    if kind == "none":
        return "MARKET", ep.get("market", ["CN"])[0]
    if kind == "global":  # 美股 ticker 或港股代码(4-5 位数字 / .HK 后缀)自动判别
        sym = str(symbol).strip()
        if sym.upper().endswith(".HK") or (sym.isdigit() and len(sym) in (4, 5)):
            return norm_hk(sym), "HK"
        return assert_us_ticker(sym), "US"
    if kind == "raw":  # 原样透传(指数 / ETF / 期权标的 / 带前缀写法),市场取端点声明
        sym = str(symbol).strip()
        if not sym or sym == "MARKET":
            raise ValueError("该端点需要 --symbol(原样透传)")
        # 腾讯行情、K 线这两个也收股票代码:北交所老代码照样先换(cn6 那一路在 norm_ticker 里换)
        return current_code(sym) if ep.get("source") == "tencent" else sym, ep.get("market", ["CN"])[0]
    raise ValueError(f"未知 symbol_kind {kind}")


def run_request(endpoint: str, symbol_in: str = "MARKET", args_text: str = "{}", out_dir: Optional[str] = None,
                timeout: int = 15, registry: Optional[dict] = None) -> dict:
    """取一次数,返回契约信封(不打印、不退出、不写 fetch/ 文件)。argv 模式与常驻模式共用这一份逻辑。"""
    reg = registry if registry is not None else load_registry()
    ep = reg["_by_id"].get(endpoint)
    if not ep:
        res = result_skeleton(endpoint, str(symbol_in), "")
        record_error(res, "registry", endpoint, KeyError(f"注册表无端点 {endpoint}"))
        res["extra"]["fail_kind"] = "bad_params"
        return res
    try:
        symbol, market = resolve_symbol(ep, symbol_in)
    except ValueError as e:
        res = result_skeleton(ep["id"], str(symbol_in), "")
        record_error(res, "input", "symbol", e)
        res["extra"]["fail_kind"] = "bad_params"
        return res
    if ep["module"] == "legacy":   # 独立脚本:信封由它自己的 run 出,这里只是省掉另起一个进程
        source_drill.take_blocked()
        return importlib.import_module(os.path.splitext(ep["function"])[0]).run(symbol, market, out_dir, timeout)
    res = result_skeleton(ep["id"], symbol, market)
    res["extra"]["endpoint"] = {"layer": ep.get("layer"), "source": ep.get("source"), "compliance": ep.get("compliance"), "title": ep.get("title")}
    if not ep.get("enabled", True):
        record_error(res, ep.get("source", "?"), ep["id"], RuntimeError(f"端点默认禁用({ep.get('disabled_reason', '见 registry')})"))
        res["extra"]["fail_kind"] = "bad_params"
        return res
    need = ep.get("auth_env")
    if need and not os.environ.get(need):
        where = ";桌面版可在「接入 AI」页填 SEC 联系方式(英文姓名和邮箱)" if need == "VRA_SEC_CONTACT" else ""
        record_error(res, ep.get("source", "?"), ep["id"], RuntimeError(f"端点需要环境变量 {need}(未设置{where})"))
        res["extra"]["fail_kind"] = "bad_params"
        return res
    try:
        cli_args = json.loads(args_text or "{}")
        if not isinstance(cli_args, dict):
            raise ValueError("--args 必须是 JSON 对象")
        # 注册表 args = 端点默认参数(值为 null 的是占位符,丢弃让函数默认值生效);--args 覆盖
        extra_args = {k: v for k, v in (ep.get("args") or {}).items() if v is not None}
        extra_args.update(cli_args)
    except ValueError as e:
        record_error(res, "input", "args", e)
        res["extra"]["fail_kind"] = "bad_params"
        return res

    mod_name, fn_name = ep["module"], ep["function"]
    mm_name = ep.get("mapper_module", "mappers")
    try:
        # 模块名含点 → 绝对导入(测试 / 外部扩展包);否则 sources.<module>
        mod = importlib.import_module(mod_name if "." in mod_name else f"sources.{mod_name}")
        fn = getattr(mod, fn_name)
        mappers = importlib.import_module(mm_name if "." in mm_name else f"sources.{mm_name}")
        mapper = getattr(mappers, ep["mapper"])
    except Exception as e:  # noqa: BLE001
        record_error(res, "loader", f"{mod_name}.{fn_name}", e)
        return res
    # 上游生成模块里的进程内节流状态(腾讯 K 线入口冷却等)换成跨进程共享版本:
    # 进程池里的各个常驻进程、研究子进程看到的是同一份(审查 §4.3)
    shared_throttle.install()

    ctx: dict[str, Any] = {"script": ep["id"], "symbol": symbol, "market": market, "source": ep.get("source", mod_name),
                           "endpoint": ep.get("endpoint_label", fn_name), "as_of": None, "timeout": timeout, "ep": ep, "args": extra_args}
    source_drill.take_blocked()   # 清掉上一次取数里拦下的记录(常驻进程依次处理多个请求)
    try:
        with capture(out_dir, ctx["source"], ctx["endpoint"]) as cap:
            ctx["attempts"] = cap.attempts   # 同一个列表:源函数中途抛错,已经记下的尝试照样进信封
            call_args = dict(extra_args)
            if ep.get("symbol_kind", "cn6") != "none":
                call_args[ep.get("symbol_param", "code")] = symbol
            if ep.get("pass_market"):
                call_args["market"] = market
            if ep.get("pass_timeout"):
                call_args["timeout"] = timeout
            if ep.get("pass_out_dir"):
                # 少数端点要读**编排器在本次运行里写好的**产物(如产业门控结果 fetch/_industry.json)来决定筛选口径。
                # 只读、且只读编排器自己的确定性产物;端点必须在注册表显式声明 pass_out_dir。
                call_args["out_dir"] = out_dir
            result = fn(**call_args)
            if not cap.hs_only and _mixed_scope(cap.pools):
                # 用到的池子有的不含北交所(同花顺候补),有的含:整份按沪深重算一遍(池子都在进程里记着,不再取数)。
                # 一份读数里各池子范围不一样,晋级率、炸板率这类比值就是错的(取数路由表第 1 条:同一窗口不混来源)
                cap.hs_only = True
                result = fn(**call_args)
            ctx["raw_ref"] = cap.last_raw_ref
            ctx["raws"] = cap.raws
            mapped = mapper(result, ctx)  # mapper 也在 capture 内:extracted() / record_raw() 仍能落盘
        res["extra"]["raw_binding"] = "single" if len(cap.raws) <= 1 else "per_row_or_last"  # 多请求端点:行级证据带各自 raw,其余默认最后一次响应
        res["evidence"].extend(mapped.get("evidence", []))
        res["extra"].update(mapped.get("extra", {}))
        res["missing"].extend(mapped.get("missing", []))
        res["primary_source"] = ctx["source"]
        res["used_sources"].append(ctx["source"])
        short = _pool_notes(res, cap)
        status = mapped.get("status")
        if status is None:
            status = "ok" if res["evidence"] and not res["missing"] else ("partial" if res["evidence"] else "failed")
        elif status == "ok" and short:
            status = "partial"
        res["status"] = status
        if status != "ok" and mapped.get("degraded"):
            res["extra"]["degraded"] = mapped["degraded"]
        if not res["evidence"] and status == "failed":
            record_error(res, ctx["source"], ctx["endpoint"], RuntimeError(mapped.get("reason", "源返回空,无证据")))
    except NotYetPublished as e:
        record_error(res, ctx["source"], ctx["endpoint"], e)
        res["extra"]["degraded"] = "该日数据源站还没发布(非错误,到点再取)"
        res["extra"]["not_yet_published"] = True
        res["extra"]["fail_kind"] = "not_available"
    except DataNotAvailable as e:
        record_error(res, ctx["source"], ctx["endpoint"], e)
        res["extra"]["degraded"] = "该日 / 该标的无数据(非错误)"
        res["extra"]["fail_kind"] = "not_available"
    except Exception as e:  # noqa: BLE001
        record_error(res, ctx["source"], ctx["endpoint"], e)
        res["extra"]["traceback_tail"] = redact_text(traceback.format_exc()[-600:])
    res["extra"]["raw_files"] = [r.get("raw_ref") for r in ctx.get("raws", []) if r.get("raw_ref")]
    blocked = source_drill.take_blocked()
    if blocked:
        res["extra"]["drill_blocked"] = blocked
        for a in ctx.get("attempts") or []:
            if a.get("outcome") == "broken" and source_drill.group_of(str(a.get("source", ""))) in blocked:
                a["outcome"] = "disabled"
    if ctx.get("attempts"):
        res["extra"]["source_attempts"] = ctx["attempts"]
    res["extra"]["provenance"] = lib_versions(*ep.get("libs", []))
    res["fetched_at"] = now_iso()
    return res


def _mixed_scope(pools: list) -> bool:
    scopes = {p.get("scope") for p in pools}
    return "hs" in scopes and "all" in scopes


def _pool_notes(res: dict, cap: Any) -> bool:
    """这次用到的涨停 / 炸板 / 跌停 / 昨日涨停池:不齐的(候补、核对对不上、还没核对)写进缺口(整份就是 partial,
    快照和复盘数据仓都不当定稿);齐的但不是东财原文的(过了东财保留期按同花顺定稿)写进说明;实际来源进 used_sources。
    返回有没有不齐的。"""
    seen: set = set()
    short = False
    notes: list[str] = []
    fallback: list[str] = []      # 给页面「更新时间」那里的一句一句:只写用了候补的(东财原文的不写)
    for p in cap.pools:
        key = (p["kind"], p["date"], p["source"], p["complete"])
        if key in seen:
            continue
        seen.add(key)
        text = ";".join(p.get("notes") or [])
        hs = "(只有沪深,不含北交所)" if p.get("scope") == "hs" else ""
        if not p["complete"]:
            short = True
            res["missing"].append({"field": f"{p['kind']}_pool", "period": p["date"], "reason": f"{p['label']}不齐{hs}" + (f":{text}" if text else "")})
        elif p["source"] != "em_push2ex" or text:
            notes.append(f"{p['date']} {p['label']}{hs}:{text}" if text else f"{p['date']} {p['label']}{hs}")
        if p["source"] != "em_push2ex":
            first = (p.get("notes") or [""])[0]
            fallback.append(f"{p['date']} {p['label']}:{first or '用的' + p['source']}{hs}")
            if p["source"] not in res["used_sources"]:
                res["used_sources"].append(p["source"])
    if cap.hs_only:
        notes.append("用到的池子有的是同花顺的(不含北交所),这次整份按沪深算,北交所的票都去掉了")
        fallback.append("这次整份按沪深算(用到的名单有的只有沪深),北交所的票没算")
    if notes:
        res["extra"]["pool_notes"] = notes
    if fallback:
        res["extra"]["fallback_notes"] = list(dict.fromkeys(fallback))
    if cap.pools:
        res["extra"]["pools"] = [p for p in cap.pools]
    return short


def exit_code_of(res: dict) -> int:
    """与 common.finish 的退出码一致:0 ok / 2 partial / 3 其余。"""
    return EXIT_CODES.get(res.get("status", "failed"), 3)


def main() -> None:
    # 🔴 **必须在打任何 JSON 之前**：中文 Windows 的管道默认 GBK，
    #    含 \xa0 会当场崩、其余中文会变成 Node 按 UTF-8 读不懂的字节（上游 issue #27）。
    force_utf8_stdio()
    p = argparse.ArgumentParser(description="通用取数器(registry 驱动)")
    p.add_argument("--serve", action="store_true", help="常驻模式:stdin 逐行读 JSON 请求,stdout 逐行写 JSON 应答")
    p.add_argument("--endpoint")
    p.add_argument("--symbol", default="MARKET")
    p.add_argument("--args", default="{}", help="传给源函数的额外参数 JSON")
    p.add_argument("--out-dir", default=None)
    p.add_argument("--timeout", type=int, default=15)
    p.add_argument("--registry", default=REGISTRY_PATH)
    a = p.parse_args()
    if a.serve:
        sys.exit(serve(a.registry))
    if not a.endpoint:
        p.error("缺少 --endpoint")
    res = run_request(a.endpoint, a.symbol, a.args, a.out_dir, a.timeout, load_registry(a.registry))
    finish(res, a.out_dir)


# ---------------- 常驻模式(--serve) ----------------
# 页面 / 后台取数很频繁(盯盘 3 秒一轮、全市场扫描 30 秒几十批),每次冷启动一个 Python 进程要
# 重新 import requests / pandas 等,CPU 0.1–1 秒。常驻模式由编排器的进程池拉起,一个进程依次处理多个请求。
#
# 协议(NDJSON,一行一个 JSON 对象,UTF-8):
#   启动后先写一行 {"ready": true, "protocol": 1, "pid": <pid>}
#   请求:{"id": <任意>, "endpoint": "...", "symbol": "...", "args": {...}, "out_dir": "...", "timeout": 15, "env": {"K": "V"}}
#   应答:{"id": <同上>, "exit_code": 0|2|3, "envelope": {...}, "stderr": "<本次请求的诊断输出尾部>"}
#        请求本身坏了(非 JSON 等)或取数器内部异常:{"id": ..., "exit_code": 1, "envelope": null, "error": "..."}
#   工具请求:{"id": <任意>, "tool": "<仓库里的模块名>", "input": {...}, "env": {...}} —— 调模块的 handle(input),
#        返回的对象放在应答的 envelope 里(不写文件、不查注册表)。给又小又急的工具用(确定性计算、K 线),省掉每次起进程。
#   stdin 关闭(EOF)即退出 —— 父进程退出或被杀时管道随之关闭,常驻进程不会变成孤儿一直挂着。
#
# 与 argv 模式的等价性:同一个 run_request;信封同样原子写到 <out_dir>/fetch/<endpoint>.json;
# 退出码映射相同(写在应答里)。研究编排仍用 argv 模式(每个阶段独立账本、raw 差集按进程算)。
#
# 🔴 stdout 是协议通道:处理请求期间把 sys.stdout / sys.stderr 都改到内存缓冲,
#    源函数里任何 print 都不会混进协议行;缓冲的尾部随应答带回,便于排查。
PROTOCOL = 1
STDERR_TAIL = 2000


def _apply_env(env: Any) -> dict:
    """临时设置本次请求的环境变量(如端点声明的鉴权变量;值为 null = 本次取消该变量);返回旧值以便恢复。
    常驻进程串行处理请求,所以安全。编排器只发"与常驻进程启动时不同"的那几项,效果等同 argv 模式每次新起进程的环境。"""
    saved: dict = {}
    if not isinstance(env, dict):
        return saved
    for k, v in env.items():
        if not isinstance(k, str) or not k or "=" in k or "\0" in k:
            continue
        if v is not None and (not isinstance(v, str) or "\0" in v):
            continue
        saved[k] = os.environ.get(k)
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
    return saved


def _restore_env(saved: dict) -> None:
    for k, v in saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


class _RegistryCache:
    """注册表按文件修改时间缓存:常驻进程不必每次重读,改了注册表也能看到新版本。"""

    def __init__(self, path: str):
        self.path = path
        self._mtime: Optional[float] = None
        self._reg: Optional[dict] = None

    def get(self) -> dict:
        mtime = os.stat(self.path).st_mtime
        if self._reg is None or mtime != self._mtime:
            self._reg, self._mtime = load_registry(self.path), mtime
        return self._reg


TOOL_MODULE = re.compile(r"[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)+")


def run_tool(module: Any, payload: Any) -> dict:
    """常驻进程里跑一个工具:模块要有 handle(请求对象) → 对象。模块名来自编排器登记的工具,这里只认仓库里的点分模块名。"""
    if not isinstance(module, str) or not TOOL_MODULE.fullmatch(module):
        raise ValueError("tool 要是仓库里的模块名")
    if REPO_ROOT not in sys.path:
        sys.path.append(REPO_ROOT)
    handle = getattr(importlib.import_module(module), "handle", None)
    if not callable(handle):
        raise ValueError(f"{module} 没有 handle,不能在常驻进程里跑")
    res = handle({} if payload is None else payload)
    if not isinstance(res, dict):
        raise ValueError(f"{module} 的输出不是对象")
    return res


def handle_request(line: str, registry: _RegistryCache) -> dict:
    """处理一行请求,返回应答对象。任何异常都变成应答,不让常驻进程退出。"""
    req_id: Any = None
    buf = io.StringIO()
    saved: dict = {}
    try:
        req = json.loads(line)
        if not isinstance(req, dict):
            raise ValueError("请求必须是 JSON 对象")
        req_id = req.get("id")
        common.em_urgent = req.get("urgent") is True
        if "tool" in req:
            saved = _apply_env(req.get("env"))
            with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
                res = run_tool(req["tool"], req.get("input"))
            return {"id": req_id, "exit_code": 0, "envelope": res, "stderr": redact_text(buf.getvalue()[-STDERR_TAIL:])}
        endpoint = req.get("endpoint")
        if not isinstance(endpoint, str) or not endpoint:
            raise ValueError("请求缺少 endpoint")
        args = req.get("args") or {}
        if not isinstance(args, dict):
            raise ValueError("args 必须是 JSON 对象")
        out_dir = req.get("out_dir")
        if out_dir is not None and not isinstance(out_dir, str):
            raise ValueError("out_dir 必须是字符串")
        timeout = int(req.get("timeout") or 15)
        saved = _apply_env(req.get("env"))
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            res = run_request(endpoint, str(req.get("symbol") or "MARKET"), json.dumps(args, ensure_ascii=False),
                              out_dir or None, timeout, registry.get())
            if out_dir:
                atomic_write_json(os.path.join(out_dir, "fetch", f"{res['script']}.json"), res)
        return {"id": req_id, "exit_code": exit_code_of(res), "envelope": res, "stderr": redact_text(buf.getvalue()[-STDERR_TAIL:])}
    except BaseException as e:  # noqa: BLE001 —— 源代码里的 sys.exit 也不能让常驻进程退出
        if isinstance(e, KeyboardInterrupt):
            raise
        return {"id": req_id, "exit_code": 1, "envelope": None, "error": redact_text(f"{type(e).__name__}: {e}")[:500],
                "stderr": redact_text((buf.getvalue()[-STDERR_TAIL:] + traceback.format_exc()[-600:]))}
    finally:
        common.em_urgent = False
        _restore_env(saved)


def serve(registry_path: str = REGISTRY_PATH) -> int:
    force_utf8_stdio()
    out = sys.stdout
    registry = _RegistryCache(registry_path)

    def write(obj: dict) -> None:
        out.write(dump_json(obj, default=str) + "\n")
        out.flush()

    write({"ready": True, "protocol": PROTOCOL, "pid": os.getpid()})
    while True:
        line = sys.stdin.readline()
        if not line:
            return 0
        if not line.strip():
            continue
        write(handle_request(line, registry))


if __name__ == "__main__":
    main()
